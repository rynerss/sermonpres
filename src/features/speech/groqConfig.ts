export const GROQ_STORAGE_KEY = 'sermonpres.groq.v1';
export const GROQ_API_BASE = 'https://api.groq.com/openai/v1';
export const GROQ_TRANSCRIPTIONS_URL = `${GROQ_API_BASE}/audio/transcriptions`;
export const GROQ_MODELS_URL = `${GROQ_API_BASE}/models`;
export const GROQ_LANGUAGE = 'en';

/** Audio is captured and resampled to this rate (Groq downsamples to 16 kHz mono anyway). */
export const GROQ_AUDIO_SAMPLE_RATE = 16_000;

/** Groq limits the transcription prompt to 224 tokens; keep a safe character cap. */
export const GROQ_PROMPT_MAX_CHARS = 1000;
const GROQ_TAIL_BUDGET_CHARS = 200;

export const GROQ_MODELS = [
  {
    id: 'whisper-large-v3',
    label: 'Whisper Large v3',
    description: 'Best accuracy · $0.111 / audio hour',
  },
  {
    id: 'whisper-large-v3-turbo',
    label: 'Whisper Large v3 Turbo',
    description: 'Faster, cheaper · $0.04 / audio hour',
  },
] as const;

export type GroqModel = (typeof GROQ_MODELS)[number]['id'];

export const DEFAULT_GROQ_MODEL: GroqModel = 'whisper-large-v3';

export interface GroqConfig {
  apiKey: string;
  model: GroqModel;
}

export const DEFAULT_GROQ_CONFIG: GroqConfig = {
  apiKey: '',
  model: DEFAULT_GROQ_MODEL,
};

export function isGroqModel(value: unknown): value is GroqModel {
  return GROQ_MODELS.some(m => m.id === value);
}

export function groqModelLabel(model: string): string {
  return GROQ_MODELS.find(m => m.id === model)?.label ?? model;
}

/** Parses a stored config JSON string, tolerating missing/corrupt data. */
export function parseGroqConfig(raw: string | null): GroqConfig {
  if (!raw) return { ...DEFAULT_GROQ_CONFIG };
  try {
    const parsed = JSON.parse(raw) as { apiKey?: unknown; model?: unknown } | null;
    const apiKey = typeof parsed?.apiKey === 'string' ? parsed.apiKey.trim() : '';
    const model = isGroqModel(parsed?.model) ? parsed.model : DEFAULT_GROQ_MODEL;
    return { apiKey, model };
  } catch {
    return { ...DEFAULT_GROQ_CONFIG };
  }
}

export function loadGroqConfig(): GroqConfig {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_GROQ_CONFIG };
    return parseGroqConfig(localStorage.getItem(GROQ_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_GROQ_CONFIG };
  }
}

export function saveGroqConfig(config: GroqConfig): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const clean: GroqConfig = {
      apiKey: config.apiKey.trim(),
      model: isGroqModel(config.model) ? config.model : DEFAULT_GROQ_MODEL,
    };
    localStorage.setItem(GROQ_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Storage unavailable — the config still works for this session.
  }
}

export function hasGroqKey(): boolean {
  return loadGroqConfig().apiKey.length > 0;
}

const GROQ_BASE_PROMPT =
  'Bible sermon transcription. References: John chapter 3 verse 16; Psalm 23; Romans 8:28. Books: Genesis, Exodus, Leviticus, Numbers, Deuteronomy, Joshua, Judges, Ruth, 1 Samuel, 2 Samuel, 1 Kings, 2 Kings, 1 Chronicles, 2 Chronicles, Ezra, Nehemiah, Esther, Job, Psalms, Proverbs, Ecclesiastes, Song of Solomon, Isaiah, Jeremiah, Lamentations, Ezekiel, Daniel, Hosea, Joel, Amos, Obadiah, Jonah, Micah, Nahum, Habakkuk, Zephaniah, Haggai, Zechariah, Malachi, Matthew, Mark, Luke, John, Acts, Romans, 1 Corinthians, 2 Corinthians, Galatians, Ephesians, Philippians, Colossians, 1 Thessalonians, 2 Thessalonians, 1 Timothy, 2 Timothy, Titus, Philemon, Hebrews, James, 1 Peter, 2 Peter, 1 John, 2 John, 3 John, Jude, Revelation.';

/** Cuts text to a length limit without splitting the last word when possible. */
function clipTextEnd(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  const slice = text.slice(0, maxLen);
  const cut = slice.lastIndexOf(' ');
  return (cut > 0 ? slice.slice(0, cut) : slice).trimEnd();
}

/**
 * Builds the Groq/Whisper `prompt` hint: Bible book vocabulary plus the tail of
 * the previous transcript for continuity. Capped to stay within Groq's prompt
 * token limit, with a reserved budget so previous speech is always included.
 */
export function buildGroqPrompt(previousText = '', maxChars = GROQ_PROMPT_MAX_CHARS): string {
  const tail = previousText.replace(/\s+/g, ' ').trim();
  if (!tail) return clipTextEnd(GROQ_BASE_PROMPT, maxChars);

  const tailBudget = Math.min(GROQ_TAIL_BUDGET_CHARS, Math.max(20, Math.floor(maxChars * 0.35)));
  const clippedTail = tail.length > tailBudget ? tail.slice(tail.length - tailBudget).trimStart() : tail;
  const base = clipTextEnd(GROQ_BASE_PROMPT, maxChars - clippedTail.length - 1);
  if (!base) return clippedTail.slice(0, maxChars);
  return `${base} ${clippedTail}`.slice(0, maxChars);
}
