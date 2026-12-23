// Spoken/typed Scripture reference parser.
//
// Supported forms (examples):
//   Genesis 1:1 / Genesis 1 verse 1 / Genesis 1 1 / Genesis one one
//   Genesis chapter 1 verse 1 / book of Genesis chapter 1 verse 1
//   John three sixteen / Romans eight twenty-eight
//   First Corinthians thirteen four through seven
//   Romans chapter 8 verses 28 to 30
//   verse 16 of John chapter 3
//   the twenty-third Psalm / Psalm twenty-three / Psalm 119:105
//   Genesis chapters 1 and 2 / Genesis 1-3
//   Revelations twenty-one four / Song of Songs chapter 2 verse 1
//
// Candidates are validated against canonical chapter/verse counts before being
// returned, so "Genesis 1:32" or "Psalm 23:7" are rejected.

import { BOOK_ALIAS_INDEX, FUZZY_BOOKS, getBook, type AliasEntry } from '../bible/books';
import { isValidReference } from '../bible/reference';
import type { Reference } from '../bible/types';
import { tokenize, type Token } from './tokenizer';

export interface DetectedReference {
  ref: Reference;
  confidence: number;
  /** position of the book token in the token stream; useful for ordering */
  index: number;
  raw: string;
  fuzzy: boolean;
}

const VERSE_WORDS = new Set(['verse', 'verses', 'vs', 'v', 'ver']);
const CHAPTER_WORDS = new Set(['chapter', 'chapters', 'chap', 'chs', 'ch']);
const RANGE_WORDS = new Set(['to', 'through', 'thru', 'till', 'until', 'unto']);
const CUE_WORDS = new Set([
  'book', 'gospel', 'epistle', 'letter', 'prophet', 'apostle', 'saint', 'st', 'according',
]);

function isWord(
  t: Token | undefined,
  words?: string | Set<string> | ReadonlyArray<string>,
): t is Extract<Token, { kind: 'word' }> {
  if (!t || t.kind !== 'word') return false;
  if (!words) return true;
  if (typeof words === 'string') return t.text === words;
  if (words instanceof Set) return words.has(t.text);
  return words.includes(t.text);
}

function isNum(t: Token | undefined): t is Extract<Token, { kind: 'num' }> {
  return !!t && t.kind === 'num';
}

function isSym(t: Token | undefined, sym?: ':' | '-'): t is Extract<Token, { kind: 'sym' }> {
  if (!t || t.kind !== 'sym') return false;
  return sym ? t.text === sym : true;
}

function tokenMatchesAliasToken(tok: Token, aliasTok: string): boolean {
  if (tok.kind === 'word') return tok.text === aliasTok;
  if (tok.kind === 'num') {
    if (tok.text === aliasTok) return true;
    if (String(tok.value) === aliasTok) return true;
    if (tok.value === 1 && aliasTok === 'i') return true;
    return false;
  }
  return false;
}

interface BookMatch {
  bookId: number;
  len: number;
  fuzzy: boolean;
}

function matchAliasEntry(tokens: Token[], start: number, entry: AliasEntry): boolean {
  if (start + entry.tokens.length > tokens.length) return false;
  for (let k = 0; k < entry.tokens.length; k++) {
    if (!tokenMatchesAliasToken(tokens[start + k], entry.tokens[k])) return false;
  }
  return true;
}

export function matchBookAt(tokens: Token[], start: number): BookMatch | null {
  const tok = tokens[start];
  if (!tok || tok.kind === 'sym') return null;
  const keys = new Set<string>();
  if (tok.kind === 'word') keys.add(tok.text);
  else {
    keys.add(tok.text);
    keys.add(String(tok.value));
  }

  let best: AliasEntry | null = null;
  for (const key of keys) {
    const entries = BOOK_ALIAS_INDEX.get(key);
    if (!entries) continue;
    for (const entry of entries) {
      if (best && entry.tokens.length <= best.tokens.length) continue;
      if (matchAliasEntry(tokens, start, entry)) best = entry;
    }
  }
  if (!best) return null;
  return { bookId: best.bookId, len: best.tokens.length, fuzzy: false };
}

function levenshtein(a: string, b: string, cutoff: number): number {
  if (Math.abs(a.length - b.length) > cutoff) return cutoff + 1;
  const prev = new Array<number>(b.length + 1);
  const cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > cutoff) return cutoff + 1;
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}

function fuzzyMatchBookAt(tokens: Token[], start: number): BookMatch | null {
  const tok = tokens[start];
  if (!tok || tok.kind !== 'word' || tok.text.length < 6) return null;
  for (const cand of FUZZY_BOOKS) {
    if (Math.abs(cand.token.length - tok.text.length) > 2) continue;
    const maxDist = cand.token.length >= 8 ? 2 : 1;
    if (levenshtein(tok.text, cand.token, maxDist) <= maxDist) {
      return { bookId: cand.bookId, len: 1, fuzzy: true };
    }
  }
  return null;
}

function hasBookCue(tokens: Token[], bookStart: number): boolean {
  for (let k = 1; k <= 4; k++) {
    const t = tokens[bookStart - k];
    if (!t || t.kind === 'sym') break;
    if (t.kind === 'word' && CUE_WORDS.has(t.text)) return true;
  }
  return false;
}

interface TailParse {
  chapterStart: number;
  chapterEnd: number;
  verseStart?: number;
  verseEnd?: number;
  chapterCue: boolean;
  verseCue: boolean;
  colon: boolean;
  nextIndex: number;
}

interface RangeHit {
  value: number;
  next: number;
}

function tryReadRange(
  tokens: Token[],
  pos: number,
  allowAnd: boolean,
): RangeHit | null {
  let p = pos;
  const t = tokens[p];
  if (isSym(t, '-')) p++;
  else if (isWord(t, RANGE_WORDS)) p++;
  else if (allowAnd && isWord(t, 'and')) p++;
  else return null;
  const n = tokens[p];
  if (!isNum(n)) return null;
  return { value: n.value, next: p + 1 };
}

function parseTail(tokens: Token[], start: number): TailParse | null {
  let i = start;
  let chapterCue = false;
  let verseCue = false;
  let colon = false;

  if (isWord(tokens[i], CHAPTER_WORDS)) {
    chapterCue = true;
    i++;
    if (isWord(tokens[i], 'the')) i++;
  }

  const first = tokens[i];
  if (!isNum(first)) return null;
  const chapterStart = first.value;
  if (chapterStart < 1 || chapterStart > 200) return null;
  i++;

  let chapterEnd = chapterStart;
  let verseStart: number | undefined;
  let verseEnd: number | undefined;

  // Allow "and verse 16" after the chapter number.
  let p = i;
  if (isWord(tokens[p], 'and') && (isWord(tokens[p + 1], VERSE_WORDS) || isSym(tokens[p + 1], ':'))) {
    p++;
  }

  let handledVerse = false;
  if (isSym(tokens[p], ':')) {
    colon = true;
    p++;
    const n = tokens[p];
    if (isNum(n)) {
      verseStart = n.value;
      i = p + 1;
      handledVerse = true;
    }
  } else if (isWord(tokens[p], VERSE_WORDS)) {
    verseCue = true;
    p++;
    if (isWord(tokens[p], 'number')) p++;
    const n = tokens[p];
    if (isNum(n)) {
      verseStart = n.value;
      i = p + 1;
      handledVerse = true;
    }
  }

  if (handledVerse) {
    const r = tryReadRange(tokens, i, verseCue);
    if (r) {
      verseEnd = r.value;
      i = r.next;
    }
  } else {
    const nextTok = tokens[i];
    if (isNum(nextTok)) {
      // Adjacent number: "John three sixteen" -> chapter 3, verse 16.
      verseStart = nextTok.value;
      i++;
      const r = tryReadRange(tokens, i, false);
      if (r) {
        verseEnd = r.value;
        i = r.next;
      }
    } else {
      // Chapter range: "Genesis 1-3", "Genesis chapters 1 and 2".
      const r = tryReadRange(tokens, i, chapterCue);
      if (r) {
        chapterEnd = r.value;
        i = r.next;
      } else {
        const afterAnd = tokens[i + 1];
        if (isWord(tokens[i], 'and') && isNum(afterAnd)) {
          chapterEnd = afterAnd.value;
          i += 2;
        }
      }
    }
  }

  return {
    chapterStart,
    chapterEnd,
    verseStart,
    verseEnd,
    chapterCue,
    verseCue,
    colon,
    nextIndex: i,
  };
}

function rawFromTokens(tokens: Token[], start: number, end: number): string {
  return tokens.slice(start, end).map(t => t.text).join(' ');
}

export function parseReferences(text: string): DetectedReference[] {
  const tokens = tokenize(text);
  if (!tokens.length) return [];

  const candidates: DetectedReference[] = [];
  const consumedBookPositions = new Set<number>();

  // Pass 1: "verse 16 of John chapter 3"
  for (let i = 0; i < tokens.length; i++) {
    if (!isWord(tokens[i], VERSE_WORDS)) continue;
    const verseTok = tokens[i + 1];
    if (!isNum(verseTok)) continue;
    if (!isWord(tokens[i + 2], 'of')) continue;
    let bp = i + 3;
    if (isWord(tokens[bp], 'the')) bp++;
    const bm = matchBookAt(tokens, bp);
    if (!bm) continue;
    const tail = parseTail(tokens, bp + bm.len);
    if (!tail) continue;
    const ref: Reference = {
      bookId: bm.bookId,
      chapterStart: tail.chapterStart,
      chapterEnd: tail.chapterStart,
      verseStart: verseTok.value,
    };
    if (!isValidReference(ref)) continue;
    consumedBookPositions.add(bp);
    const book = getBook(bm.bookId);
    candidates.push({
      ref,
      confidence: book.nameLike ? 0.9 : 0.92,
      index: bp,
      raw: rawFromTokens(tokens, i, tail.nextIndex),
      fuzzy: false,
    });
  }

  // Pass 2: scan for book names.
  for (let i = 0; i < tokens.length; i++) {
    if (consumedBookPositions.has(i)) continue;

    // "the twenty-third Psalm" (number before the book name)
    const maybeNum = tokens[i];
    if (isNum(maybeNum) && maybeNum.value >= 1 && maybeNum.value <= 150) {
      const next = tokens[i + 1];
      if (isWord(next, ['psalm', 'psalms'])) {
        const ref: Reference = {
          bookId: 19,
          chapterStart: maybeNum.value,
          chapterEnd: maybeNum.value,
        };
        if (isValidReference(ref)) {
          candidates.push({
            ref,
            confidence: 0.86,
            index: i + 1,
            raw: rawFromTokens(tokens, i, i + 2),
            fuzzy: false,
          });
          i++;
          continue;
        }
      }
    }

    const exact = matchBookAt(tokens, i);
    const match = exact ?? fuzzyMatchBookAt(tokens, i);
    if (!match) continue;

    const book = getBook(match.bookId);
    const cue = hasBookCue(tokens, i);
    const tail = parseTail(tokens, i + match.len);

    if (!tail) {
      // Advance past the alias so suffixes of multi-word names aren't re-tried.
      if (match.len > 1) i += match.len - 1;
      continue;
    }

    const ref: Reference = {
      bookId: match.bookId,
      chapterStart: tail.chapterStart,
      chapterEnd: tail.chapterEnd,
      ...(tail.verseStart !== undefined ? { verseStart: tail.verseStart } : {}),
      ...(tail.verseEnd !== undefined ? { verseEnd: tail.verseEnd } : {}),
    };

    const hasVerseStructure = tail.verseStart !== undefined;
    const structuralEvidence = tail.chapterCue || tail.verseCue || tail.colon || hasVerseStructure;

    // Ambiguous names ("mark", "acts", "numbers", "job", "song", "john")
    // only count when there is real reference structure around them.
    if (book.nameLike && !cue && !structuralEvidence) {
      i = Math.max(i, tail.nextIndex - 1);
      continue;
    }

    // Fuzzy matches are only trusted with strong structure.
    if (match.fuzzy && !structuralEvidence) {
      i = Math.max(i, tail.nextIndex - 1);
      continue;
    }

    if (!isValidReference(ref)) {
      i = Math.max(i, tail.nextIndex - 1);
      continue;
    }

    let confidence = match.fuzzy ? 0.62 : 0.78;
    if (cue) confidence += 0.08;
    if (tail.chapterCue) confidence += 0.06;
    if (tail.verseCue || tail.colon) confidence += 0.08;
    if (tail.verseStart !== undefined) confidence += 0.04;
    confidence = Math.min(0.99, Math.round(confidence * 100) / 100);

    candidates.push({
      ref,
      confidence,
      index: i,
      raw: rawFromTokens(tokens, i, tail.nextIndex),
      fuzzy: match.fuzzy,
    });

    i = Math.max(i, tail.nextIndex - 1);
  }

  // Dedupe by reference key, keeping the highest confidence, then order by position.
  const byKey = new Map<string, DetectedReference>();
  for (const c of candidates) {
    const key = `${c.ref.bookId}:${c.ref.chapterStart}:${c.ref.chapterEnd}:${c.ref.verseStart ?? ''}:${c.ref.verseEnd ?? ''}`;
    const existing = byKey.get(key);
    if (!existing || c.confidence > existing.confidence) byKey.set(key, c);
  }
  return [...byKey.values()].sort((a, b) => a.index - b.index);
}
