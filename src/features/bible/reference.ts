import { VERSE_COUNTS } from './bookCounts.generated';
import { getBook } from './books';
import type { Reference } from './types';

/** Checks a reference against the canonical chapter/verse counts. */
export function isValidReference(ref: Reference): boolean {
  const counts = VERSE_COUNTS[ref.bookId - 1];
  if (!counts) return false;
  const { chapterStart, chapterEnd, verseStart, verseEnd } = ref;
  if (!Number.isInteger(chapterStart) || !Number.isInteger(chapterEnd)) return false;
  if (chapterStart < 1 || chapterEnd < chapterStart || chapterEnd > counts.length) return false;

  if (verseStart !== undefined) {
    if (chapterStart !== chapterEnd) return false; // verses only for a single chapter
    const max = counts[chapterStart - 1];
    if (!Number.isInteger(verseStart) || verseStart < 1 || verseStart > max) return false;
    if (verseEnd !== undefined) {
      if (!Number.isInteger(verseEnd) || verseEnd < verseStart || verseEnd > max) return false;
    }
  } else if (verseEnd !== undefined) {
    return false;
  }
  return true;
}

/** A stable key for dedupe/cooldown. */
export function referenceKey(ref: Reference): string {
  return [
    ref.bookId,
    ref.chapterStart,
    ref.chapterEnd,
    ref.verseStart ?? '',
    ref.verseEnd ?? '',
  ].join(':');
}

/** Human-readable reference, e.g. "John 3:16", "1 Corinthians 13:4-7", "Psalm 23". */
export function formatReference(ref: Reference): string {
  const book = getBook(ref.bookId);
  const name = book?.display ?? `Book ${ref.bookId}`;
  if (ref.chapterStart === ref.chapterEnd) {
    if (ref.verseStart === undefined) return `${name} ${ref.chapterStart}`;
    if (ref.verseEnd === undefined || ref.verseEnd === ref.verseStart) {
      return `${name} ${ref.chapterStart}:${ref.verseStart}`;
    }
    return `${name} ${ref.chapterStart}:${ref.verseStart}-${ref.verseEnd}`;
  }
  if (ref.verseStart === undefined) return `${name} ${ref.chapterStart}-${ref.chapterEnd}`;
  if (ref.verseEnd === undefined) return `${name} ${ref.chapterStart}:${ref.verseStart}-${ref.chapterEnd}`;
  return `${name} ${ref.chapterStart}:${ref.verseStart}-${ref.chapterEnd}:${ref.verseEnd}`;
}

/** Expands a reference into individual verse coordinates (inclusive). */
export function expandReference(ref: Reference): Array<{ chapter: number; verse: number }> {
  const counts = VERSE_COUNTS[ref.bookId - 1];
  if (!counts) return [];
  const out: Array<{ chapter: number; verse: number }> = [];
  for (let ch = ref.chapterStart; ch <= ref.chapterEnd; ch++) {
    const max = counts[ch - 1] ?? 0;
    const from = ch === ref.chapterStart && ref.verseStart !== undefined ? ref.verseStart : 1;
    const to =
      ch === ref.chapterEnd && ref.verseEnd !== undefined
        ? ref.verseEnd
        : ch === ref.chapterStart && ref.verseStart !== undefined && ref.verseEnd === undefined
          ? ref.verseStart
          : max;
    for (let v = from; v <= to; v++) out.push({ chapter: ch, verse: v });
  }
  return out;
}
