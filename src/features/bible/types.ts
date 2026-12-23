export interface Reference {
  bookId: number; // 1..66
  chapterStart: number;
  chapterEnd: number;
  verseStart?: number;
  verseEnd?: number;
}

export interface Verse {
  bookId: number;
  chapter: number;
  verse: number;
  text: string;
}

export interface Passage {
  reference: Reference;
  label: string;
  translationId: string;
  translationAbbrev: string;
  verses: Verse[];
  /** true when the text was fetched from a remote API rather than local data */
  remote: boolean;
}

export type TranslationSource = 'bundled' | 'imported' | 'api';

export interface TranslationMeta {
  id: string;
  name: string;
  abbrev: string;
  language: string;
  source: TranslationSource;
  /** remote only */
  apiKey?: string;
  bibleId?: string;
  verseCount?: number;
  notes?: string;
}

export interface TranslationData {
  id: string;
  /** books[bookIdx][chapterIdx][verseIdx] = verse text. Missing = empty array. */
  books: string[][][];
  /** bumped when bundled data changes so stale IndexedDB copies are replaced */
  revision?: number;
}
