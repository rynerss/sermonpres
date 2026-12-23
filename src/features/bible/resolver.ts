import { fetchApiBiblePassage } from './apiBible';
import { cleanVerseText, loadBundledTranslation, type BundledId } from './bundled';
import { idbGetTranslation } from './db';
import { expandReference, formatReference } from './reference';
import type { Passage, Reference, TranslationData, TranslationMeta, Verse } from './types';

export class PassageNotFoundError extends Error {}

async function loadLocalData(meta: TranslationMeta): Promise<TranslationData> {
  if (meta.source === 'bundled') return loadBundledTranslation(meta.id as BundledId);
  const data = await idbGetTranslation(meta.id);
  if (!data) throw new PassageNotFoundError(`Local text for ${meta.name} was not found. Try importing it again.`);
  return data;
}

/** Resolves a canonical reference into verse text for the given translation. */
export async function resolvePassage(meta: TranslationMeta, ref: Reference): Promise<Passage> {
  if (meta.source === 'api') return fetchApiBiblePassage(meta, ref);

  const data = await loadLocalData(meta);
  const verses: Verse[] = [];
  for (const { chapter, verse } of expandReference(ref)) {
    const text = data.books[ref.bookId - 1]?.[chapter - 1]?.[verse - 1];
    if (text !== undefined && text !== '') {
      verses.push({ bookId: ref.bookId, chapter, verse, text: cleanVerseText(text) });
    }
  }
  return {
    reference: ref,
    label: formatReference(ref),
    translationId: meta.id,
    translationAbbrev: meta.abbrev,
    verses,
    remote: false,
  };
}
