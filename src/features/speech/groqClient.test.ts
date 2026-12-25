import { describe, it, expect } from 'vitest';
import {
  explainGroqError,
  GroqRequestError,
  isRetryableGroqError,
  parseRetryAfter,
  transcribeWithGroq,
  verifyGroqKey,
} from './groqClient';
import { GROQ_MODELS_URL, GROQ_TRANSCRIPTIONS_URL } from './groqConfig';

type FetchCall = { url: string; init: RequestInit };

function fakeResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('transcribeWithGroq', () => {
  it('uploads a 16 kHz WAV with the model, language, prompt and temperature', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return fakeResponse({ text: '  John chapter 3 verse 16  ' });
    }) as typeof fetch;

    const samples = new Float32Array(1600).fill(0.1);
    const text = await transcribeWithGroq({
      apiKey: 'gsk_test',
      model: 'whisper-large-v3',
      samples,
      previousText: 'turn to',
      fetchImpl,
    });

    expect(text).toBe('John chapter 3 verse 16');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(GROQ_TRANSCRIPTIONS_URL);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toMatchObject({
      Authorization: 'Bearer gsk_test',
      Accept: 'application/json',
    });

    const form = calls[0].init.body as FormData;
    expect(form.get('model')).toBe('whisper-large-v3');
    expect(form.get('language')).toBe('en');
    expect(form.get('response_format')).toBe('json');
    expect(form.get('temperature')).toBe('0');
    expect(String(form.get('prompt'))).toContain('turn to');

    const file = form.get('file') as File;
    expect(file.name).toBe('sermonpres-chunk.wav');
    expect(file.type).toBe('audio/wav');
    expect(file.size).toBe(44 + samples.length * 2);
    expect(calls[0].init.body).not.toBeInstanceOf(URLSearchParams);
  });

  it('throws a GroqRequestError with status, code and retry-after for API errors', async () => {
    const fetchImpl = (async () =>
      fakeResponse(
        { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } },
        429,
        { 'retry-after': '7' },
      )) as typeof fetch;

    await expect(
      transcribeWithGroq({
        apiKey: 'gsk_test',
        model: 'whisper-large-v3',
        samples: new Float32Array(1600).fill(0.1),
        fetchImpl,
      }),
    ).rejects.toMatchObject({
      name: 'GroqRequestError',
      status: 429,
      code: 'rate_limit_exceeded',
      retryAfterSec: 7,
      detail: 'Rate limit reached',
    });
  });

  it('wraps network failures as a retryable GroqRequestError', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;

    await expect(
      transcribeWithGroq({
        apiKey: 'gsk_test',
        model: 'whisper-large-v3',
        samples: new Float32Array(1600).fill(0.1),
        fetchImpl,
      }),
    ).rejects.toMatchObject({ status: null, code: 'network', detail: 'Failed to fetch' });
  });

  it('rejects an unexpected success payload', async () => {
    const fetchImpl = (async () => fakeResponse({ nope: true })) as typeof fetch;
    await expect(
      transcribeWithGroq({
        apiKey: 'gsk_test',
        model: 'whisper-large-v3',
        samples: new Float32Array(1600).fill(0.1),
        fetchImpl,
      }),
    ).rejects.toMatchObject({ status: 200, code: 'bad_response' });
  });
});

describe('verifyGroqKey', () => {
  it('lists whisper models and reports whether the selected model is available', async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return fakeResponse({ data: [{ id: 'whisper-large-v3' }, { id: 'whisper-large-v3-turbo' }] });
    }) as typeof fetch;

    const result = await verifyGroqKey('gsk_test', 'whisper-large-v3', fetchImpl);
    expect(result).toEqual({
      models: ['whisper-large-v3', 'whisper-large-v3-turbo'],
      modelAvailable: true,
    });
    expect(calls[0].url).toBe(GROQ_MODELS_URL);
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.headers).toMatchObject({ Authorization: 'Bearer gsk_test' });
    expect((await verifyGroqKey('gsk_test', 'whisper-large-v3-turbo', fetchImpl)).modelAvailable).toBe(true);
    expect((await verifyGroqKey('gsk_test', 'whisper-1', fetchImpl)).modelAvailable).toBe(false);
  });

  it('throws a 401 GroqRequestError for an invalid key', async () => {
    const fetchImpl = (async () =>
      fakeResponse({ error: { message: 'Invalid API Key', code: 'invalid_api_key' } }, 401)) as typeof fetch;
    await expect(verifyGroqKey('bad', 'whisper-large-v3', fetchImpl)).rejects.toMatchObject({
      status: 401,
      code: 'invalid_api_key',
    });
  });
});

describe('parseRetryAfter', () => {
  it('parses numeric seconds and HTTP dates', () => {
    expect(parseRetryAfter('5')).toBe(5);
    expect(parseRetryAfter('0')).toBe(0);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('nonsense')).toBeUndefined();
    const future = new Date(Date.now() + 10_000).toUTCString();
    const parsed = parseRetryAfter(future);
    expect(parsed).toBeGreaterThanOrEqual(8);
    expect(parsed).toBeLessThanOrEqual(12);
  });
});

describe('isRetryableGroqError', () => {
  it('retries network, timeout, 429 and 5xx errors only', () => {
    expect(isRetryableGroqError(new GroqRequestError('x', { status: null, code: 'network' }))).toBe(true);
    expect(isRetryableGroqError(new GroqRequestError('x', { status: null, code: 'timeout' }))).toBe(true);
    expect(isRetryableGroqError(new GroqRequestError('x', { status: 429 }))).toBe(true);
    expect(isRetryableGroqError(new GroqRequestError('x', { status: 503 }))).toBe(true);
    expect(isRetryableGroqError(new GroqRequestError('x', { status: 401 }))).toBe(false);
    expect(isRetryableGroqError(new GroqRequestError('x', { status: 400 }))).toBe(false);
    expect(isRetryableGroqError(new Error('other'))).toBe(false);
  });
});

describe('explainGroqError', () => {
  it('gives a clear message for an invalid key', () => {
    const msg = explainGroqError(new GroqRequestError('Invalid API Key', { status: 401 }));
    expect(msg).toContain('rejected the API key');
    expect(msg).toContain('Settings');
  });

  it('mentions the retry wait for rate limits', () => {
    const msg = explainGroqError(new GroqRequestError('slow down', { status: 429, retryAfterSec: 12 }));
    expect(msg).toContain('rate limit');
    expect(msg).toContain('12s');
    expect(msg).toContain('Vosk');
  });

  it('explains network, timeout, payload and server errors', () => {
    expect(explainGroqError(new GroqRequestError('x', { status: null, code: 'network', detail: 'Failed to fetch' }))).toContain(
      'Could not reach Groq (Failed to fetch)',
    );
    expect(explainGroqError(new GroqRequestError('x', { status: null, code: 'timeout' }))).toContain('did not respond in time');
    expect(explainGroqError(new GroqRequestError('x', { status: 413 }))).toContain('too large');
    expect(explainGroqError(new GroqRequestError('x', { status: 400, detail: 'bad audio' }))).toContain('bad audio');
    expect(explainGroqError(new GroqRequestError('x', { status: 502 }))).toContain('HTTP 502');
    expect(explainGroqError(new Error('plain error'))).toBe('plain error');
    expect(explainGroqError('weird')).toBe('Groq transcription failed.');
  });
});
