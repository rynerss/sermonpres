/**
 * Configuration for the offline Whisper engine.
 *
 * Models are ONNX exports of OpenAI's Whisper (MIT) published by the
 * `onnx-community` organisation on Hugging Face and executed locally by
 * Transformers.js + ONNX Runtime Web (WebGPU, or WebAssembly when WebGPU is
 * unavailable). The pinned revisions and byte sizes below are what the
 * downloader caches; nothing is bundled with the app itself.
 */

export type WhisperLocalModelId = 'base.en' | 'small.en';
export type WhisperBackend = 'webgpu' | 'wasm';

/** Audio format Whisper expects (16 kHz mono float samples). */
export const WHISPER_SAMPLE_RATE = 16_000;

/** Cache Storage bucket written by Transformers.js; we pre-fill it. */
export const WHISPER_CACHE_NAME = 'transformers-cache';

export const WHISPER_MODEL_STORAGE_KEY = 'sermonpres.whisperModel.v1';
export const WHISPER_READY_STORAGE_KEY = 'sermonpres.whisperReady.v1';

export const DEFAULT_WHISPER_MODEL: WhisperLocalModelId = 'base.en';

/**
 * Chunking for the local engine. Whisper processes a whole clip at once and
 * charges roughly the same for 3 s or 12 s of audio, so chunks are a little
 * longer than Groq's; the 1.8 s silence wait keeps "John chapter 3 … verse 16"
 * (spoken with a short pause) inside one chunk, and the 2 s overlap helps a
 * reference that straddles a forced max-duration split.
 */
/**
 * Chunking for the local engine. Whisper processes a whole clip at once and
 * charges roughly the same for 3 s or 12 s of audio, so chunks are a little
 * longer than Groq's; the 1.8 s silence wait keeps "John chapter 3 … verse 16"
 * (spoken with a short pause) inside one chunk, and the 2 s overlap helps a
 * reference that straddles a forced max-duration split.
 *
 * maxChunkMs is deliberately modest: shorter clips transcribe faster, so
 * detected references appear sooner. WebGPU (fp16) can absorb slightly longer
 * clips; WebAssembly (q8) needs shorter ones to keep up with speech.
 */
export const WHISPER_LOCAL_CHUNK_OPTIONS: Record<
  WhisperBackend,
  { preRollMs: number; silenceFlushMs: number; maxChunkMs: number; overlapMs: number }
> = {
  webgpu: { preRollMs: 400, silenceFlushMs: 1800, maxChunkMs: 10_000, overlapMs: 2000 },
  wasm: { preRollMs: 400, silenceFlushMs: 1800, maxChunkMs: 8_000, overlapMs: 2000 },
};

/** Quantisation used for each execution backend. */
export const WHISPER_DTYPE_BY_BACKEND: Record<
  WhisperBackend,
  { encoder_model: 'fp16' | 'q8'; decoder_model_merged: 'q4' | 'q8' }
> = {
  // Fast on WebGPU (fp16 + 4-bit weights); the WASM runtime cannot run fp16 ops.
  webgpu: { encoder_model: 'fp16', decoder_model_merged: 'q4' },
  // Smaller download and well supported by WebAssembly SIMD kernels.
  wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' },
};

export interface WhisperModelFile {
  /** Path inside the Hugging Face repository. */
  path: string;
  bytes: number;
}

export interface WhisperLocalModelDef {
  id: WhisperLocalModelId;
  repoId: string;
  /** Pinned Hugging Face commit so the download and its sizes stay reproducible. */
  revision: string;
  label: string;
  description: string;
  sharedFiles: readonly WhisperModelFile[];
  onnxFiles: Record<WhisperBackend, readonly WhisperModelFile[]>;
}

export const WHISPER_LOCAL_MODELS: readonly WhisperLocalModelDef[] = [
  {
    id: 'base.en',
    repoId: 'onnx-community/whisper-base.en',
    revision: '51eefc0af78b103839eda9e7e4f4186acc6517fe',
    label: 'Base English',
    description: 'Fast and accurate for most preaching — recommended',
    sharedFiles: [
      { path: 'config.json', bytes: 2197 },
      { path: 'tokenizer_config.json', bytes: 282662 },
      { path: 'generation_config.json', bytes: 1556 },
      { path: 'preprocessor_config.json', bytes: 339 },
      { path: 'tokenizer.json', bytes: 2405679 },
    ],
    onnxFiles: {
      webgpu: [
        { path: 'onnx/encoder_model_fp16.onnx', bytes: 41332612 },
        { path: 'onnx/decoder_model_merged_q4.onnx', bytes: 123600371 },
      ],
      wasm: [
        { path: 'onnx/encoder_model_quantized.onnx', bytes: 23201320 },
        { path: 'onnx/decoder_model_merged_quantized.onnx', bytes: 53692803 },
      ],
    },
  },
  {
    id: 'small.en',
    repoId: 'onnx-community/whisper-small.en',
    revision: '482fb8ba081b6e906f92efe103622316b2a0cc69',
    label: 'Small English',
    description: 'More accurate with hard book names and background noise — needs a fast GPU',
    sharedFiles: [
      { path: 'config.json', bytes: 2203 },
      { path: 'tokenizer_config.json', bytes: 282662 },
      { path: 'generation_config.json', bytes: 1956 },
      { path: 'preprocessor_config.json', bytes: 339 },
      { path: 'tokenizer.json', bytes: 2405679 },
    ],
    onnxFiles: {
      webgpu: [
        { path: 'onnx/encoder_model_fp16.onnx', bytes: 176607756 },
        { path: 'onnx/decoder_model_merged_q4.onnx', bytes: 233146255 },
      ],
      wasm: [
        { path: 'onnx/encoder_model_quantized.onnx', bytes: 92326170 },
        { path: 'onnx/decoder_model_merged_quantized.onnx', bytes: 156750076 },
      ],
    },
  },
];

export const WHISPER_LOCAL_MODEL_IDS: readonly WhisperLocalModelId[] = WHISPER_LOCAL_MODELS.map(m => m.id);

export function isWhisperLocalModelId(value: unknown): value is WhisperLocalModelId {
  return value === 'base.en' || value === 'small.en';
}

export function whisperModelDef(id: WhisperLocalModelId): WhisperLocalModelDef {
  return WHISPER_LOCAL_MODELS.find(m => m.id === id) ?? WHISPER_LOCAL_MODELS[0];
}

export function whisperModelLabel(id: string): string {
  return WHISPER_LOCAL_MODELS.find(m => m.id === id)?.label ?? id;
}

export function whisperModelFileUrl(repoId: string, revision: string, path: string): string {
  return `https://huggingface.co/${repoId}/resolve/${encodeURIComponent(revision)}/${path}`;
}

export interface WhisperResolvedFile extends WhisperModelFile {
  url: string;
}

/** Every file that must be cached for a model + backend, in download order. */
export function whisperModelFiles(modelId: WhisperLocalModelId, backend: WhisperBackend): WhisperResolvedFile[] {
  const def = whisperModelDef(modelId);
  return [...def.sharedFiles, ...def.onnxFiles[backend]].map(f => ({
    ...f,
    url: whisperModelFileUrl(def.repoId, def.revision, f.path),
  }));
}

export function whisperModelSizeBytes(modelId: WhisperLocalModelId, backend: WhisperBackend): number {
  return whisperModelFiles(modelId, backend).reduce((sum, f) => sum + f.bytes, 0);
}

/** Every URL any model file can live at (used when removing a downloaded model). */
export function whisperModelAllUrls(modelId: WhisperLocalModelId): string[] {
  const urls = new Set<string>();
  for (const backend of ['webgpu', 'wasm'] as const) {
    for (const f of whisperModelFiles(modelId, backend)) urls.add(f.url);
  }
  return [...urls];
}

/** Short human size, e.g. "168 MB" or "0.6 MB". */
export function formatWhisperSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / 1_000_000;
  if (mb >= 100) return `${Math.round(mb)} MB`;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  return `${mb.toFixed(1)} MB`;
}

export function loadWhisperModel(): WhisperLocalModelId {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_WHISPER_MODEL;
    const saved = localStorage.getItem(WHISPER_MODEL_STORAGE_KEY);
    return isWhisperLocalModelId(saved) ? saved : DEFAULT_WHISPER_MODEL;
  } catch {
    return DEFAULT_WHISPER_MODEL;
  }
}

export function saveWhisperModel(id: WhisperLocalModelId): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(WHISPER_MODEL_STORAGE_KEY, isWhisperLocalModelId(id) ? id : DEFAULT_WHISPER_MODEL);
  } catch {
    // Storage unavailable — the choice still applies for this session.
  }
}

function readReadyHints(): Partial<Record<WhisperLocalModelId, boolean>> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(WHISPER_READY_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return {};
    const hints: Partial<Record<WhisperLocalModelId, boolean>> = {};
    for (const id of WHISPER_LOCAL_MODEL_IDS) {
      if (parsed[id] === true) hints[id] = true;
    }
    return hints;
  } catch {
    return {};
  }
}

/**
 * Synchronous hint that a downloaded model is ready, so the first render can
 * prefer offline Whisper without waiting on Cache Storage. ListenView and
 * Settings re-verify it asynchronously and rewrite it if storage was cleared.
 */
export function setWhisperReadyHint(id: WhisperLocalModelId, ready: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const hints = readReadyHints();
    if (ready) hints[id] = true;
    else delete hints[id];
    if (Object.keys(hints).length === 0) localStorage.removeItem(WHISPER_READY_STORAGE_KEY);
    else localStorage.setItem(WHISPER_READY_STORAGE_KEY, JSON.stringify(hints));
  } catch {
    // Storage unavailable — auto-selection just falls back to the default.
  }
}

/** A model flagged as ready (prefers the currently selected model). */
export function loadWhisperReadyHint(): WhisperLocalModelId | null {
  const hints = readReadyHints();
  const selected = loadWhisperModel();
  if (hints[selected]) return selected;
  return WHISPER_LOCAL_MODEL_IDS.find(id => hints[id]) ?? null;
}
