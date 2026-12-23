import { getBook } from './books';
import { formatReference } from './reference';
import type { Passage, Reference, TranslationMeta } from './types';

const API_BASE = 'https://api.scripture.api.bible/v1';

export interface ApiBibleOption {
  id: string;
  name: string;
  abbreviation: string;
  language: string;
}

function apiError(status: number, body?: string): Error {
  if (status === 401 || status === 403) return new Error('API.Bible rejected the key or this Bible is not enabled on your plan.');
  if (status === 429) return new Error('API.Bible rate limit reached. Try again later or switch translation.');
  if (status === 404) return new Error('That passage or Bible was not found on API.Bible.');
  return new Error(`API.Bible request failed (${status})${body ? `: ${body.slice(0, 120)}` : ''}`);
}

/** Lists English Bibles available to the supplied API key. */
export async function listApiBibles(apiKey: string): Promise<ApiBibleOption[]> {
  const res = await fetch(`${API_BASE}/bibles?language=eng`, { headers: { 'api-key': apiKey.trim() } });
  if (!res.ok) throw apiError(res.status);
  const json = await res.json();
  const data = Array.isArray(json?.data) ? json.data : [];
  return data.map((b: any) => ({
    id: String(b.id),
    name: String(b.name ?? b.abbreviation ?? b.id),
    abbreviation: String(b.abbreviation ?? b.abbreviationLocal ?? b.id),
    language: String(b.language?.name ?? 'English'),
  }));
}

function refToPassageId(ref: Reference): string {
  const usfm = getBook(ref.bookId).usfm;
  const start = `${usfm}.${ref.chapterStart}${ref.verseStart !== undefined ? `.${ref.verseStart}` : ''}`;
  let endPart = '';
  if (ref.verseStart !== undefined) {
    if (ref.verseEnd !== undefined) endPart = `${usfm}.${ref.chapterStart}.${ref.verseEnd}`;
  } else if (ref.chapterEnd > ref.chapterStart) {
    endPart = `${usfm}.${ref.chapterEnd}`;
  }
  return endPart ? `${start}-${endPart}` : start;
}

// Ephemeral, in-memory cache only — never persisted, out of respect for
// licensed translation terms.
const sessionCache = new Map<string, string>();

/** Fetches a passage from API.Bible. Returns plain text. */
export async function fetchApiBiblePassage(meta: TranslationMeta, ref: Reference): Promise<Passage> {
  if (!meta.apiKey || !meta.bibleId) throw new Error('API.Bible is not configured for this translation.');
  const passageId = refToPassageId(ref);
  const cacheKey = `${meta.bibleId}:${passageId}`;
  let text = sessionCache.get(cacheKey);

  if (text === undefined) {
    const params = new URLSearchParams({
      'content-type': 'text',
      'include-verse-numbers': 'false',
      'include-chapter-numbers': 'false',
      'include-first-verse-numbers': 'false',
      'include-titles': 'false',
      'include-passage-references': 'false',
      'include-footnotes': 'false',
      'include-footnote-body': 'false',
      'include-cross-references': 'false',
      'include-section-headings': 'false',
    });
    const url = `${API_BASE}/bibles/${encodeURIComponent(meta.bibleId)}/passages/${encodeURIComponent(passageId)}?${params}`;
    const res = await fetch(url, { headers: { 'api-key': meta.apiKey.trim() } });
    if (!res.ok) throw apiError(res.status);
    const json = await res.json();
    text = String(json?.data?.content ?? '')
      .replace(/\[[^\]]*\]/g, ' ') // strip footnote markers
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) throw new Error('API.Bible returned an empty passage.');
    sessionCache.set(cacheKey, text);
  }

  return {
    reference: ref,
    label: formatReference(ref),
    translationId: meta.id,
    translationAbbrev: meta.abbrev,
    verses: [
      {
        bookId: ref.bookId,
        chapter: ref.chapterStart,
        verse: ref.verseStart ?? 1,
        text,
      },
    ],
    remote: true,
  };
}
