import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  abortError,
  concatFloat32Arrays,
  explainMicError,
  isAbortError,
  openMicrophoneStream,
  resampleFloat32,
  stopStreamTracks,
} from './audioUtils';
import { SpeechChunker, type SpeechChunk } from './speechChunker';
import { dedupeOverlap } from './transcriptText';
import { getAudioContextCtor } from './voskConfig';
import {
  WHISPER_LOCAL_CHUNK_OPTIONS,
  WHISPER_SAMPLE_RATE,
  type WhisperBackend,
  type WhisperLocalModelId,
} from './whisperLocalConfig';
import { detectWhisperBackend, ensureWhisperPipeline, transcribeWhisperChunk } from './whisperLocalRuntime';
import { explainWhisperLocalError } from './whisperLocalText';

/** Keep queued clips bounded; when Whisper falls behind, neighbouring clips merge. */
const MAX_QUEUED_CHUNKS = 3;
/** Whisper's encoder window is 30 s, so never merge beyond that. */
const MAX_MERGED_SECONDS = 29;
const PROMPT_CONTEXT_CHARS = 400;

export type WhisperLocalPhase = 'idle' | 'loading-model' | 'starting-audio' | 'listening';

export const WHISPER_LOCAL_UNSUPPORTED_MESSAGE =
  'Offline Whisper needs WebAssembly, Cache Storage, Web Audio and microphone access on a secure page (https:// or localhost). Open this page directly in a modern browser — or switch to Vosk.';

export const WHISPER_QUEUE_DROP_WARNING =
  'This device is transcribing slower than speech, so an older clip was dropped. Try the Base model, close other tabs, or switch to Vosk.';

/** Capabilities needed by the on-device Whisper engine. */
export function isWhisperLocalSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof WebAssembly !== 'undefined' &&
    typeof caches !== 'undefined' &&
    getAudioContextCtor() !== null &&
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia
  );
}

export interface UseWhisperLocalRecognitionOptions {
  modelId: WhisperLocalModelId;
  onFinal: (text: string) => void;
  onInterim?: (text: string) => void;
}

export interface UseWhisperLocalRecognitionResult {
  supported: boolean;
  listening: boolean;
  /** true while loading the model into memory or opening the microphone */
  starting: boolean;
  phase: WhisperLocalPhase;
  /** true while a speech clip is queued or being transcribed on-device */
  transcribing: boolean;
  /** Backend the loaded model is running on, once known (WebGPU or WebAssembly). */
  backend: WhisperBackend | null;
  /** Backend this browser prefers (WebGPU when available, otherwise WebAssembly). */
  preferredBackend: WhisperBackend | null;
  error: string | null;
  /** non-fatal notice (e.g. a dropped clip) while listening continues */
  warning: string | null;
  start: () => void;
  stop: () => void;
}

/**
 * Offline speech recognition with Whisper running on this device through
 * Transformers.js + ONNX Runtime Web. Captures microphone audio, slices it into
 * speech-only 16 kHz mono chunks (with a longer silence wait than the cloud
 * engine so a chapter and verse stay in one clip), transcribes them one at a
 * time on WebGPU (or WebAssembly) and feeds deduplicated final text to
 * `onFinal`. Failures are reported clearly; stop always returns to idle
 * immediately, and a late result from a stopped session is discarded.
 */
export function useWhisperLocalRecognition({
  modelId,
  onFinal,
  onInterim,
}: UseWhisperLocalRecognitionOptions): UseWhisperLocalRecognitionResult {
  const supported = useMemo(() => isWhisperLocalSupported(), []);
  const [phase, setPhase] = useState<WhisperLocalPhase>('idle');
  const [transcribing, setTranscribing] = useState(false);
  const [backend, setBackend] = useState<WhisperBackend | null>(null);
  const [preferredBackend, setPreferredBackend] = useState<WhisperBackend | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const modelRef = useRef(modelId);
  modelRef.current = modelId;
  const finalCbRef = useRef(onFinal);
  finalCbRef.current = onFinal;
  const interimCbRef = useRef(onInterim);
  interimCbRef.current = onInterim;

  const wantRef = useRef(false);
  const sessionRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const chunkerRef = useRef<SpeechChunker | null>(null);
  const queueRef = useRef<SpeechChunk[]>([]);
  /** Session id of the pump currently transcribing, or null when idle. */
  const pumpingSessionRef = useRef<number | null>(null);
  /** Model and backend chosen when the current session started. */
  const sessionModelRef = useRef<WhisperLocalModelId>(modelId);
  const sessionPreferredBackendRef = useRef<WhisperBackend>('wasm');
  /** Aborts waiting for the model to load (the ONNX call itself cannot be aborted). */
  const startAbortRef = useRef<AbortController | null>(null);
  const previousTextRef = useRef('');
  const pumpRef = useRef<(session: number) => void>(() => {});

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
    const stream = streamRef.current;
    streamRef.current = null;
    stopStreamTracks(stream);
    const ctx = ctxRef.current;
    ctxRef.current = null;
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
    chunkerRef.current = null;
  }, []);

  const cancelPending = useCallback(() => {
    const ac = startAbortRef.current;
    startAbortRef.current = null;
    if (ac) {
      try {
        ac.abort();
      } catch {
        // ignore
      }
    }
    queueRef.current = [];
    pumpingSessionRef.current = null;
    previousTextRef.current = '';
  }, []);

  const failWith = useCallback(
    (message: string) => {
      sessionRef.current += 1;
      wantRef.current = false;
      cancelPending();
      teardownAudio();
      interimCbRef.current?.('');
      setPhase('idle');
      setTranscribing(false);
      setWarning(null);
      setError(message);
    },
    [cancelPending, teardownAudio],
  );

  const transcribeChunk = useCallback(async (chunk: SpeechChunk, session: number): Promise<void> => {
    const model = sessionModelRef.current;
    const preferred = sessionPreferredBackendRef.current;
    let result;
    try {
      result = await transcribeWhisperChunk(model, preferred, chunk.samples);
    } catch (err) {
      if (sessionRef.current !== session || !wantRef.current) throw abortError();
      throw err;
    }
    if (sessionRef.current !== session || !wantRef.current) throw abortError();

    setBackend(prev => (prev === result.backend ? prev : result.backend));
    const cleaned = dedupeOverlap(previousTextRef.current, result.text);
    if (cleaned) {
      previousTextRef.current = `${previousTextRef.current} ${cleaned}`.trim().slice(-PROMPT_CONTEXT_CHARS);
      setWarning(null);
      finalCbRef.current(cleaned);
    }
  }, []);

  const pumpQueue = useCallback(
    async (session: number) => {
      // One transcription pump per session. A pump from a previous (stopped)
      // session may still be unwinding inside ONNX Runtime, so the guard is
      // scoped to the session id and its cleanup never clears a newer session.
      if (pumpingSessionRef.current === session) return;
      pumpingSessionRef.current = session;
      try {
        while (sessionRef.current === session && wantRef.current && queueRef.current.length > 0) {
          const chunk = queueRef.current.shift()!;
          setTranscribing(true);
          try {
            await transcribeChunk(chunk, session);
          } catch (err) {
            if (sessionRef.current !== session || !wantRef.current || isAbortError(err)) return;
            failWith(explainWhisperLocalError(err));
            return;
          }
        }
      } finally {
        if (pumpingSessionRef.current === session) pumpingSessionRef.current = null;
        if (sessionRef.current === session) {
          setTranscribing(queueRef.current.length > 0 && wantRef.current);
          // A chunk may have been queued between the loop check and clearing the flag.
          if (wantRef.current && queueRef.current.length > 0) {
            queueMicrotask(() => {
              if (sessionRef.current === session && wantRef.current) pumpRef.current(session);
            });
          }
        }
      }
    },
    [failWith, transcribeChunk],
  );
  pumpRef.current = session => {
    void pumpQueue(session);
  };

  const enqueueChunk = useCallback((chunk: SpeechChunk, session: number) => {
    if (sessionRef.current !== session || !wantRef.current) return;
    const q = queueRef.current;
    q.push(chunk);

    // Backpressure: if the device transcribes slower than speech, merge the
    // oldest queued clips (keeping the audio) instead of growing memory without
    // bound. Only drop when even the merged clip would not fit Whisper's window.
    while (q.length > MAX_QUEUED_CHUNKS) {
      const first = q.shift()!;
      const second = q.shift()!;
      const merged = concatFloat32Arrays([first.samples, second.samples]);
      if (merged.length <= MAX_MERGED_SECONDS * WHISPER_SAMPLE_RATE) {
        q.unshift({ samples: merged, sampleRate: first.sampleRate, reason: second.reason });
      } else {
        q.unshift(second);
        setWarning(WHISPER_QUEUE_DROP_WARNING);
      }
    }

    setTranscribing(true);
    pumpRef.current(session);
  }, []);

  const openAudio = useCallback(
    async (session: number) => {
      let stream: MediaStream;
      try {
        stream = await openMicrophoneStream();
      } catch (err) {
        throw new Error(explainMicError(err));
      }
      if (sessionRef.current !== session || !wantRef.current) {
        stopStreamTracks(stream);
        return;
      }
      streamRef.current = stream;

      const ctx = ctxRef.current;
      if (!ctx) {
        stopStreamTracks(stream);
        return;
      }

      let source: MediaStreamAudioSourceNode;
      let processor: ScriptProcessorNode;
      try {
        if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
        if (sessionRef.current !== session || !wantRef.current) return;
        source = ctx.createMediaStreamSource(stream);
        processor = ctx.createScriptProcessor(4096, 1, 1);
      } catch (err) {
        throw new Error(
          `Could not start Whisper audio capture: ${err instanceof Error ? err.message : 'unknown error'}.`,
        );
      }

      const chunker = new SpeechChunker({
        sampleRate: WHISPER_SAMPLE_RATE,
        // Backend-specific chunking: WebGPU can handle longer clips; WebAssembly
        // needs shorter ones to keep up with real-time speech.
        ...WHISPER_LOCAL_CHUNK_OPTIONS[sessionPreferredBackendRef.current ?? 'wasm'],
      });
      chunkerRef.current = chunker;
      sourceRef.current = source;
      processorRef.current = processor;

      let processErrors = 0;
      processor.onaudioprocess = event => {
        if (sessionRef.current !== session || !wantRef.current) return;
        try {
          const input = event.inputBuffer.getChannelData(0);
          const resampled = resampleFloat32(input, ctx.sampleRate, WHISPER_SAMPLE_RATE);
          for (const chunk of chunker.push(resampled)) enqueueChunk(chunk, session);
        } catch (err) {
          processErrors += 1;
          if (processErrors <= 2) console.warn('[SermonPres] Whisper audio processing failed:', err);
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
      setError(null);
    },
    [enqueueChunk, failWith],
  );

  const start = useCallback(() => {
    setError(null);
    setWarning(null);

    if (!isWhisperLocalSupported()) {
      setError(WHISPER_LOCAL_UNSUPPORTED_MESSAGE);
      return;
    }
    if (wantRef.current) return;

    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      setError(WHISPER_LOCAL_UNSUPPORTED_MESSAGE);
      return;
    }

    const model = modelRef.current;
    wantRef.current = true;
    queueRef.current = [];
    pumpingSessionRef.current = null;
    previousTextRef.current = '';
    sessionModelRef.current = model;
    const session = ++sessionRef.current;

    // Create/resume the AudioContext synchronously in the click handler so
    // browser autoplay rules allow it after model loading and mic permission.
    let ctx: AudioContext;
    try {
      ctx = new Ctor();
    } catch (err) {
      wantRef.current = false;
      setError(`Could not start audio capture: ${err instanceof Error ? err.message : 'unknown error'}.`);
      return;
    }
    ctxRef.current = ctx;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});

    const startAbort = new AbortController();
    startAbortRef.current = startAbort;
    setPhase('loading-model');
    setTranscribing(false);

    void (async () => {
      try {
        const info = await detectWhisperBackend();
        if (sessionRef.current !== session || !wantRef.current) throw abortError();
        setPreferredBackend(info.backend);
        sessionPreferredBackendRef.current = info.backend;
        const loaded = await ensureWhisperPipeline(model, info.backend, { signal: startAbort.signal });
        if (sessionRef.current !== session || !wantRef.current) throw abortError();
        setBackend(loaded.backend);
        setPhase('starting-audio');
        await openAudio(session);
      } catch (err) {
        if (sessionRef.current !== session) return;
        if (isAbortError(err) || !wantRef.current) return;
        failWith(explainWhisperLocalError(err));
      }
    })();
  }, [openAudio, failWith]);

  const stop = useCallback(() => {
    sessionRef.current += 1;
    wantRef.current = false;
    cancelPending();
    teardownAudio();
    interimCbRef.current?.('');
    setPhase('idle');
    setTranscribing(false);
    setWarning(null);
  }, [cancelPending, teardownAudio]);

  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      wantRef.current = false;
      cancelPending();
      teardownAudio();
    };
  }, [cancelPending, teardownAudio]);

  return {
    supported,
    listening: phase === 'listening',
    starting: phase === 'loading-model' || phase === 'starting-audio',
    phase,
    transcribing,
    backend,
    preferredBackend,
    error,
    warning,
    start,
    stop,
  };
}
