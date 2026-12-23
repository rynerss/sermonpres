import { BOOKS, BOOK_ALIAS_INDEX, aliasToTokens } from './books';
import { cleanVerseText } from './bundled';
import type { TranslationData } from './types';

export interface ImportStats {
  verseCount: number;
  chapterCount: number;
  booksFound: number;
  warnings: string[];
}

export interface ImportResult {
  data: TranslationData;
  name: string;
  abbrev: string;
  language: string;
  stats: ImportStats;
}

/** Resolve a book name / abbreviation / OSIS code / number to canonical id 1..66. */
export function resolveBookId(input: string | number | undefined | null): number | null {
  if (input === undefined || input === null) return null;
  if (typeof input === 'number') return Number.isInteger(input) && input >= 1 && input <= 66 ? input : null;
  const raw = String(input).trim();
  if (!raw) return null;
  if (/^\d{1,2}$/.test(raw)) {
    const n = Number(raw);
    return n >= 1 && n <= 66 ? n : null;
  }
  const normalized = raw.toLowerCase().replace(/^[1-3]\s*[a-z]{3,}\b/, m => m); // keep as is
  let tokens = aliasToTokens(normalized);
  if (!tokens.length) return null;

  const roman = tokens[0];
  if ((roman === 'i' || roman === 'ii' || roman === 'iii') && tokens.length > 1) {
    const alt = [String(roman === 'i' ? 1 : roman === 'ii' ? 2 : 3), ...tokens.slice(1)];
    const hit = matchAliasSequence(alt);
    if (hit) return hit;
  }
  return matchAliasSequence(tokens);
}

function matchAliasSequence(tokens: string[]): number | null {
  const joined = tokens.join(' ');
  const entries = BOOK_ALIAS_INDEX.get(tokens[0]) ?? [];
  for (const e of entries) {
    if (e.tokens.join(' ') === joined) return e.bookId;
  }
  // Try longest prefix (e.g. "Genesis Bible" -> "genesis")
  for (const e of entries) {
    if (e.tokens.every((t, i) => tokens[i] === t)) return e.bookId;
  }
  // OSIS-style "1Cor" -> tokens ["1","cor"]; covered by aliases. Try compact form too.
  const compact = tokens.join('');
  for (const book of BOOKS) {
    if (book.aliases.some(a => a.replace(/\s+/g, '') === compact)) return book.id;
  }
  return null;
}

class TranslationBuilder {
  books: string[][][] = Array.from({ length: 66 }, () => [] as string[][]);
  verseCount = 0;
  chapterSet = new Set<string>();
  bookSet = new Set<number>();
  unknownBooks = new Map<string, number>();

  set(bookId: number, chapter: number, verse: number, text: string): void {
    if (!Number.isInteger(chapter) || chapter < 1 || chapter > 200) return;
    if (!Number.isInteger(verse) || verse < 1 || verse > 200) return;
    const clean = cleanVerseText(text);
    if (!clean) return;
    const book = this.books[bookId - 1];
    while (book.length < chapter) book.push([]);
    const ch = book[chapter - 1];
    while (ch.length < verse) ch.push('');
    ch[verse - 1] = clean;
    this.verseCount++;
    this.chapterSet.add(`${bookId}:${chapter}`);
    this.bookSet.add(bookId);
  }

  setByName(name: string | number | undefined, chapter: number, verse: number, text: string): void {
    const id = resolveBookId(name);
    if (id === null) {
      const key = String(name ?? '(missing)');
      this.unknownBooks.set(key, (this.unknownBooks.get(key) ?? 0) + 1);
      return;
    }
    this.set(id, chapter, verse, text);
  }

  buildWarnings(): string[] {
    const warnings: string[] = [];
    if (this.unknownBooks.size) {
      const names = [...this.unknownBooks.keys()].slice(0, 5).join(', ');
      warnings.push(`Skipped unrecognized book names: ${names}${this.unknownBooks.size > 5 ? '…' : ''}.`);
    }
    if (this.verseCount === 0) {
      warnings.push('No verses were found in the file.');
    } else if (this.bookSet.size < 66) {
      warnings.push(`Only ${this.bookSet.size} of 66 books were found; other references will show as unavailable in this translation.`);
    }
    return warnings;
  }
}

function suggestAbbrev(name: string): string {
  const words = name.replace(/[^a-zA-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return 'CUSTOM';
  if (words.length === 1) return words[0].slice(0, 6).toUpperCase();
  return words.map(w => w[0]).join('').slice(0, 5).toUpperCase();
}

function baseNameFromFile(filename: string): string {
  return filename
    .replace(/\.[^.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Imported Bible';
}

interface ParsedMeta {
  name?: string;
  abbrev?: string;
  language?: string;
  fromFile?: Partial<Record<'name' | 'abbrev' | 'language', boolean>>;
}

// ---------- JSON ----------

function parseJsonTranslation(content: string, builder: TranslationBuilder): ParsedMeta {
  let parsed: any;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  const meta: ParsedMeta = {};

  const pickMeta = (obj: any) => {
    if (!obj || typeof obj !== 'object') return;
    if (typeof obj.name === 'string' && obj.name.trim()) meta.name = obj.name.trim();
    const abbrev = obj.abbreviation ?? obj.abbrev ?? obj.abbr;
    if (typeof abbrev === 'string' && abbrev.trim()) meta.abbrev = abbrev.trim();
    if (typeof obj.language === 'string' && obj.language.trim()) meta.language = obj.language.trim();
  };

  const handleChapteredBooks = (booksArr: any[]) => {
    booksArr.forEach((b: any, index: number) => {
      if (!b || typeof b !== 'object') return;
      const chapters = b.chapters ?? b.Chapters ?? b.books;
      if (!Array.isArray(chapters)) return;
      let bookId = resolveBookId(b.book ?? b.bookId ?? b.id ?? b.number ?? b.name ?? b.abbrev ?? b.abbreviation);
      if (bookId === null && booksArr.length === 66) bookId = index + 1;
      if (bookId === null) {
        builder.setByName(b.name ?? b.abbrev ?? '', 1, 1, ''); // records unknown name
        return;
      }
      chapters.forEach((chapter: any, ci: number) => {
        const verseList = Array.isArray(chapter)
          ? chapter
          : Array.isArray(chapter?.verses)
            ? chapter.verses
            : null;
        if (!verseList) return;
        verseList.forEach((verse: any, vi: number) => {
          if (typeof verse === 'string') {
            builder.set(bookId!, ci + 1, vi + 1, verse);
          } else if (verse && typeof verse === 'object') {
            const vNum = Number(verse.verse ?? verse.number ?? vi + 1);
            builder.set(bookId!, ci + 1, vNum, String(verse.text ?? verse.content ?? ''));
          }
        });
      });
    });
  };

  const handleFlatVerses = (verses: any[]) => {
    for (const v of verses) {
      if (!v || typeof v !== 'object') continue;
      const book = v.book ?? v.bookName ?? v.book_name ?? v.book_id ?? v.bookId ?? v.name;
      const chapter = Number(v.chapter ?? v.chapterNumber ?? v.ch);
      const verse = Number(v.verse ?? v.verseNumber ?? v.v);
      const text = v.text ?? v.content ?? v.scripture ?? v.word;
      if (book !== undefined && Number.isFinite(chapter) && Number.isFinite(verse) && typeof text === 'string') {
        builder.setByName(book, chapter, verse, text);
      }
    }
  };

  if (Array.isArray(parsed)) {
    if (parsed.length && parsed[0] && typeof parsed[0] === 'object' && Array.isArray(parsed[0].chapters)) {
      // thiagobodruk-style: [{ abbrev, name, chapters: [[...]] }, ...]
      handleChapteredBooks(parsed);
    } else if (parsed.length && parsed[0] && typeof parsed[0] === 'object' && ('chapter' in parsed[0] || 'verse' in parsed[0])) {
      handleFlatVerses(parsed);
    } else if (parsed.length && Array.isArray(parsed[0])) {
      // Plain list of 66 books, each a list of chapters of verse strings.
      parsed.forEach((chapters: any, index: number) => {
        if (Array.isArray(chapters)) handleChapteredBooks([{ bookId: index + 1, chapters }]);
      });
    } else {
      throw new Error('Unrecognized JSON Bible layout.');
    }
  } else if (parsed && typeof parsed === 'object') {
    pickMeta(parsed);
    const booksArr = parsed.books ?? parsed.Books ?? parsed.data;
    if (Array.isArray(booksArr)) {
      if (booksArr.length && booksArr[0] && typeof booksArr[0] === 'object' && ('chapter' in booksArr[0] || 'verse' in booksArr[0])) {
        handleFlatVerses(booksArr);
      } else {
        handleChapteredBooks(booksArr);
      }
    } else if (Array.isArray(parsed.verses)) {
      handleFlatVerses(parsed.verses);
    } else {
      throw new Error('Unrecognized JSON Bible layout. Expected a "books" or "verses" array.');
    }
  } else {
    throw new Error('Unrecognized JSON Bible layout.');
  }
  return meta;
}

// ---------- XML (Zefania & OSIS) ----------

function parseXmlTranslation(content: string, builder: TranslationBuilder): ParsedMeta {
  // Node/older environments without DOMParser are not supported here.
  if (typeof DOMParser === 'undefined') throw new Error('XML import is not available in this environment.');
  const doc = new DOMParser().parseFromString(content, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('This file is not valid XML.');
  const meta: ParsedMeta = {};

  // Zefania XML
  const zefBooks = Array.from(doc.getElementsByTagName('BIBLEBOOK'));
  if (zefBooks.length) {
    const root = doc.documentElement;
    const bibleName = root.getAttribute('biblename') ?? root.getAttribute('bible_name') ?? '';
    if (bibleName) meta.name = bibleName;
    const lang = root.getAttribute('language') ?? '';
    if (lang) meta.language = lang;
    for (const bookEl of zefBooks) {
      const bNumber = Number(bookEl.getAttribute('bnumber'));
      const bName = bookEl.getAttribute('bname') ?? bookEl.getAttribute('bsname') ?? '';
      const bookId = Number.isInteger(bNumber) && bNumber >= 1 && bNumber <= 66 ? bNumber : resolveBookId(bName);
      if (bookId === null) {
        builder.unknownBooks.set(bName || '(unknown)', 1);
        continue;
      }
      const chapters = Array.from(bookEl.getElementsByTagName('CHAPTER'));
      chapters.forEach((chEl, ci) => {
        const cNum = Number(chEl.getAttribute('cnumber')) || ci + 1;
        const verses = Array.from(chEl.getElementsByTagName('VERS'));
        verses.forEach((vEl, vi) => {
          const vNum = Number(vEl.getAttribute('vnumber')) || vi + 1;
          builder.set(bookId, cNum, vNum, vEl.textContent ?? '');
        });
      });
    }
    return meta;
  }

  // OSIS XML
  const osisVerses = Array.from(doc.getElementsByTagName('verse'));
  if (osisVerses.length) {
    const work = doc.getElementsByTagName('work')[0] ?? doc.getElementsByTagName('osisText')[0];
    const title = work?.getElementsByTagName('title')[0]?.textContent?.trim();
    if (title) meta.name = title;
    for (const vEl of osisVerses) {
      const osisID = (vEl.getAttribute('osisID') ?? '').split(/\s+/)[0];
      const parts = osisID.split('.');
      if (parts.length < 3) continue;
      const bookId = resolveBookId(parts[0]);
      const chapter = Number(parts[1]);
      const verse = Number(parts[2]);
      if (bookId === null || !Number.isFinite(chapter) || !Number.isFinite(verse)) {
        if (bookId === null) builder.unknownBooks.set(parts[0], 1);
        continue;
      }
      builder.set(bookId, chapter, verse, vEl.textContent ?? '');
    }
    return meta;
  }

  throw new Error('Unrecognized XML: expected Zefania (BIBLEBOOK/CHAPTER/VERS) or OSIS (verse osisID) elements.');
}

// ---------- CSV / TSV ----------

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuotes = false;
      } else cur += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else cur += ch;
  }
  cells.push(cur);
  return cells.map(c => c.trim());
}

const REF_CELL_RE = /^(.+?)\s+(\d+)\s*[:.]\s*(\d+)$/;

function parseDelimitedTranslation(content: string, builder: TranslationBuilder): ParsedMeta {
  const lines = content.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (!lines.length) throw new Error('The file is empty.');
  const delim = lines[0].includes('\t') ? '\t' : ',';
  const splitLine = (line: string) => (delim === '\t' ? line.split('\t').map(c => c.trim()) : splitCsvLine(line));

  const firstCells = splitLine(lines[0]).map(c => c.toLowerCase());
  const hasHeader = firstCells.some(c => ['book', 'reference', 'verse', 'text', 'chapter', 'scripture'].includes(c));
  if (hasHeader) {
    const idx = (names: string[]) => firstCells.findIndex(c => names.includes(c));
    const bookIdx = idx(['book', 'book name', 'book_name']);
    const chapterIdx = idx(['chapter']);
    const verseIdx = idx(['verse']);
    const refIdx = idx(['reference']);
    const textIdx = idx(['text', 'scripture', 'verse text', 'content']);
    for (let li = 1; li < lines.length; li++) {
      const cells = splitLine(lines[li]);
      const text = cells[textIdx >= 0 ? textIdx : cells.length - 1] ?? '';
      if (bookIdx >= 0 && chapterIdx >= 0 && verseIdx >= 0) {
        builder.setByName(cells[bookIdx], Number(cells[chapterIdx]), Number(cells[verseIdx]), text);
      } else if (refIdx >= 0) {
        const m = REF_CELL_RE.exec(cells[refIdx]);
        if (m) builder.setByName(m[1], Number(m[2]), Number(m[3]), text);
      } else if (cells.length >= 4) {
        builder.setByName(cells[0], Number(cells[1]), Number(cells[2]), cells.slice(3).join(' '));
      } else if (cells.length === 2) {
        const m = REF_CELL_RE.exec(cells[0]);
        if (m) builder.setByName(m[1], Number(m[2]), Number(m[3]), cells[1]);
      }
    }
    return {};
  }

  for (const line of lines) {
    const cells = splitLine(line);
    if (cells.length >= 4 && Number.isFinite(Number(cells[1])) && Number.isFinite(Number(cells[2]))) {
      builder.setByName(cells[0], Number(cells[1]), Number(cells[2]), cells.slice(3).join(delim === ',' ? ',' : ' '));
    } else if (cells.length >= 2) {
      const m = REF_CELL_RE.exec(cells[0]);
      if (m) builder.setByName(m[1], Number(m[2]), Number(m[3]), cells.slice(1).join(' '));
    }
  }
  return {};
}

/**
 * Parses an uploaded Bible file into canonical data.
 * Supported: JSON (canonical, flat verses, or thiagobodruk-style), CSV/TSV
 * (Book,Chapter,Verse,Text or Reference,Text), Zefania XML, OSIS XML.
 */
export function parseTranslationFile(filename: string, content: string): ImportResult {
  const builder = new TranslationBuilder();
  const ext = (filename.split('.').pop() ?? '').toLowerCase();
  const trimmed = content.trimStart();
  let meta: ParsedMeta = {};

  if (ext === 'json' || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    meta = parseJsonTranslation(content, builder);
  } else if (ext === 'xml' || ext === 'osis' || ext === 'zefania' || trimmed.startsWith('<')) {
    meta = parseXmlTranslation(content, builder);
  } else {
    meta = parseDelimitedTranslation(content, builder);
  }

  const warnings = builder.buildWarnings();
  if (builder.verseCount === 0) {
    throw new Error(
      warnings.join(' ') ||
        'No verses could be read from this file. Supported formats: JSON, CSV/TSV, Zefania XML, OSIS XML.',
    );
  }

  const fallbackName = baseNameFromFile(filename);
  const name = (meta.name || fallbackName).slice(0, 80);
  const abbrev = (meta.abbrev || suggestAbbrev(name)).replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase() || 'CUSTOM';
  const language = meta.language || 'Unknown';

  return {
    data: { id: '', books: builder.books },
    name,
    abbrev,
    language,
    stats: {
      verseCount: builder.verseCount,
      chapterCount: builder.chapterSet.size,
      booksFound: builder.bookSet.size,
      warnings,
    },
  };
}

/** Creates a stable id for an imported translation. */
export function makeImportedId(abbrev: string): string {
  const base = abbrev.toLowerCase().replace(/[^a-z0-9]/g, '') || 'import';
  return `imported-${base}-${Date.now().toString(36)}`;
}
