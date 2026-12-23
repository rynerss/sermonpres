export type SpeechEngine = 'vosk';

export const SPEECH_ENGINE_KEY = 'sermonpres.speechEngine.v1';
export const VOSK_ENGINE = 'vosk' satisfies SpeechEngine;

/** Stored engine choice, or a sensible default for this browser. */
export function loadSpeechEngine(): SpeechEngine {
  try {
    const saved = localStorage.getItem(SPEECH_ENGINE_KEY);
    if (saved === 'vosk') return saved;
  } catch {
    // Storage unavailable — fall through to the default.
  }
  return 'vosk';
}

export function saveSpeechEngine(engine: SpeechEngine): void {
  try {
    localStorage.setItem(SPEECH_ENGINE_KEY, engine);
  } catch {
    // Storage unavailable — the choice still applies for this session.
  }
}
