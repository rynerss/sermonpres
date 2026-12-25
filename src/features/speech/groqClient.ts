import { encodeWavBlob, isAbortError } from './audioUtils';
import {
  buildGroqPrompt,
  GROQ_AUDIO_SAMPLE_RATE,
  GROQ_LANGUAGE,
  GROQ_MODELS_URL,
  GROQ_TRANSCRIPTIONS_URL,
  type GroqModel,
} from './groqConfig';

export interface GroqRequestErrorOptions {
  status?: number | null;
  code?: string;
  retryAfterSec?: number;
  detail?: string;
}

export class GroqRequestError extends Error {
  readonly status: number | null;
  readonly code: string;
  readonly retryAfterSec?: number;
  readonly detail: string;

  constructor(message: string, options: GroqRequestErrorOptions = {}) {
    super(message);
    this.name = 'GroqRequestError';
    this.status = options.status ?? null;
    this.code = options.code ?? '';
    this.retryAfterSec = options.retryAfterSec;
    this.detail = options.detail ?? '';
  }
}

export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.max(0, Number(trimmed));
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

async function readErrorBody(res: Response): Promise<{ detail: string; code: string }> {
  let raw = '';
  try {
    raw = await res.text();
  } catch {
    return { detail: '', code: '' };
  }
  if (!raw) return { detail: '', code: '' };
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: unknown; code?: unknown; type?: unknown } };
    const message = typeof parsed.error?.message === 'string' ? parsed.error.message : '';
    const code =
      typeof parsed.error?.code === 'string'
        ? parsed.error.code
        : typeof parsed.error?.type === 'string'
          ? parsed.error.type
          : '';
    return { detail: message || raw.slice(0, 200), code };
  } catch {
    return { detail: raw.slice(0, 200), code: '' };
  }
}

async function groqFetch(url: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new GroqRequestError('Could not reach Groq.', {
      status: null,
      code: 'network',
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface TranscribeGroqParams {
  apiKey: string;
  model: GroqModel;
  samples: Float32Array;
  sampleRate?: number;
  previousText?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

/** Sends one mono audio chunk to Groq's OpenAI-compatible transcription endpoint. */
export async function transcribeWithGroq(params: TranscribeGroqParams): Promise<string> {
  const {
    apiKey,
    model,
    samples,
    sampleRate = GROQ_AUDIO_SAMPLE_RATE,
    previousText = '',
    signal,
    fetchImpl = fetch,
  } = params;

  const form = new FormData();
  form.append('file', encodeWavBlob(samples, sampleRate), 'sermonpres-chunk.wav');
  form.append('model', model);
  form.append('language', GROQ_LANGUAGE);
  form.append('prompt', buildGroqPrompt(previousText));
  form.append('response_format', 'json');
  form.append('temperature', '0');

  const res = await groqFetch(
    GROQ_TRANSCRIPTIONS_URL,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
      body: form,
      signal,
    },
    fetchImpl,
  );

  if (!res.ok) {
    const { detail, code } = await readErrorBody(res);
    throw new GroqRequestError(detail || `Groq request failed with HTTP ${res.status}.`, {
      status: res.status,
      code: code || `http_${res.status}`,
      retryAfterSec: parseRetryAfter(res.headers.get('retry-after')),
      detail,
    });
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new GroqRequestError('Groq returned an unexpected response.', { status: res.status, code: 'bad_response' });
  }
  const text = (data as { text?: unknown } | null)?.text;
  if (typeof text !== 'string') {
    throw new GroqRequestError('Groq returned an unexpected response.', { status: res.status, code: 'bad_response' });
  }
  return text.trim();
}

export interface GroqKeyCheckResult {
  models: string[];
  modelAvailable: boolean;
}

/** Validates an API key against Groq's models list without spending transcription quota. */
export async function verifyGroqKey(
  apiKey: string,
  model: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GroqKeyCheckResult> {
  const res = await groqFetch(
    GROQ_MODELS_URL,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    },
    fetchImpl,
  );

  if (!res.ok) {
    const { detail, code } = await readErrorBody(res);
    throw new GroqRequestError(detail || `Groq request failed with HTTP ${res.status}.`, {
      status: res.status,
      code: code || `http_${res.status}`,
      retryAfterSec: parseRetryAfter(res.headers.get('retry-after')),
      detail,
    });
  }

  let data: { data?: Array<{ id?: unknown }> } | null = null;
  try {
    data = (await res.json()) as { data?: Array<{ id?: unknown }> };
  } catch {
    throw new GroqRequestError('Groq returned an unexpected response.', { status: res.status, code: 'bad_response' });
  }
  const models = Array.isArray(data?.data)
    ? data.data.map(m => (typeof m?.id === 'string' ? m.id : '')).filter(Boolean)
    : [];
  return { models, modelAvailable: models.includes(model) };
}

export function isRetryableGroqError(error: unknown): boolean {
  if (!(error instanceof GroqRequestError)) return false;
  if (error.status === null) return error.code === 'network' || error.code === 'timeout';
  return error.status === 429 || error.status >= 500;
}

/** Turns a Groq client error into a clear message for the Listen page. */
export function explainGroqError(error: unknown): string {
  if (error instanceof GroqRequestError) {
    if (error.status === null) {
      if (error.code === 'timeout') {
        return 'Groq did not respond in time. Check your internet connection, or switch to Vosk (offline).';
      }
      return `Could not reach Groq${error.detail ? ` (${error.detail})` : ''}. Check your internet connection, or switch to Vosk (offline).`;
    }
    if (error.status === 401 || error.status === 403) {
      return 'Groq rejected the API key. Check or replace your Groq key in Settings, then try again.';
    }
    if (error.status === 429) {
      const wait = error.retryAfterSec !== undefined ? ` Wait about ${Math.ceil(error.retryAfterSec)}s and try again.` : '';
      return `Groq rate limit reached.${wait} Free accounts allow only a limited number of requests per minute and per day — or switch to Vosk (offline).`;
    }
    if (error.status === 413) {
      return 'The audio clip was too large for Groq. Try again or switch to Vosk (offline).';
    }
    if (error.status === 400) {
      return `Groq could not transcribe that audio${error.detail ? `: ${error.detail}` : ' (HTTP 400)'}.`;
    }
    if (error.status >= 500) {
      return `Groq is having trouble right now (HTTP ${error.status}). Try again in a moment, or switch to Vosk (offline).`;
    }
    return error.detail || `Groq request failed (HTTP ${error.status}).`;
  }
  return error instanceof Error && error.message ? error.message : 'Groq transcription failed.';
}
