import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_WHISPER_MODEL,
  formatWhisperSize,
  loadWhisperModel,
  loadWhisperReadyHint,
  saveWhisperModel,
  setWhisperReadyHint,
  WHISPER_CACHE_NAME,
  WHISPER_LOCAL_MODELS,
  WHISPER_MODEL_STORAGE_KEY,
  WHISPER_READY_STORAGE_KEY,
  whisperModelAllUrls,
  whisperModelDef,
  whisperModelFiles,
  whisperModelSizeBytes,
} from './whisperLocalConfig';

function installMemoryStorage() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
  vi.stubGlobal('localStorage', storage);
  return storage;
}

describe('offline Whisper model definitions', () => {
  it('defaults to base.en with pinned Hugging Face revisions', () => {
    expect(DEFAULT_WHISPER_MODEL).toBe('base.en');
    expect(WHISPER_LOCAL_MODELS.map(m => m.id)).toEqual(['base.en', 'small.en']);
    for (const model of WHISPER_LOCAL_MODELS) {
      expect(model.repoId).toMatch(/^onnx-community\/whisper-/);
      expect(model.revision).toMatch(/^[0-9a-f]{40}$/);
      expect(model.revision).not.toBe('main');
    }
    expect(whisperModelDef('base.en').repoId).toBe('onnx-community/whisper-base.en');
    expect(whisperModelDef('small.en').repoId).toBe('onnx-community/whisper-small.en');
  });

  it('lists every file the runtime reads, with pinned-revision URLs', () => {
    for (const model of WHISPER_LOCAL_MODELS) {
      for (const backend of ['webgpu', 'wasm'] as const) {
        const files = whisperModelFiles(model.id, backend);
        expect(files.map(f => f.path)).toEqual([
          'config.json',
          'tokenizer_config.json',
          'generation_config.json',
          'preprocessor_config.json',
          'tokenizer.json',
          backend === 'webgpu' ? 'onnx/encoder_model_fp16.onnx' : 'onnx/encoder_model_quantized.onnx',
          backend === 'webgpu' ? 'onnx/decoder_model_merged_q4.onnx' : 'onnx/decoder_model_merged_quantized.onnx',
        ]);
        for (const file of files) {
          expect(file.url).toBe(`https://huggingface.co/${model.repoId}/resolve/${model.revision}/${file.path}`);
          expect(file.bytes).toBeGreaterThan(0);
          expect(file.path.endsWith('.bin') || file.path.endsWith('.pt')).toBe(false);
        }
      }
      // Removing a model must clean shared files once and both backend variants.
      const all = whisperModelAllUrls(model.id);
      expect(new Set(all).size).toBe(all.length);
      expect(all.length).toBe(5 + 2 + 2);
    }
  });

  it('sizes match the sum of the files and base.en is much smaller than small.en', () => {
    expect(whisperModelSizeBytes('base.en', 'webgpu')).toBe(
      whisperModelFiles('base.en', 'webgpu').reduce((sum, f) => sum + f.bytes, 0),
    );
    expect(whisperModelSizeBytes('base.en', 'wasm')).toBeLessThan(whisperModelSizeBytes('base.en', 'webgpu'));
    expect(whisperModelSizeBytes('small.en', 'webgpu')).toBeGreaterThan(whisperModelSizeBytes('base.en', 'webgpu'));
    expect(WHISPER_CACHE_NAME).toBe('transformers-cache');
  });

  it('formats byte sizes for the UI', () => {
    expect(formatWhisperSize(0)).toBe('0 MB');
    expect(formatWhisperSize(6_500_000)).toBe('6.5 MB');
    expect(formatWhisperSize(80_000_000)).toBe('80 MB');
    expect(formatWhisperSize(168_000_000)).toBe('168 MB');
  });
});

describe('offline Whisper localStorage choices', () => {
  beforeEach(() => {
    installMemoryStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('defaults to base.en and round-trips a valid model choice', () => {
    expect(loadWhisperModel()).toBe('base.en');
    saveWhisperModel('small.en');
    expect(loadWhisperModel()).toBe('small.en');
  });

  it('ignores unknown stored values', () => {
    localStorage.setItem(WHISPER_MODEL_STORAGE_KEY, 'large-v3');
    expect(loadWhisperModel()).toBe('base.en');
  });

  it('stores ready hints per model and prefers the selected one', () => {
    expect(loadWhisperReadyHint()).toBeNull();
    setWhisperReadyHint('base.en', true);
    expect(loadWhisperReadyHint()).toBe('base.en');
    setWhisperReadyHint('small.en', true);
    saveWhisperModel('small.en');
    expect(loadWhisperReadyHint()).toBe('small.en');
    setWhisperReadyHint('small.en', false);
    expect(loadWhisperReadyHint()).toBe('base.en');
    setWhisperReadyHint('base.en', false);
    expect(loadWhisperReadyHint()).toBeNull();
    expect(localStorage.getItem(WHISPER_READY_STORAGE_KEY)).toBeNull();
  });

  it('tolerates corrupt ready-hint JSON', () => {
    localStorage.setItem(WHISPER_READY_STORAGE_KEY, '{broken');
    expect(loadWhisperReadyHint()).toBeNull();
    localStorage.setItem(WHISPER_READY_STORAGE_KEY, JSON.stringify({ 'base.en': 'yes', other: true }));
    expect(loadWhisperReadyHint()).toBeNull();
  });
});
