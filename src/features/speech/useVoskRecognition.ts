import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Model as VoskModel, VoskRecognizer } from 'vosk-browser';
import { MIC_DEVICE_KEY } from './useMicCheck';
import {
  getAudioContextCtor,
  isVoskSupported,
  VOSK_MODEL_FILE,
  VOSK_MODEL_URL,
  VOSK_SAMPLE_RATE,
} from './voskConfig';

/** How long the worker may take to unpack + initialise the model before we give up. */
const MODEL_PREPARE_TIMEOUT_MS = 45_000;

export const VOSK_UNSUPPORTED_MESSAGE =
  'Offline recognition (Vosk) needs Web Workers, WebAssembly, Web Audio and microphone access. Open this page directly in a modern browser on https:// or localhost — or type what the speaker says below.';

export type VoskPhase = 'idle' | 'loading-model' | 'starting-audio' | 'listening';

export interface UseVoskRecognitionOptions {
  onFinal: (text: string) => void;
  onInterim: (text: string) => void;
}

export interface UseVoskRecognitionResult {
  supported: boolean;
  listening: boolean;
  /** true while loading/opening the model or opening the microphone */
  starting: boolean;
  phase: VoskPhase;
  /** model download progress (0–100) while loading, null otherwise */
  progress: number | null;
  error: string | null;
  start: () => void;
  stop: () => void;
}

/** The loaded Vosk model is reused for the lifetime of the page (loads are slow). */
let cachedModel: VoskModel | null = null;

function abortError(): Error {
  try {
    return new DOMException('Aborted', 'AbortError');
  } catch {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return err;
  }
}

function isAbortError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError';
}

/** Linear-interpolation resample of a Float32Array from one sample rate to another. */
function resampleFloat32(
  input: Float32Array,
  inputRate: number,
  outputRate: number,
): Float32Array {
  if (inputRate === outputRate) return input;
  const ratio = inputRate / outputRate;
  const outputLength = Math.floor(input.length / ratio);
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(idx0 + 1, input.length - 1);
    const frac = srcPos - idx0;
    output[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }
  return output;
}

export function explainVoskMicError(err: unknown): string {
  const name = err && typeof err === 'object' ? (err as { name?: string }).name ?? '' : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'Microphone access was blocked. Allow microphone permission for this site (icon in the address bar), then click Start listening again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No microphone was found. Connect one, then click Start listening again — or type what was said below.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The microphone could not be opened — another app may be using it. Close that app (or choose another microphone under Mic check), then try again.';
    case 'OverconstrainedError':
      return 'The saved microphone is not available. Choose another input under Mic check, then click Start listening again.';
    case 'AbortError':
      return 'The microphone request was interrupted. Click Start listening again.';
    default:
      return err instanceof Error && err.message ? err.message : 'Could not open the microphone.';
  }
}

async function downloadModelBlob(
  url: string,
  signal: AbortSignal,
  onProgress: (pct: number) => void,
): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new Error(
      `Could not download the offline speech model from ${url}. Check that this site is reachable (or serve the app locally) and try again. Typing what was said below still works.`,
    );
  }
  if (!res.ok) {
    throw new Error(
      `The offline speech model is missing from this deployment (HTTP ${res.status} at ${url}). Include models/${VOSK_MODEL_FILE} when publishing the app.`,
    );
  }
  const header = res.headers.get('content-length');
  const total = header ? Number(header) : 0;
  if (!res.body) {
    const blob = await res.blob();
    onProgress(100);
    return blob;
  }
  const reader = res.body.getReader();
  const chunks: BlobPart[] = [];
  let received = 0;
  let lastPct = -1;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    chunks.push(value as unknown as BlobPart);
    received += value.length;
    if (total > 0) {
      const pct = Math.min(99, Math.floor((received / total) * 100));
      if (pct !== lastPct) {
        lastPct = pct;
        onProgress(pct);
      }
    }
  }
  onProgress(100);
  return new Blob(chunks, { type: 'application/gzip' });
}

function prepareModelWorker(blobUrl: string, signal: AbortSignal): Promise<VoskModel> {
  return new Promise<VoskModel>((resolve, reject) => {
    let settled = false;
    let model: VoskModel | null = null;
    let timer: number | null = null;

    const cleanup = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      signal.removeEventListener('abort', onAbort);
    };

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) {
        try {
          model?.terminate();
        } catch {
          // ignore
        }
        reject(err);
      } else {
        resolve(model!);
      }
    };

    const onAbort = () => finish(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }

    void import('vosk-browser')
      .then(Vosk => {
        if (settled) return;
        try {
          model = new Vosk.Model(blobUrl, -2);
        } catch (err) {
          finish(new Error(`The offline speech engine could not start: ${err instanceof Error ? err.message : 'unknown error'}.`));
          return;
        }
        timer = window.setTimeout(() => {
          finish(
            new Error(
              `Preparing the offline speech model took too long (over ${Math.round(MODEL_PREPARE_TIMEOUT_MS / 1000)} seconds). Reload the page and try again.`,
            ),
          );
        }, MODEL_PREPARE_TIMEOUT_MS);
        model.on('load', message => {
          if (message.result) finish();
          else finish(new Error('The offline speech model could not be loaded in the browser. Reload the page and try again.'));
        });
        model.on('error', message => {
          const detail = message.error ? ` (${message.error})` : '';
          finish(
            new Error(
              `The offline speech model could not be loaded${detail}. Check that the model file is included with this deployment, then try again.`,
            ),
          );
        });
      })
      .catch(err => {
        finish(
          new Error(
            `The offline speech engine failed to load: ${err instanceof Error ? err.message : 'unknown error'}. Reload the page and try again.`,
          ),
        );
      });
  });
}

async function loadVoskModel(
  signal: AbortSignal,
  onProgress: (pct: number) => void,
): Promise<VoskModel> {
  const blob = await downloadModelBlob(VOSK_MODEL_URL, signal, onProgress);
  if (signal.aborted) throw abortError();
  const blobUrl = URL.createObjectURL(blob);
  try {
    return await prepareModelWorker(blobUrl, signal);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

async function openMicrophoneStream(): Promise<MediaStream> {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md?.getUserMedia) throw Object.assign(new Error('Microphone access is not available here.'), { name: 'NotSupportedError' });

  let saved = '';
  try {
    saved = localStorage.getItem(MIC_DEVICE_KEY) ?? '';
  } catch {
    saved = '';
  }
  const physicalId = saved && saved !== 'default' && saved !== 'communications' ? saved : '';
  const base: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  };
  try {
    return await md.getUserMedia({
      audio: physicalId ? { ...base, deviceId: { exact: physicalId } } : base,
      video: false,
    });
  } catch (err) {
    const name = err && typeof err === 'object' ? (err as { name?: string }).name : '';
    // A remembered device may have been unplugged — fall back to the default input once.
    if (physicalId && (name === 'OverconstrainedError' || name === 'NotFoundError' || name === 'DevicesNotFoundError')) {
      return await md.getUserMedia({ audio: base, video: false });
    }
    throw err;
  }
}

/**
 * On-device continuous speech recognition using Vosk (WASM) in a Web Worker.
 * The bundled English model is downloaded once from this site, prepared in a
 * worker, and reused for the page's lifetime; microphone audio never leaves
 * the browser. Failures (model missing, mic blocked/busy, no support) are
 * reported clearly and cancellation always resolves to idle.
 */
export function useVoskRecognition({
  onFinal,
  onInterim,
}: UseVoskRecognitionOptions): UseVoskRecognitionResult {
  const supported = useMemo(() => isVoskSupported(), []);
  const [phase, setPhase] = useState<VoskPhase>('idle');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const wantRef = useRef(false);
  const sessionRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const recognizerRef = useRef<VoskRecognizer | null>(null);
  const finalCbRef = useRef(onFinal);
  const interimCbRef = useRef(onInterim);
  finalCbRef.current = onFinal;
  interimCbRef.current = onInterim;

  const teardownAudio = useCallback(() => {
    const processor = processorRef.current;
    processorRef.current = null;
    if (processor) {
      processor.onaudioprocess = null;
      try {
        processor.disconnect();
      } catch {
        // ignore
      }
    }
    const source = sourceRef.current;
    sourceRef.current = null;
    if (source) {
      try {
        source.disconnect();
      } catch {
        // ignore
      }
    }
    const recognizer = recognizerRef.current;
    recognizerRef.current = null;
    if (recognizer) {
      try {
        recognizer.remove();
      } catch {
        // ignore
      }
    }
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
    }
    const ctx = ctxRef.current;
    ctxRef.current = null;
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
  }, []);

  const failWith = useCallback(
    (message: string) => {
      sessionRef.current += 1;
      wantRef.current = false;
      const ac = abortRef.current;
      abortRef.current = null;
      if (ac) {
        try {
          ac.abort();
        } catch {
          // ignore
        }
      }
      teardownAudio();
      interimCbRef.current('');
      setPhase('idle');
      setProgress(null);
      setError(message);
    },
    [teardownAudio],
  );

  const openAudio = useCallback(
    async (model: VoskModel, ctx: AudioContext, session: number) => {
      let stream: MediaStream;
      try {
        stream = await openMicrophoneStream();
      } catch (err) {
        throw new Error(explainVoskMicError(err));
      }
      if (sessionRef.current !== session || !wantRef.current) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
        return;
      }
      streamRef.current = stream;

      let source: MediaStreamAudioSourceNode;
      let processor: ScriptProcessorNode;
      let recognizer: VoskRecognizer;
      try {
        if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
        if (sessionRef.current !== session || !wantRef.current) return;
        source = ctx.createMediaStreamSource(stream);
        processor = ctx.createScriptProcessor(4096, 1, 1);
        recognizer = new model.KaldiRecognizer(VOSK_SAMPLE_RATE);
      } catch (err) {
        throw new Error(
          `Could not start on-device recognition: ${err instanceof Error ? err.message : 'unknown error'}.`,
        );
      }
      sourceRef.current = source;
      processorRef.current = processor;
      recognizerRef.current = recognizer;

      recognizer.on('partialresult', message => {
        if (sessionRef.current !== session || !wantRef.current) return;
        interimCbRef.current(message.result?.partial ?? '');
      });
      recognizer.on('result', message => {
        if (sessionRef.current !== session || !wantRef.current) return;
        const text = (message.result?.text ?? '').trim();
        if (text) {
          interimCbRef.current('');
          finalCbRef.current(text);
        }
      });
      recognizer.on('error', message => {
        if (sessionRef.current !== session || !wantRef.current) return;
        failWith(
          `Offline speech recognition stopped: ${message.error || 'recognition error'}. Click Start listening to try again.`,
        );
      });

      let chunkErrors = 0;
      processor.onaudioprocess = event => {
        if (sessionRef.current !== session || !wantRef.current) return;
        try {
          const input = event.inputBuffer.getChannelData(0);
          const resampled = resampleFloat32(input, ctx.sampleRate, VOSK_SAMPLE_RATE);
          recognizer.acceptWaveformFloat(resampled, VOSK_SAMPLE_RATE);
        } catch (err) {
          chunkErrors += 1;
          if (chunkErrors <= 2) console.warn('[SermonPres] Vosk audio processing failed:', err);
        }
      };

      const track = stream.getAudioTracks()[0];
      track?.addEventListener(
        'ended',
        () => {
          if (sessionRef.current === session && wantRef.current) {
            failWith(
              'The microphone was disconnected. Reconnect it or choose another input under Mic check, then click Start listening again.',
            );
          }
        },
        { once: true },
      );

      source.connect(processor);
      processor.connect(ctx.destination);
      setPhase('listening');
      setProgress(null);
      setError(null);
    },
    [failWith],
  );

  const start = useCallback(() => {
    setError(null);
    if (!supported) {
      setError(VOSK_UNSUPPORTED_MESSAGE);
      return;
    }
    if (wantRef.current) return;
    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      setError(VOSK_UNSUPPORTED_MESSAGE);
      return;
    }

    wantRef.current = true;
    const session = ++sessionRef.current;
    const ac = new AbortController();
    abortRef.current = ac;

    // Create (and resume) the AudioContext synchronously in the click handler so
    // browser autoplay rules allow it even after a slow first model load.
    let ctx: AudioContext;
    try {
      ctx = new Ctor();
    } catch (err) {
      wantRef.current = false;
      abortRef.current = null;
      setError(`Could not start audio capture: ${err instanceof Error ? err.message : 'unknown error'}.`);
      return;
    }
    ctxRef.current = ctx;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});

    const cached = cachedModel && cachedModel.ready ? cachedModel : null;
    setPhase(cached ? 'starting-audio' : 'loading-model');
    setProgress(null);

    void (async () => {
      try {
        let model = cached;
        if (!model) {
          model = await loadVoskModel(ac.signal, pct => {
            if (sessionRef.current === session) setProgress(pct);
          });
          cachedModel = model;
        }
        if (sessionRef.current !== session || !wantRef.current) return;
        const activeCtx = ctxRef.current;
        if (!activeCtx) return;
        setPhase('starting-audio');
        setProgress(null);
        await openAudio(model, activeCtx, session);
      } catch (err) {
        if (sessionRef.current !== session) return; // cancelled by the user
        if (isAbortError(err)) return;
        failWith(
          err instanceof Error && err.message
            ? err.message
            : 'Offline speech recognition could not start. Click Start listening to try again.',
        );
      }
    })();
  }, [supported, openAudio, failWith]);

  const stop = useCallback(() => {
    sessionRef.current += 1;
    wantRef.current = false;
    const ac = abortRef.current;
    abortRef.current = null;
    if (ac) {
      try {
        ac.abort();
      } catch {
        // ignore
      }
    }
    teardownAudio();
    interimCbRef.current('');
    setPhase('idle');
    setProgress(null);
  }, [teardownAudio]);

  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      wantRef.current = false;
      const ac = abortRef.current;
      abortRef.current = null;
      if (ac) {
        try {
          ac.abort();
        } catch {
          // ignore
        }
      }
      teardownAudio();
    };
  }, [teardownAudio]);

  return {
    supported,
    listening: phase === 'listening',
    starting: phase === 'loading-model' || phase === 'starting-audio',
    phase,
    progress,
    error,
    start,
    stop,
  };
}
