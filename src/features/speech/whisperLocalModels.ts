import { abortError, isAbortError } from './audioUtils';
import {
  formatWhisperSize,
  setWhisperReadyHint,
  WHISPER_CACHE_NAME,
  WHISPER_LOCAL_MODELS,
  whisperModelAllUrls,
  whisperModelFiles,
  type WhisperBackend,
  type WhisperLocalModelId,
  type WhisperResolvedFile,
} from './whisperLocalConfig';

/**
 * Download, inspect and remove offline Whisper models.
 *
 * Files are fetched straight from Hugging Face (CORS enabled) and stored in
 * the `transformers-cache` Cache Storage bucket under the exact URLs
 * Transformers.js looks up. Transformers.js itself is then configured never to
 * touch the network, so listening is strictly on-device.
 */

export type WhisperLocalErrorCode =
  | 'cache-unavailable'
  | 'network'
  | 'http'
  | 'size'
  | 'storage'
  | 'model-missing'
  | 'backend-failed'
  | 'timeout';

export class WhisperLocalError extends Error {
  readonly code: WhisperLocalErrorCode;

  constructor(code: WhisperLocalErrorCode, message: string) {
    super(message);
    this.name = 'WhisperLocalError';
    this.code = code;
  }
}

/** The subset of the Cache API used here (easy to fake in tests). */
export interface WhisperCacheLike {
  match(request: string): Promise<Response | undefined>;
  put(request: string, response: Response): Promise<void>;
  delete(request: string): Promise<boolean>;
}

export interface WhisperModelDeps {
  fetchImpl?: typeof fetch;
  openCache?: () => Promise<WhisperCacheLike>;
  now?: () => number;
}

export function hasWhisperCacheStorage(): boolean {
  return typeof caches !== 'undefined';
}

export async function openWhisperCache(): Promise<WhisperCacheLike> {
  if (typeof caches === 'undefined') {
    throw new WhisperLocalError(
      'cache-unavailable',
      "Offline Whisper needs this browser's Cache Storage, which is not available here. Try a normal window (not private browsing) or use another speech engine.",
    );
  }
  try {
    return (await caches.open(WHISPER_CACHE_NAME)) as unknown as WhisperCacheLike;
  } catch {
    throw new WhisperLocalError(
      'cache-unavailable',
      "Offline Whisper can't open this browser's Cache Storage (it may be disabled in private browsing). Try a normal window or use another speech engine.",
    );
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface WhisperCacheStatus {
  modelId: WhisperLocalModelId;
  backend: WhisperBackend;
  ready: boolean;
  cachedBytes: number;
  totalBytes: number;
  missingFiles: string[];
}

/** Checks which files of a model (for one backend) are already cached. */
export async function getWhisperCacheStatus(
  modelId: WhisperLocalModelId,
  backend: WhisperBackend,
  deps: Pick<WhisperModelDeps, 'openCache'> = {},
): Promise<WhisperCacheStatus> {
  const cache = await (deps.openCache ?? openWhisperCache)();
  const files = whisperModelFiles(modelId, backend);
  const hits = await Promise.all(
    files.map(async file => {
      try {
        return !!(await cache.match(file.url));
      } catch {
        return false;
      }
    }),
  );
  let cachedBytes = 0;
  let totalBytes = 0;
  const missingFiles: string[] = [];
  files.forEach((file, i) => {
    totalBytes += file.bytes;
    if (hits[i]) cachedBytes += file.bytes;
    else missingFiles.push(file.path);
  });
  return {
    modelId,
    backend,
    ready: missingFiles.length === 0,
    cachedBytes,
    totalBytes,
    missingFiles,
  };
}

/**
 * Re-verifies cached models against Cache Storage and rewrites the
 * localStorage hint used for auto-selection. Returns the first ready model.
 */
export async function syncWhisperReadyHints(
  backend: WhisperBackend,
  deps: Pick<WhisperModelDeps, 'openCache'> = {},
): Promise<WhisperLocalModelId | null> {
  let firstReady: WhisperLocalModelId | null = null;
  try {
    for (const def of WHISPER_LOCAL_MODELS) {
      const status = await getWhisperCacheStatus(def.id, backend, deps);
      setWhisperReadyHint(def.id, status.ready);
      if (status.ready && !firstReady) firstReady = def.id;
    }
  } catch (err) {
    for (const def of WHISPER_LOCAL_MODELS) setWhisperReadyHint(def.id, false);
    throw err;
  }
  return firstReady;
}

export interface WhisperDownloadProgress {
  /** Bytes of the whole model that are cached or already received. */
  loadedBytes: number;
  totalBytes: number;
  /** 0–100, floored. */
  percent: number;
  /** File currently being downloaded (or last finished). */
  filePath: string;
}

export interface WhisperDownloadResult {
  downloadedFiles: number;
  skippedFiles: number;
  totalBytes: number;
}

export interface DownloadFilesOptions {
  cache: WhisperCacheLike;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (progress: WhisperDownloadProgress) => void;
  now?: () => number;
}

/**
 * Streams each uncached file into Cache Storage, reporting aggregate progress.
 * Files already present are skipped (so a stopped download resumes), a file is
 * only stored after its full expected size arrived, and an abort leaves no
 * partial entry behind.
 */
export async function downloadFilesToCache(
  files: readonly WhisperResolvedFile[],
  options: DownloadFilesOptions,
): Promise<WhisperDownloadResult> {
  const { cache, fetchImpl, signal, onProgress } = options;
  const now = options.now ?? (() => Date.now());
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
  let completedBytes = 0;
  let downloadedFiles = 0;
  let skippedFiles = 0;
  let lastPercent = -1;
  let lastEmitAt = 0;

  const emit = (filePath: string, fileLoaded: number, force = false) => {
    if (!onProgress) return;
    const loaded = Math.min(totalBytes, completedBytes + fileLoaded);
    const percent = totalBytes > 0 ? Math.min(100, Math.floor((loaded / totalBytes) * 100)) : 100;
    const t = now();
    if (!force && percent === lastPercent && t - lastEmitAt < 120) return;
    lastPercent = percent;
    lastEmitAt = t;
    onProgress({ loadedBytes: loaded, totalBytes, percent, filePath });
  };

  for (const file of files) {
    if (signal?.aborted) throw abortError();
    let cached = false;
    try {
      cached = !!(await cache.match(file.url));
    } catch {
      cached = false;
    }
    if (cached) {
      skippedFiles += 1;
      completedBytes += file.bytes;
      emit(file.path, 0, true);
      continue;
    }

    let res: Response;
    try {
      res = await fetchImpl(file.url, { signal });
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw abortError();
      throw new WhisperLocalError(
        'network',
        `Could not download ${file.path} from Hugging Face. Check your internet connection and try again — finished files are kept.`,
      );
    }
    if (!res.ok) {
      throw new WhisperLocalError(
        'http',
        `Could not download ${file.path} from Hugging Face (HTTP ${res.status}). The model host may be busy or blocked; try again in a moment.`,
      );
    }

    const chunks: BlobPart[] = [];
    let received = 0;
    emit(file.path, 0, true);
    try {
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          chunks.push(value as unknown as BlobPart);
          received += value.length;
          emit(file.path, received);
        }
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        chunks.push(buf as unknown as BlobPart);
        received = buf.length;
        emit(file.path, received, true);
      }
    } catch (err) {
      if (isAbortError(err) || signal?.aborted) throw abortError();
      throw new WhisperLocalError(
        'network',
        `The download of ${file.path} was interrupted. Check your internet connection and try again — finished files are kept.`,
      );
    }
    if (signal?.aborted) throw abortError();
    if (file.bytes > 0 && received !== file.bytes) {
      throw new WhisperLocalError(
        'size',
        `The download of ${file.path} was incomplete (received ${formatWhisperSize(received)} of ${formatWhisperSize(file.bytes)}). Please try again.`,
      );
    }

    const blob = new Blob(chunks, { type: 'application/octet-stream' });
    try {
      await cache.put(
        file.url,
        new Response(blob, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }),
      );
    } catch (err) {
      throw new WhisperLocalError(
        'storage',
        `The browser could not save the offline Whisper model (storage may be full or site data blocked). Free up disk space or allow site data for this page, then try again. (${errorMessage(err)})`,
      );
    }
    completedBytes += file.bytes;
    downloadedFiles += 1;
    emit(file.path, 0, true);
  }

  if (files.length > 0) emit(files[files.length - 1].path, 0, true);
  return { downloadedFiles, skippedFiles, totalBytes };
}

async function requestPersistentStorage(): Promise<void> {
  try {
    await navigator.storage?.persist?.();
  } catch {
    // Best effort: the browser may decline, which only means the cache can be evicted when disk is low.
  }
}

export interface DownloadWhisperOptions {
  signal?: AbortSignal;
  onProgress?: (progress: WhisperDownloadProgress) => void;
  deps?: WhisperModelDeps;
}

/** Downloads (or resumes) every file of a model for the chosen backend. */
export async function downloadWhisperModel(
  modelId: WhisperLocalModelId,
  backend: WhisperBackend,
  options: DownloadWhisperOptions = {},
): Promise<WhisperDownloadResult> {
  const deps = options.deps ?? {};
  const cache = await (deps.openCache ?? openWhisperCache)();
  const fetchImpl = deps.fetchImpl ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  if (!fetchImpl) throw new WhisperLocalError('network', 'Downloads are not available in this browser.');
  const result = await downloadFilesToCache(whisperModelFiles(modelId, backend), {
    cache,
    fetchImpl,
    signal: options.signal,
    onProgress: options.onProgress,
    now: deps.now,
  });
  // The ready hint is backend-specific (WebGPU vs WebAssembly files), so
  // callers refresh it with syncWhisperReadyHints() for the active backend.
  void requestPersistentStorage();
  return result;
}

export interface RemoveWhisperResult {
  removedFiles: number;
  freedBytes: number;
}

/** Removes every cached file of a model (both backends). */
export async function removeWhisperModel(
  modelId: WhisperLocalModelId,
  deps: Pick<WhisperModelDeps, 'openCache'> = {},
): Promise<RemoveWhisperResult> {
  const cache = await (deps.openCache ?? openWhisperCache)();
  const sizes = new Map<string, number>();
  for (const backend of ['webgpu', 'wasm'] as const) {
    for (const file of whisperModelFiles(modelId, backend)) {
      if (!sizes.has(file.url)) sizes.set(file.url, file.bytes);
    }
  }
  let removedFiles = 0;
  let freedBytes = 0;
  for (const url of whisperModelAllUrls(modelId)) {
    let removed = false;
    try {
      removed = await cache.delete(url);
    } catch {
      removed = false;
    }
    if (removed) {
      removedFiles += 1;
      freedBytes += sizes.get(url) ?? 0;
    }
  }
  setWhisperReadyHint(modelId, false);
  return { removedFiles, freedBytes };
}
