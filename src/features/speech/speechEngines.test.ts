import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultSpeechEngine,
  GROQ_ENGINE,
  isSpeechEngine,
  loadSpeechEngine,
  saveSpeechEngine,
  SPEECH_ENGINE_KEY,
  speechEngineLabel,
  VOSK_ENGINE,
  WHISPER_ENGINE,
} from './speechEngines';
import { GROQ_STORAGE_KEY } from './groqConfig';
import { WHISPER_MODEL_STORAGE_KEY, WHISPER_READY_STORAGE_KEY } from './whisperLocalConfig';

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

describe('speech engine selection', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = installMemoryStorage();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('validates engine ids and labels', () => {
    expect(isSpeechEngine('vosk')).toBe(true);
    expect(isSpeechEngine('whisper')).toBe(true);
    expect(isSpeechEngine('groq')).toBe(true);
    expect(isSpeechEngine('other')).toBe(false);
    expect(isSpeechEngine(null)).toBe(false);
    expect(speechEngineLabel(WHISPER_ENGINE)).toContain('Whisper local');
    expect(speechEngineLabel(VOSK_ENGINE)).toContain('Vosk');
    expect(speechEngineLabel(GROQ_ENGINE)).toContain('Groq');
  });

  it('defaults to Vosk with no Whisper model and no Groq key', () => {
    expect(defaultSpeechEngine()).toBe(VOSK_ENGINE);
    expect(loadSpeechEngine()).toBe(VOSK_ENGINE);
  });

  it('prefers Groq over Vosk when a Groq key is saved', () => {
    store.set(GROQ_STORAGE_KEY, JSON.stringify({ apiKey: 'gsk_test', model: 'whisper-large-v3' }));
    expect(defaultSpeechEngine()).toBe(GROQ_ENGINE);
    expect(loadSpeechEngine()).toBe(GROQ_ENGINE);
  });

  it('auto-prefers offline Whisper once its model is ready, even over a Groq key', () => {
    store.set(GROQ_STORAGE_KEY, JSON.stringify({ apiKey: 'gsk_test', model: 'whisper-large-v3' }));
    store.set(WHISPER_READY_STORAGE_KEY, JSON.stringify({ 'base.en': true }));
    expect(defaultSpeechEngine()).toBe(WHISPER_ENGINE);
    expect(loadSpeechEngine()).toBe(WHISPER_ENGINE);
  });

  it('auto-prefers whichever ready model is selected even if only small.en is ready', () => {
    store.set(WHISPER_MODEL_STORAGE_KEY, 'small.en');
    store.set(WHISPER_READY_STORAGE_KEY, JSON.stringify({ 'base.en': true }));
    expect(defaultSpeechEngine()).toBe(WHISPER_ENGINE);
  });

  it('never lets auto-selection override an explicit saved choice', () => {
    store.set(GROQ_STORAGE_KEY, JSON.stringify({ apiKey: 'gsk_test', model: 'whisper-large-v3' }));
    store.set(WHISPER_READY_STORAGE_KEY, JSON.stringify({ 'base.en': true }));
    expect(loadSpeechEngine()).toBe(WHISPER_ENGINE);
    saveSpeechEngine(VOSK_ENGINE);
    expect(store.get(SPEECH_ENGINE_KEY)).toBe('vosk');
    expect(loadSpeechEngine()).toBe(VOSK_ENGINE);
    saveSpeechEngine(GROQ_ENGINE);
    expect(loadSpeechEngine()).toBe(GROQ_ENGINE);
  });

  it('keeps an explicit Whisper choice even after the model hint disappears (missing-model message is shown)', () => {
    saveSpeechEngine(WHISPER_ENGINE);
    store.delete(WHISPER_READY_STORAGE_KEY);
    expect(loadSpeechEngine()).toBe(WHISPER_ENGINE);
  });

  it('ignores invalid stored values and falls back to the default', () => {
    store.set(SPEECH_ENGINE_KEY, 'unknown-engine');
    expect(loadSpeechEngine()).toBe(VOSK_ENGINE);
  });
});
