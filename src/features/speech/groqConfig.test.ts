import { describe, it, expect } from 'vitest';
import {
  buildGroqPrompt,
  DEFAULT_GROQ_CONFIG,
  DEFAULT_GROQ_MODEL,
  GROQ_PROMPT_MAX_CHARS,
  groqModelLabel,
  parseGroqConfig,
} from './groqConfig';
import { dedupeOverlap } from './transcriptText';

describe('parseGroqConfig', () => {
  it('returns defaults for missing, empty or corrupt storage', () => {
    expect(parseGroqConfig(null)).toEqual(DEFAULT_GROQ_CONFIG);
    expect(parseGroqConfig('')).toEqual(DEFAULT_GROQ_CONFIG);
    expect(parseGroqConfig('{not json')).toEqual(DEFAULT_GROQ_CONFIG);
    expect(parseGroqConfig('null')).toEqual(DEFAULT_GROQ_CONFIG);
  });

  it('parses a saved key and model, trimming the key', () => {
    expect(parseGroqConfig(JSON.stringify({ apiKey: '  gsk_test  ', model: 'whisper-large-v3-turbo' }))).toEqual({
      apiKey: 'gsk_test',
      model: 'whisper-large-v3-turbo',
    });
  });

  it('falls back to the default model for unknown model ids', () => {
    expect(parseGroqConfig(JSON.stringify({ apiKey: 'gsk_test', model: 'whisper-1' }))).toEqual({
      apiKey: 'gsk_test',
      model: DEFAULT_GROQ_MODEL,
    });
    expect(parseGroqConfig(JSON.stringify({ apiKey: 42 })).apiKey).toBe('');
  });
});

describe('groqModelLabel', () => {
  it('returns human labels and falls back to the raw id', () => {
    expect(groqModelLabel('whisper-large-v3')).toBe('Whisper Large v3');
    expect(groqModelLabel('whisper-large-v3-turbo')).toBe('Whisper Large v3 Turbo');
    expect(groqModelLabel('custom')).toBe('custom');
  });
});

describe('buildGroqPrompt', () => {
  it('includes Bible book vocabulary and example references', () => {
    const prompt = buildGroqPrompt();
    expect(prompt).toContain('Bible sermon transcription');
    expect(prompt).toContain('John chapter 3 verse 16');
    expect(prompt).toContain('Genesis');
    expect(prompt).toContain('Revelation');
    expect(prompt.length).toBeLessThanOrEqual(GROQ_PROMPT_MAX_CHARS);
  });

  it('adds the tail of the previous transcript within the character cap', () => {
    const prompt = buildGroqPrompt('turn with me to Romans chapter eight', 400);
    expect(prompt.length).toBeLessThanOrEqual(400);
    expect(prompt).toContain('Romans chapter eight');
  });

  it('keeps only the most recent text when the previous transcript is long', () => {
    const previous = `START_MARKER ${'filler '.repeat(80)}and finally John three sixteen`;
    const prompt = buildGroqPrompt(previous, GROQ_PROMPT_MAX_CHARS);
    expect(prompt.length).toBeLessThanOrEqual(GROQ_PROMPT_MAX_CHARS);
    expect(prompt.endsWith('and finally John three sixteen')).toBe(true);
    expect(prompt).not.toContain('START_MARKER');
  });

  it('collapses whitespace and handles empty previous text', () => {
    const prompt = buildGroqPrompt('   John   3:16  ', GROQ_PROMPT_MAX_CHARS);
    expect(prompt).toContain('John 3:16');
    expect(prompt).not.toContain('John   3:16');
    const clipped = buildGroqPrompt('', 120);
    expect(clipped.length).toBeLessThanOrEqual(120);
    expect(clipped.length).toBeGreaterThan(80);
    expect(clipped.endsWith(' ')).toBe(false);
  });
});

describe('dedupeOverlap integration with prompt context', () => {
  it('keeps transcript context free of repeated boundary words', () => {
    const previous = 'turn to John chapter';
    const next = 'John chapter 3 verse 16';
    expect(dedupeOverlap(previous, next)).toBe('3 verse 16');
  });
});
