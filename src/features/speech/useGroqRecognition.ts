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
import { GroqRequestError, explainGroqError, isRetryableGroqError, transcribeWithGroq } from './groqClient';
import { GROQ_AUDIO_SAMPLE_RATE, type GroqConfig } from './groqConfig';
import { SpeechChunker, type SpeechChunk } from './speechChunker';
import { dedupeOverlap } from './transcriptText';
import { getAudioContextCtor } from './voskConfig';

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_QUEUED_CHUNKS = 3;
const MAX_MERGED_SECONDS = 30;
const RETRY_DELAYS_MS = [800, 2000];
const MAX_RETRY_AFTER_SEC = 12;
const PROMPT_CONTEXT_CHARS = 400;

export type GroqPhase = 'idle' | 'starting-audio' | 'listening';

export const GROQ_UNSUPPORTED_MESSAGE =
  'Groq Whisper needs microphone access, Web Audio and fetch on a secure page (https:// or localhost). Open this page directly in a modern browser — or switch to Offline (Vosk).';

export const GROQ_NO_KEY_MESSAGE = 'Add your Groq API key in Settings to use Groq Whisper.';

export const GROQ_OFFLINE_MESSAGE =
  "You're offline — Groq Whisper needs an internet connection. Reconnect and try again, or switch to Vosk (offline).";

export const QUEUE_DROP_WARNING =
  'Groq is responding slowly, so an older audio chunk was dropped. Recognition is still running — check your connection.';

/** Capabilities needed by the cloud Groq Whisper engine. */
export function isGroqSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof fetch === 'function' &&
    typeof FormData !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    getAudioContextCtor() !== null &&
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia
  );
}

export interface UseGroqRecognitionOptions {
  config: GroqConfig;
  onFinal: (text: string) => void;
  onInterim?: (text: string) => void;
}

export interface UseGroqRecognitionResult {
  supported: boolean;
  listening: boolean;
  /** true while opening the microphone */
  starting: boolean;
  phase: GroqPhase;
  /** true while a speech chunk is queued or being transcribed by Groq */
  transcribing: boolean;
  error: string | null;
  /** non-fatal notice (e.g. a dropped chunk) while listening continues */
  warning: string | null;
  start: () => void;
  stop: () => void;
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}

/**
 * Cloud speech recognition using Groq's Whisper large-v3 API.
 * Captures microphone audio locally, slices it into speech-only 16 kHz mono WAV
 * chunks with a small overlap, uploads chunks sequentially to Groq and feeds
 * deduplicated final text to `onFinal`. Failures are reported clearly and a
 * stop/failure always cancels in-flight requests and returns to idle.
 */
export function useGroqRecognition({
  config,
  onFinal,
  onInterim,
}: UseGroqRecognitionOptions): UseGroqRecognitionResult {
  const supported = useMemo(() => isGroqSupported(), []);
  const [phase, setPhase] = useState<GroqPhase>('idle');
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const configRef = useRef(config);
  configRef.current = config;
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
  /** Session id of the pump currently uploading, or null when idle. */
  const uploadingSessionRef = useRef<number | null>(null);
  const inFlightRef = useRef<AbortController | null>(null);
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

  const abortInFlight = useCallback(() => {
    const ac = inFlightRef.current;
    inFlightRef.current = null;
    queueRef.current = [];
    uploadingSessionRef.current = null;
    previousTextRef.current = '';
    if (ac) {
      try {
        ac.abort();
      } catch {
        // ignore
      }
    }
  }, []);

  const failWith = useCallback(
    (message: string) => {
      sessionRef.current += 1;
      wantRef.current = false;
      abortInFlight();
      teardownAudio();
      interimCbRef.current?.('');
      setPhase('idle');
      setTranscribing(false);
      setWarning(null);
      setError(message);
    },
    [abortInFlight, teardownAudio],
  );

  const postChunk = useCallback(async (chunk: SpeechChunk, session: number): Promise<void> => {
    const cfg = configRef.current;
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      if (sessionRef.current !== session || !wantRef.current) throw abortError();

      if (attempt > 0) {
        const retryAfter = lastError instanceof GroqRequestError ? lastError.retryAfterSec : undefined;
        const delayMs =
          retryAfter !== undefined
            ? Math.min(retryAfter * 1000, MAX_RETRY_AFTER_SEC * 1000)
            : RETRY_DELAYS_MS[attempt - 1];
        await wait(delayMs);
        if (sessionRef.current !== session || !wantRef.current) throw abortError();
      }

      const controller = new AbortController();
      inFlightRef.current = controller;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, REQUEST_TIMEOUT_MS);

      try {
        const text = await transcribeWithGroq({
          apiKey: cfg.apiKey,
          model: cfg.model,
          samples: chunk.samples,
          sampleRate: chunk.sampleRate,
          previousText: previousTextRef.current.slice(-PROMPT_CONTEXT_CHARS),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (inFlightRef.current === controller) inFlightRef.current = null;
        if (sessionRef.current !== session || !wantRef.current) throw abortError();

        const cleaned = dedupeOverlap(previousTextRef.current, text);
        if (cleaned) {
          previousTextRef.current = `${previousTextRef.current} ${cleaned}`.trim().slice(-PROMPT_CONTEXT_CHARS);
          setWarning(null);
          finalCbRef.current(cleaned);
        }
        return;
      } catch (err) {
        clearTimeout(timer);
        if (inFlightRef.current === controller) inFlightRef.current = null;
        if (sessionRef.current !== session || !wantRef.current) throw abortError();

        if (timedOut) {
          lastError = new GroqRequestError('Groq did not respond in time.', {
            status: null,
            code: 'timeout',
          });
        } else if (isAbortError(err)) {
          throw abortError();
        } else {
          lastError = err;
        }

        const retryAfter = lastError instanceof GroqRequestError ? lastError.retryAfterSec : undefined;
        const canRetry =
          isRetryableGroqError(lastError) &&
          attempt < RETRY_DELAYS_MS.length &&
          (retryAfter === undefined || retryAfter <= MAX_RETRY_AFTER_SEC);
        if (!canRetry) throw lastError;
      }
    }
    if (lastError) throw lastError;
  }, []);

  const pumpQueue = useCallback(
    async (session: number) => {
      // One upload pump per session. A pump from a previous (stopped) session
      // may still be unwinding, so the guard is scoped to the session id and
      // its cleanup never clears a newer session's busy flag.
      if (uploadingSessionRef.current === session) return;
      uploadingSessionRef.current = session;
      try {
        while (sessionRef.current === session && wantRef.current && queueRef.current.length > 0) {
          const chunk = queueRef.current.shift()!;
          setTranscribing(true);
          try {
            await postChunk(chunk, session);
          } catch (err) {
            if (sessionRef.current !== session || !wantRef.current || isAbortError(err)) return;
            failWith(explainGroqError(err));
            return;
          }
        }
      } finally {
        if (uploadingSessionRef.current === session) uploadingSessionRef.current = null;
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
    [failWith, postChunk],
  );
  pumpRef.current = session => {
    void pumpQueue(session);
  };

  const enqueueChunk = useCallback((chunk: SpeechChunk, session: number) => {
    if (sessionRef.current !== session || !wantRef.current) return;
    const q = queueRef.current;
    q.push(chunk);

    // Backpressure: if uploads fall behind, merge the oldest queued chunks
    // (keeping the audio) instead of growing memory without bound.
    while (q.length > MAX_QUEUED_CHUNKS) {
      const first = q.shift()!;
      const second = q.shift()!;
      const merged = concatFloat32Arrays([first.samples, second.samples]);
      if (merged.length <= MAX_MERGED_SECONDS * GROQ_AUDIO_SAMPLE_RATE) {
        q.unshift({ samples: merged, sampleRate: first.sampleRate, reason: second.reason });
      } else {
        q.unshift(second);
        setWarning(QUEUE_DROP_WARNING);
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
          `Could not start Groq audio capture: ${err instanceof Error ? err.message : 'unknown error'}.`,
        );
      }

      const chunker = new SpeechChunker({ sampleRate: GROQ_AUDIO_SAMPLE_RATE });
      chunkerRef.current = chunker;
      sourceRef.current = source;
      processorRef.current = processor;

      let processErrors = 0;
      processor.onaudioprocess = event => {
        if (sessionRef.current !== session || !wantRef.current) return;
        try {
          const input = event.inputBuffer.getChannelData(0);
          const resampled = resampleFloat32(input, ctx.sampleRate, GROQ_AUDIO_SAMPLE_RATE);
          for (const chunk of chunker.push(resampled)) enqueueChunk(chunk, session);
        } catch (err) {
          processErrors += 1;
          if (processErrors <= 2) console.warn('[SermonPres] Groq audio processing failed:', err);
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
    const cfg = configRef.current;

    if (!isGroqSupported()) {
      setError(GROQ_UNSUPPORTED_MESSAGE);
      return;
    }
    if (!cfg.apiKey.trim()) {
      setError(GROQ_NO_KEY_MESSAGE);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError(GROQ_OFFLINE_MESSAGE);
      return;
    }
    if (wantRef.current) return;

    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      setError(GROQ_UNSUPPORTED_MESSAGE);
      return;
    }

    wantRef.current = true;
    queueRef.current = [];
    uploadingSessionRef.current = null;
    previousTextRef.current = '';
    const session = ++sessionRef.current;

    // Create/resume the AudioContext synchronously in the click handler so
    // browser autoplay rules allow it after the async mic permission prompt.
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

    setPhase('starting-audio');
    setTranscribing(false);

    void (async () => {
      try {
        await openAudio(session);
      } catch (err) {
        if (sessionRef.current !== session) return;
        if (isAbortError(err)) return;
        failWith(
          err instanceof Error && err.message
            ? err.message
            : 'Groq Whisper could not start. Click Start listening to try again.',
        );
      }
    })();
  }, [openAudio, failWith]);

  const stop = useCallback(() => {
    sessionRef.current += 1;
    wantRef.current = false;
    abortInFlight();
    teardownAudio();
    interimCbRef.current?.('');
    setPhase('idle');
    setTranscribing(false);
    setWarning(null);
  }, [abortInFlight, teardownAudio]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOffline = () => {
      if (wantRef.current) failWith(GROQ_OFFLINE_MESSAGE);
    };
    window.addEventListener('offline', onOffline);
    return () => window.removeEventListener('offline', onOffline);
  }, [failWith]);

  useEffect(() => {
    return () => {
      sessionRef.current += 1;
      wantRef.current = false;
      abortInFlight();
      teardownAudio();
    };
  }, [abortInFlight, teardownAudio]);

  return {
    supported,
    listening: phase === 'listening',
    starting: phase === 'starting-audio',
    phase,
    transcribing,
    error,
    warning,
    start,
    stop,
  };
}
