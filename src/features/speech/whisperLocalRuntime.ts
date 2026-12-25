import { abortError } from './audioUtils';
import {
  formatWhisperSize,
  whisperModelSizeBytes,
  type WhisperBackend,
  type WhisperLocalModelId,
} from './whisperLocalConfig';
import { getWhisperCacheStatus, WhisperLocalError, type WhisperCacheStatus } from './whisperLocalModels';
import { whisperModelMissingMessage } from './whisperLocalText';
import type { WhisperWorkerRequest, WhisperWorkerResponse } from './whisperWorker';

/**
 * Main-thread client for the offline Whisper worker (Transformers.js + ONNX
 * Runtime Web). The model itself runs in `whisperWorker.ts` so a few seconds
 * of WebAssembly inference never freezes the page or microphone capture.
 *
 * WebGPU is used when the browser exposes it; otherwise (or if WebGPU fails at
 * load or inference time) the quantised WebAssembly build is used. Models are
 * read from Cache Storage only — the worker disables remote models, so
 * listening never touches the network. Callers can stop waiting at any time
 * (the hook ignores late results); aborting a model load also terminates the
 * worker so a cancelled load really stops.
 */

export interface WhisperBackendInfo {
  backend: WhisperBackend;
  webGpuAvailable: boolean;
  crossOriginIsolated: boolean;
  /** Threads the WebAssembly fallback may use (1 without cross-origin isolation). */
  threads: number;
}

const ORT_BASE = `${import.meta.env.BASE_URL}ort/`;
export const ORT_WASM_FACTORY_URL = `${ORT_BASE}ort-wasm-simd-threaded.asyncify.mjs`;
export const ORT_WASM_BINARY_URL = `${ORT_BASE}ort-wasm-simd-threaded.asyncify.wasm`;

/** Loading a model into GPU/WASM memory is slow on first use, but not minutes. */
export const WHISPER_LOAD_TIMEOUT_MS = 120_000;
/** A single clip should finish well under a minute even on the WebAssembly fallback. */
export const WHISPER_CHUNK_TIMEOUT_MS = 75_000;

type NavigatorWithGpu = Navigator & {
  gpu?: { requestAdapter?: () => Promise<unknown | null> };
};

let backendInfoPromise: Promise<WhisperBackendInfo> | null = null;

/** Detects whether this browser can run Whisper on WebGPU (results are cached). */
export function detectWhisperBackend(force = false): Promise<WhisperBackendInfo> {
  if (!backendInfoPromise || force) {
    backendInfoPromise = (async () => {
      const crossOriginIsolated = typeof window !== 'undefined' && window.crossOriginIsolated === true;
      const cores =
        typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
      const threads = crossOriginIsolated ? Math.max(1, Math.min(4, cores)) : 1;
      let webGpuAvailable = false;
      try {
        const gpu = typeof navigator !== 'undefined' ? (navigator as NavigatorWithGpu).gpu : undefined;
        if (gpu && typeof gpu.requestAdapter === 'function') {
          const adapter = await gpu.requestAdapter();
          webGpuAvailable = !!adapter;
        }
      } catch {
        webGpuAvailable = false;
      }
      return {
        backend: webGpuAvailable ? 'webgpu' : 'wasm',
        webGpuAvailable,
        crossOriginIsolated,
        threads,
      } satisfies WhisperBackendInfo;
    })().catch(err => {
      backendInfoPromise = null;
      throw err;
    });
  }
  return backendInfoPromise;
}

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
};

let worker: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();
/** Models whose WebGPU path failed in this page; later attempts go straight to WASM. */
const webGpuFailures = new Set<WhisperLocalModelId>();

function workerFailure(message: string): WhisperLocalError {
  return new WhisperLocalError('backend-failed', message);
}

function rejectAllPending(err: unknown): void {
  for (const [, entry] of pending) {
    entry.cleanup();
    entry.reject(err);
  }
  pending.clear();
}

/** Stops the worker immediately, freeing its WASM heap and GPU buffers. */
function terminateWorker(reason: string): void {
  const current = worker;
  worker = null;
  if (current) {
    current.onmessage = null;
    current.onerror = null;
    current.onmessageerror = null;
    current.terminate();
  }
  rejectAllPending(workerFailure(reason));
}

function getWorker(): Worker {
  if (worker) return worker;
  let created: Worker;
  try {
    created = new Worker(new URL('./whisperWorker.ts', import.meta.url), { type: 'module' });
  } catch (err) {
    throw workerFailure(`Offline Whisper could not start its background worker (${shortError(err)}).`);
  }
  created.onmessage = (event: MessageEvent<WhisperWorkerResponse>) => {
    const message = event.data;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    entry.cleanup();
    if (message.ok) {
      entry.resolve(message.result);
    } else {
      const err = new Error(message.error.message);
      err.name = message.error.name;
      if (message.error.code) (err as Error & { code?: string }).code = message.error.code;
      entry.reject(err);
    }
  };
  created.onerror = event => {
    if (worker !== created) return;
    const detail = event.message || 'the background worker stopped unexpectedly';
    terminateWorker(
      `Offline Whisper's background worker stopped unexpectedly (${detail}). Click Start listening to try again, or switch to Vosk.`,
    );
  };
  created.onmessageerror = () => {
    if (worker !== created) return;
    terminateWorker("Offline Whisper's background worker sent an unreadable message. Try again or switch to Vosk.");
  };
  worker = created;
  return created;
}

interface WorkerRequestOptions {
  signal?: AbortSignal;
  timeoutMs: number;
  /** Terminate the worker (freeing memory) if the request times out. */
  terminateOnTimeout?: boolean;
  /** Terminate the worker (stopping the ongoing load) if the signal aborts. */
  terminateOnAbort?: boolean;
}

function requestWorker<T>(
  request: WhisperWorkerRequest,
  timeoutError: string,
  options: WorkerRequestOptions,
): Promise<T> {
  if (options.signal?.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    let current: Worker;
    try {
      current = getWorker();
    } catch (err) {
      reject(err);
      return;
    }

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (!pending.has(id)) return;
      pending.delete(id);
      cleanup();
      if (options.terminateOnAbort) {
        terminateWorker('Offline Whisper load cancelled.');
      }
      reject(abortError());
    };
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      cleanup();
      if (options.terminateOnTimeout) {
        terminateWorker(timeoutError);
      }
      reject(new WhisperLocalError('timeout', timeoutError));
    }, options.timeoutMs);

    const id = nextRequestId++;
    pending.set(id, {
      resolve: resolve as (value: unknown) => void,
      reject,
      cleanup: () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      },
    });
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      current.postMessage({ ...request, id });
    } catch (err) {
      pending.delete(id);
      cleanup();
      reject(workerFailure(`Offline Whisper could not send work to its background worker (${shortError(err)}).`));
    }
  });
}

function shortError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const line =
    raw
      .split('\n')
      .map(part => part.trim())
      .find(Boolean) ?? 'unknown error';
  return line.length > 160 ? `${line.slice(0, 157)}…` : line;
}

function wasmFallbackLabel(modelId: WhisperLocalModelId): string {
  return `the WebAssembly fallback (${formatWhisperSize(whisperModelSizeBytes(modelId, 'wasm'))})`;
}

async function isCached(modelId: WhisperLocalModelId, backend: WhisperBackend): Promise<WhisperCacheStatus | null> {
  try {
    return await getWhisperCacheStatus(modelId, backend);
  } catch {
    return null;
  }
}

/** Verifies the files exist in Cache Storage before involving the worker. */
async function assertCached(modelId: WhisperLocalModelId, backend: WhisperBackend): Promise<void> {
  const status = await isCached(modelId, backend);
  if (!status) {
    throw new WhisperLocalError(
      'cache-unavailable',
      "Offline Whisper can't read this browser's Cache Storage. Try a normal window (not private browsing) or switch to Vosk.",
    );
  }
  if (!status.ready) {
    throw new WhisperLocalError('model-missing', whisperModelMissingMessage(modelId, backend));
  }
}

function loadInWorker(
  modelId: WhisperLocalModelId,
  backend: WhisperBackend,
  signal?: AbortSignal,
): Promise<{ modelId: WhisperLocalModelId; backend: WhisperBackend }> {
  return requestWorker<{ modelId: WhisperLocalModelId; backend: WhisperBackend }>(
    { type: 'load', modelId, backend } as WhisperWorkerRequest,
    `Offline Whisper took longer than ${Math.round(
      WHISPER_LOAD_TIMEOUT_MS / 1000,
    )} seconds to load its model. Try again, choose Base English, update your browser, or switch to Vosk.`,
    {
      signal,
      timeoutMs: WHISPER_LOAD_TIMEOUT_MS,
      terminateOnTimeout: true,
      terminateOnAbort: signal !== undefined,
    },
  );
}

export interface WhisperLoadResult {
  backend: WhisperBackend;
  /** True when WebGPU was unavailable at runtime and WebAssembly took over. */
  fellBack: boolean;
}

/** Loads the model into the worker (used when Start listening is pressed). */
export async function ensureWhisperPipeline(
  modelId: WhisperLocalModelId,
  preferredBackend: WhisperBackend,
  options: { signal?: AbortSignal } = {},
): Promise<WhisperLoadResult> {
  if (options.signal?.aborted) throw abortError();
  if (!backendInfoPromise) await detectWhisperBackend();
  const wanted: WhisperBackend = preferredBackend === 'webgpu' && webGpuFailures.has(modelId) ? 'wasm' : preferredBackend;
  await assertCached(modelId, wanted);
  if (options.signal?.aborted) throw abortError();

  try {
    const loaded = await loadInWorker(modelId, wanted, options.signal);
    return { backend: loaded.backend, fellBack: loaded.backend !== preferredBackend };
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) throw err;
    if (err instanceof WhisperLocalError && err.code === 'timeout') throw err;
    if (wanted !== 'webgpu') {
      throw new WhisperLocalError(
        'backend-failed',
        `Offline Whisper could not start on this device (${shortError(err)}). Try another browser such as Chrome or Edge, or switch to Vosk.`,
      );
    }

    // WebGPU failed while building the model — remember that and try WebAssembly.
    webGpuFailures.add(modelId);
    const fallbackStatus = await isCached(modelId, 'wasm');
    if (!fallbackStatus?.ready) {
      throw new WhisperLocalError(
        'backend-failed',
        `WebGPU could not start offline Whisper (${shortError(err)}), and ${wasmFallbackLabel(modelId)} isn't downloaded yet. Add it under Settings → Offline Whisper, update your browser, or switch to Vosk.`,
      );
    }
    if (options.signal?.aborted) throw abortError();
    try {
      const loaded = await loadInWorker(modelId, 'wasm', options.signal);
      return { backend: loaded.backend, fellBack: true };
    } catch (fallbackErr) {
      if (options.signal?.aborted) throw abortError();
      throw new WhisperLocalError(
        'backend-failed',
        `Offline Whisper could not start with WebGPU (${shortError(err)}) or WebAssembly (${shortError(fallbackErr)}). Try another browser such as Chrome or Edge, or switch to Vosk.`,
      );
    }
  }
}

export interface WhisperTranscribeResult {
  text: string;
  backend: WhisperBackend;
}

function transcribeInWorker(
  samples: Float32Array,
  options: { signal?: AbortSignal } = {},
): Promise<{ text: string; backend: WhisperBackend }> {
  return requestWorker<{ text: string; backend: WhisperBackend }>(
    { type: 'transcribe', samples } as WhisperWorkerRequest,
    `Offline Whisper took longer than ${Math.round(
      WHISPER_CHUNK_TIMEOUT_MS / 1000,
    )} seconds to transcribe a clip. Try again, choose Base English, close other tabs, or switch to Vosk.`,
    {
      signal: options.signal,
      timeoutMs: WHISPER_CHUNK_TIMEOUT_MS,
      terminateOnTimeout: true,
    },
  );
}

/** Transcribes one 16 kHz mono clip. Inference failure on WebGPU falls back to WebAssembly once. */
export async function transcribeWhisperChunk(
  modelId: WhisperLocalModelId,
  preferredBackend: WhisperBackend,
  samples: Float32Array,
  options: { signal?: AbortSignal } = {},
): Promise<WhisperTranscribeResult> {
  if (options.signal?.aborted) throw abortError();
  if (!backendInfoPromise) await detectWhisperBackend();
  const wanted: WhisperBackend = preferredBackend === 'webgpu' && webGpuFailures.has(modelId) ? 'wasm' : preferredBackend;

  try {
    const result = await transcribeInWorker(samples, options);
    return { text: result.text, backend: result.backend };
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) throw abortError();
    if (err instanceof WhisperLocalError && err.code === 'timeout') throw err;
    if (wanted !== 'webgpu') {
      throw new WhisperLocalError(
        'backend-failed',
        `Offline Whisper could not transcribe this clip (${shortError(err)}). Try again, choose Base English, or switch to Vosk.`,
      );
    }

    // WebGPU can also fail lazily (device lost, out of memory). Fall back once.
    webGpuFailures.add(modelId);
    const fallbackStatus = await isCached(modelId, 'wasm');
    if (!fallbackStatus?.ready) {
      throw new WhisperLocalError(
        'backend-failed',
        `WebGPU stopped while transcribing (${shortError(err)}), and ${wasmFallbackLabel(modelId)} isn't downloaded. Add it under Settings → Offline Whisper, or switch to Vosk.`,
      );
    }
    try {
      await loadInWorker(modelId, 'wasm', options.signal);
      const result = await transcribeInWorker(samples, options);
      return { text: result.text, backend: result.backend };
    } catch (fallbackErr) {
      if (options.signal?.aborted) throw abortError();
      throw new WhisperLocalError(
        'backend-failed',
        `Offline Whisper could not transcribe with WebGPU (${shortError(err)}) or the WebAssembly fallback (${shortError(fallbackErr)}). Try the Base model or switch to Vosk.`,
      );
    }
  }
}

/** Stops the worker and frees the model held in GPU/WASM memory (e.g. after removing it). */
export function releaseWhisperPipeline(): Promise<void> {
  if (worker) terminateWorker('Offline Whisper was released.');
  webGpuFailures.clear();
  return Promise.resolve();
}

/** Human label for the backend that ran (or will run) Whisper. */
export function whisperBackendLabel(backend: WhisperBackend): string {
  return backend === 'webgpu' ? 'WebGPU' : 'WebAssembly';
}
