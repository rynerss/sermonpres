import { idbGetTranslation, idbPutTranslation } from './db';
import type { TranslationData } from './types';

interface RawBook {
  abbrev?: string;
  name?: string;
  chapters: string[][];
}

export type BundledId = 'kjv' | 'web';

const memoryCache = new Map<string, TranslationData>();

/** Bump when bundled data files change (invalidates cached IndexedDB copies). */
const BUNDLED_REVISION = 2;

/** Cleans stray spacing / HTML artifacts in verse text. */
export function cleanVerseText(text: string): string {
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Loads a bundled public-domain translation (KJV or WEB). First run fetches
 * the static JSON and stores a canonical copy in IndexedDB; later runs read
 * from IndexedDB so the Bible text is available locally.
 */
export async function loadBundledTranslation(id: BundledId): Promise<TranslationData> {
  const cached = memoryCache.get(id);
  if (cached) return cached;

  try {
    const stored = await idbGetTranslation(id);
    if (stored && stored.books?.length === 66 && stored.revision === BUNDLED_REVISION) {
      memoryCache.set(id, stored);
      return stored;
    }
  } catch (err) {
    console.warn('IndexedDB read failed, falling back to bundled file:', err);
  }

  const res = await fetch(`${import.meta.env.BASE_URL}bibles/${id}.json`);
  if (!res.ok) throw new Error(`Could not load bundled ${id.toUpperCase()} text (${res.status}).`);
  const raw = (await res.json()) as RawBook[];
  if (!Array.isArray(raw) || raw.length !== 66) throw new Error(`Unexpected ${id.toUpperCase()} data format.`);

  const data: TranslationData = {
    id,
    books: raw.map(book =>
      book.chapters.map(chapter => chapter.map(v => cleanVerseText(String(v ?? '')))),
    ),
    revision: BUNDLED_REVISION,
  };

  memoryCache.set(id, data);
  try {
    await idbPutTranslation(data);
  } catch (err) {
    console.warn('Could not cache bundled translation in IndexedDB:', err);
  }
  return data;
}
