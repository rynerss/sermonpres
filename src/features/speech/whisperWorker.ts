/**
 * Dedicated worker that runs offline Whisper (Transformers.js + ONNX Runtime
 * Web) away from the UI thread. WebAssembly inference blocks its thread for a
 * few seconds per clip, so keeping it here lets microphone capture, status
 * updates and the rest of the page stay responsive; WebGPU runs here too.
 *
 * The worker reads models only from Cache Storage (filled by the Settings
 * downloader) and never touches the network. One pipeline is kept loaded at a
 * time; `load` swaps it, `release` frees it.
 */
import { env, LogLevel, pipeline } from '@huggingface/transformers';
import {
  WHISPER_DTYPE_BY_BACKEND,
  whisperModelDef,
  type WhisperBackend,
  type WhisperLocalModelId,
} from './whisperLocalConfig';
import { cleanWhisperTranscript } from './whisperLocalText';

export type WhisperWorkerRequest =
  | { id: number; type: 'load'; modelId: WhisperLocalModelId; backend: WhisperBackend }
  | { id: number; type: 'transcribe'; samples: Float32Array }
  | { id: number; type: 'release' };

export interface WhisperWorkerError {
  name: string;
  message: string;
  code?: string;
}

export type WhisperWorkerResponse =
  | { id: number; ok: true; result?: unknown }
  | { id: number; ok: false; error: WhisperWorkerError };

interface TranscriptItem {
  text?: string;
}

type WhisperPipe = ((
  audio: Float32Array,
  options?: Record<string, unknown>,
) => Promise<TranscriptItem | TranscriptItem[]>) & {
  dispose?: () => Promise<void>;
};

const scope = self as unknown as {
  location: { href: string };
  crossOriginIsolated: boolean;
  hardwareConcurrency?: number;
  postMessage: (message: WhisperWorkerResponse) => void;
  onmessage: ((event: MessageEvent<WhisperWorkerRequest>) => void) | null;
};

// ONNX Runtime's WASM runtime is served from our own origin (public/ort).
const ortBase = new URL(`${import.meta.env.BASE_URL}ort/`, scope.location.href).href;
const crossOriginIsolated = scope.crossOriginIsolated === true;
const cores = scope.hardwareConcurrency && scope.hardwareConcurrency > 0 ? scope.hardwareConcurrency : 4;
const threads = crossOriginIsolated ? Math.max(1, Math.min(4, cores)) : 1;

env.useBrowserCache = true;
env.useCustomCache = false;
env.allowLocalModels = false;
// allowRemoteModels must be true so Transformers.js can resolve the Hugging Face
// URLs. With useBrowserCache=true and every file pre-cached under its exact HF
// URL, lookups hit Cache Storage and never touch the network during listening.
env.allowRemoteModels = true;
env.logLevel = LogLevel.ERROR;
const onnxWasm = (
  env.backends.onnx as unknown as {
    wasm?: { wasmPaths?: { mjs: string; wasm: string }; numThreads?: number; proxy?: boolean };
  }
).wasm;
if (onnxWasm) {
  onnxWasm.wasmPaths = {
    mjs: `${ortBase}ort-wasm-simd-threaded.asyncify.mjs`,
    wasm: `${ortBase}ort-wasm-simd-threaded.asyncify.wasm`,
  };
  onnxWasm.numThreads = threads;
  onnxWasm.proxy = false;
}

interface ActivePipeline {
  key: string;
  modelId: WhisperLocalModelId;
  backend: WhisperBackend;
  pipe: WhisperPipe;
}

let active: ActivePipeline | null = null;

async function disposeActive(): Promise<void> {
  const current = active;
  active = null;
  if (!current) return;
  try {
    await current.pipe.dispose?.();
  } catch {
    // Release errors are harmless once the reference is dropped.
  }
}

async function loadPipeline(modelId: WhisperLocalModelId, backend: WhisperBackend): Promise<ActivePipeline> {
  const key = `${modelId}:${backend}`;
  if (active && active.key === key) return active;
  await disposeActive();
  const def = whisperModelDef(modelId);
  const pipe = (await pipeline('automatic-speech-recognition', def.repoId, {
    device: backend,
    dtype: WHISPER_DTYPE_BY_BACKEND[backend],
    revision: def.revision,
  })) as unknown as WhisperPipe;
  active = { key, modelId, backend, pipe };
  return active;
}

function toWorkerError(err: unknown): WhisperWorkerError {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return {
      name: err.name || 'Error',
      message: err.message || String(err),
      code: typeof code === 'string' ? code : undefined,
    };
  }
  return { name: 'Error', message: String(err) };
}

async function handle(request: WhisperWorkerRequest): Promise<void> {
  const { id } = request;
  try {
    if (request.type === 'load') {
      const loaded = await loadPipeline(request.modelId, request.backend);
      scope.postMessage({ id, ok: true, result: { modelId: loaded.modelId, backend: loaded.backend } });
      return;
    }
    if (request.type === 'transcribe') {
      if (!active) throw new Error('No offline Whisper model is loaded.');
      const { modelId, backend, pipe } = active;
      const isEnglishOnly = /\.en$/.test(modelId);
      // English-only Whisper models reject language/task options.
      const output = await pipe(request.samples, isEnglishOnly ? {} : { language: 'en', task: 'transcribe' });
      const item = Array.isArray(output) ? output[0] : output;
      const text = cleanWhisperTranscript(typeof item?.text === 'string' ? item.text : '');
      scope.postMessage({ id, ok: true, result: { text, backend } });
      return;
    }
    // release
    await disposeActive();
    scope.postMessage({ id, ok: true });
  } catch (err) {
    scope.postMessage({ id, ok: false, error: toWorkerError(err) });
  }
}

// Requests are handled strictly one at a time: ONNX Runtime sessions are not
// re-entrant, and model swaps must not race with an inference still running.
let chain: Promise<void> = Promise.resolve();
scope.onmessage = event => {
  const request = event.data;
  chain = chain.then(
    () => handle(request),
    () => handle(request),
  );
};
