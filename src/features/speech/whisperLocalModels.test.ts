import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  downloadFilesToCache,
  downloadWhisperModel,
  getWhisperCacheStatus,
  removeWhisperModel,
  syncWhisperReadyHints,
  WhisperLocalError,
  type WhisperCacheLike,
} from './whisperLocalModels';
import { whisperModelFiles, whisperModelSizeBytes, type WhisperResolvedFile } from './whisperLocalConfig';

function installMemoryStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  });
  return store;
}

function fakeCache(initial: Record<string, Response> = {}) {
  const map = new Map<string, Response>(Object.entries(initial));
  const cache: WhisperCacheLike = {
    match: async request => {
      const hit = map.get(request);
      return hit ? hit.clone() : undefined;
    },
    put: async (request, response) => {
      map.set(request, response);
    },
    delete: async request => map.delete(request),
  };
  return { cache, map };
}

function fakeFetch(onRequest?: (url: string, signal?: AbortSignal) => void): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    onRequest?.(url, init?.signal ?? undefined);
    return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
  }) as typeof fetch;
}

function smallFiles(count = 3, size = 4): WhisperResolvedFile[] {
  return Array.from({ length: count }, (_, i) => ({
    path: `file-${i}.bin`,
    bytes: size,
    url: `https://huggingface.co/example/resolve/abc/file-${i}.bin`,
  }));
}

describe('offline Whisper cache status', () => {
  it('reports missing and cached files with byte totals', async () => {
    const { cache, map } = fakeCache();
    const deps = { openCache: async () => cache };
    const empty = await getWhisperCacheStatus('base.en', 'wasm', deps);
    expect(empty.ready).toBe(false);
    expect(empty.missingFiles).toEqual(whisperModelFiles('base.en', 'wasm').map(f => f.path));
    expect(empty.cachedBytes).toBe(0);

    const realFiles = whisperModelFiles('base.en', 'wasm');
    const first = realFiles[0];
    map.set(first.url, new Response('x'));
    const partial = await getWhisperCacheStatus('base.en', 'wasm', deps);
    expect(partial.ready).toBe(false);
    expect(partial.cachedBytes).toBe(first.bytes);
    expect(partial.missingFiles).not.toContain(first.path);

    for (const file of realFiles.slice(1)) map.set(file.url, new Response('x'));
    const full = await getWhisperCacheStatus('base.en', 'wasm', deps);
    expect(full.ready).toBe(true);
    expect(full.cachedBytes).toBe(whisperModelSizeBytes('base.en', 'wasm'));
    expect(full.missingFiles).toEqual([]);
  });
});

describe('downloadFilesToCache', () => {
  it('downloads only uncached files, reports progress and stores them under their URLs', async () => {
    const files = smallFiles(3, 4);
    const { cache, map } = fakeCache({ [files[0].url]: new Response('cached') });
    const requested: string[] = [];
    const progress: number[] = [];
    let now = 0;
    const result = await downloadFilesToCache(files, {
      cache,
      fetchImpl: fakeFetch(url => requested.push(url)),
      onProgress: p => {
        progress.push(p.percent);
        expect(p.totalBytes).toBe(12);
        expect(p.loadedBytes).toBeLessThanOrEqual(12);
        expect(p.percent).toBe(Math.floor((p.loadedBytes / p.totalBytes) * 100));
        now += 200;
        void now;
      },
    });
    expect(result).toEqual({ downloadedFiles: 2, skippedFiles: 1, totalBytes: 12 });
    expect(requested).toEqual([files[1].url, files[2].url]);
    expect([...map.keys()].sort()).toEqual(files.map(f => f.url).sort());
    expect(progress[progress.length - 1]).toBe(100);
    const stored = await map.get(files[1].url)!.arrayBuffer();
    expect(new Uint8Array(stored)).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it('resumes from finished files after an interrupted run', async () => {
    const files = smallFiles(2, 4);
    const { cache, map } = fakeCache();
    await downloadFilesToCache(files.slice(0, 1), { cache, fetchImpl: fakeFetch() });
    expect(map.size).toBe(1);
    const requested: string[] = [];
    const result = await downloadFilesToCache(files, {
      cache,
      fetchImpl: fakeFetch(url => requested.push(url)),
    });
    expect(result).toEqual({ downloadedFiles: 1, skippedFiles: 1, totalBytes: 8 });
    expect(requested).toEqual([files[1].url]);
  });

  it('throws an AbortError and leaves no partial entry when aborted mid-stream', async () => {
    const files = smallFiles(1, 8);
    const { cache, map } = fakeCache();
    const controller = new AbortController();
    const abortingFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          stream.enqueue(new Uint8Array(4));
          controller.abort();
          stream.error(new DOMException('Aborted', 'AbortError'));
          void init;
        },
      });
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    await expect(
      downloadFilesToCache(files, { cache, fetchImpl: abortingFetch, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(map.size).toBe(0);
  });

  it('rejects when the download is aborted before starting', async () => {
    const controller = new AbortController();
    controller.abort();
    const { cache } = fakeCache();
    const fetchImpl = vi.fn(fakeFetch());
    await expect(
      downloadFilesToCache(smallFiles(1), { cache, fetchImpl, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects a file whose received size does not match the expected size', async () => {
    const files = smallFiles(1, 10);
    const { cache, map } = fakeCache();
    await expect(downloadFilesToCache(files, { cache, fetchImpl: fakeFetch() })).rejects.toMatchObject({
      name: 'WhisperLocalError',
      code: 'size',
    });
    expect(map.size).toBe(0);
  });

  it('explains network and HTTP failures and caches nothing', async () => {
    const files = smallFiles(1);
    const { cache, map } = fakeCache();
    const networkFail = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    await expect(downloadFilesToCache(files, { cache, fetchImpl: networkFail })).rejects.toMatchObject({
      code: 'network',
    });
    const httpFail = (async () => new Response('nope', { status: 503 })) as typeof fetch;
    const err = await downloadFilesToCache(files, { cache, fetchImpl: httpFail }).catch(e => e);
    expect(err).toBeInstanceOf(WhisperLocalError);
    expect(err.code).toBe('http');
    expect(err.message).toContain('HTTP 503');
    expect(map.size).toBe(0);
  });

  it('reports when the browser refuses to store the downloaded file', async () => {
    const files = smallFiles(1, 4);
    const cache: WhisperCacheLike = {
      match: async () => undefined,
      put: async () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
      delete: async () => false,
    };
    await expect(downloadFilesToCache(files, { cache, fetchImpl: fakeFetch() })).rejects.toMatchObject({
      code: 'storage',
    });
  });
});

describe('downloadWhisperModel, removeWhisperModel and ready hints', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = installMemoryStorage();
    vi.stubGlobal('navigator', { storage: { persist: async () => true } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('downloads every file of the selected model and marks both models via sync', async () => {
    const { cache, map } = fakeCache();
    const files = whisperModelFiles('base.en', 'wasm');
    // Minimal response without a Web stream: returns one buffer of the declared size.
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      const file = files.find(f => f.url === url)!;
      expect(file).toBeTruthy();
      return {
        ok: true,
        status: 200,
        body: null,
        arrayBuffer: async () => new Uint8Array(file.bytes),
      } as unknown as Response;
    }) as typeof fetch;
    const progress: number[] = [];
    const result = await downloadWhisperModel('base.en', 'wasm', {
      onProgress: p => progress.push(p.percent),
      deps: { openCache: async () => cache, fetchImpl },
    });
    expect(result.downloadedFiles).toBe(files.length);
    expect(result.skippedFiles).toBe(0);
    expect(map.size).toBe(files.length);
    expect(progress[progress.length - 1]).toBe(100);

    const ready = await syncWhisperReadyHints('wasm', { openCache: async () => cache });
    expect(ready).toBe('base.en');
    expect(JSON.parse(store.get('sermonpres.whisperReady.v1')!)).toEqual({ 'base.en': true });

    // WebGPU files are different files; they are not marked ready by a WASM download.
    const webgpuStatus = await getWhisperCacheStatus('base.en', 'webgpu', { openCache: async () => cache });
    expect(webgpuStatus.ready).toBe(false);

    const fallbackReady = await syncWhisperReadyHints('webgpu', { openCache: async () => cache });
    expect(fallbackReady).toBeNull();
    expect(store.get('sermonpres.whisperReady.v1')).toBeUndefined();
  });

  it('removes shared and both backend files for one model only', async () => {
    const { cache, map } = fakeCache();
    for (const file of [...whisperModelFiles('base.en', 'wasm'), ...whisperModelFiles('base.en', 'webgpu')]) {
      map.set(file.url, new Response('x'));
    }
    for (const file of whisperModelFiles('small.en', 'wasm')) map.set(file.url, new Response('x'));
    const before = map.size;
    store.set('sermonpres.whisperReady.v1', JSON.stringify({ 'base.en': true, 'small.en': true }));
    const sharedBytes = whisperModelFiles('base.en', 'wasm')
      .slice(0, 5)
      .reduce((sum, f) => sum + f.bytes, 0);
    const expectedFreed =
      whisperModelSizeBytes('base.en', 'wasm') + whisperModelSizeBytes('base.en', 'webgpu') - sharedBytes;
    const removed = await removeWhisperModel('base.en', { openCache: async () => cache });
    expect(removed.removedFiles).toBe(9);
    expect(removed.freedBytes).toBe(expectedFreed);
    expect(map.has(whisperModelFiles('base.en', 'wasm')[0].url)).toBe(false);
    const webgpuFiles = whisperModelFiles('base.en', 'webgpu');
    expect(map.has(webgpuFiles[webgpuFiles.length - 1].url)).toBe(false);
    expect(map.has(whisperModelFiles('small.en', 'wasm')[0].url)).toBe(true);
    expect(map.size).toBe(before - 9);
    expect(JSON.parse(store.get('sermonpres.whisperReady.v1')!)).toEqual({ 'small.en': true });
  });
});
