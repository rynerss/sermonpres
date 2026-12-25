import { loadGroqConfig } from './groqConfig';
import { loadWhisperReadyHint } from './whisperLocalConfig';

export type SpeechEngine = 'vosk' | 'whisper' | 'groq';

export const SPEECH_ENGINE_KEY = 'sermonpres.speechEngine.v1';
export const VOSK_ENGINE = 'vosk' satisfies SpeechEngine;
export const WHISPER_ENGINE = 'whisper' satisfies SpeechEngine;
export const GROQ_ENGINE = 'groq' satisfies SpeechEngine;

export function isSpeechEngine(value: unknown): value is SpeechEngine {
  return value === 'vosk' || value === 'whisper' || value === 'groq';
}

export function speechEngineLabel(engine: SpeechEngine): string {
  if (engine === WHISPER_ENGINE) return 'Whisper local (offline)';
  if (engine === GROQ_ENGINE) return 'Groq Whisper (cloud)';
  return 'Vosk (offline)';
}

/**
 * Engine used when the user has not made an explicit choice: offline Whisper
 * once its model is downloaded, else Groq when a key is saved, else Vosk.
 */
export function defaultSpeechEngine(): SpeechEngine {
  if (loadWhisperReadyHint()) return WHISPER_ENGINE;
  if (loadGroqConfig().apiKey) return GROQ_ENGINE;
  return VOSK_ENGINE;
}

/**
 * Stored engine choice, or a sensible default for this browser. An explicit
 * choice always wins, even if its model or key was removed later (the Listen
 * page then explains what is missing instead of switching silently).
 */
export function loadSpeechEngine(): SpeechEngine {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(SPEECH_ENGINE_KEY);
      if (isSpeechEngine(saved)) return saved;
    }
  } catch {
    // Storage unavailable — fall through to the default.
  }
  return defaultSpeechEngine();
}

export function saveSpeechEngine(engine: SpeechEngine): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SPEECH_ENGINE_KEY, engine);
  } catch {
    // Storage unavailable — the choice still applies for this session.
  }
}
