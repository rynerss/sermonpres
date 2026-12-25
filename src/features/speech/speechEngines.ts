import { loadGroqConfig } from './groqConfig';

export type SpeechEngine = 'vosk' | 'groq';

export const SPEECH_ENGINE_KEY = 'sermonpres.speechEngine.v1';
export const VOSK_ENGINE = 'vosk' satisfies SpeechEngine;
export const GROQ_ENGINE = 'groq' satisfies SpeechEngine;

export function isSpeechEngine(value: unknown): value is SpeechEngine {
  return value === 'vosk' || value === 'groq';
}

/** Stored engine choice, or a sensible default for this browser. */
export function loadSpeechEngine(): SpeechEngine {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(SPEECH_ENGINE_KEY);
      if (isSpeechEngine(saved)) return saved;
    }
  } catch {
    // Storage unavailable — fall through to the default.
  }
  // First visit: prefer Groq when a key has already been saved, else offline Vosk.
  return loadGroqConfig().apiKey ? GROQ_ENGINE : VOSK_ENGINE;
}

export function saveSpeechEngine(engine: SpeechEngine): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SPEECH_ENGINE_KEY, engine);
  } catch {
    // Storage unavailable — the choice still applies for this session.
  }
}
