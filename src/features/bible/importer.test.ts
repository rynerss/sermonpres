import { describe, it, expect } from 'vitest';
import { parseTranslationFile, resolveBookId } from './importer';

describe('resolveBookId', () => {
  it('resolves full names, abbreviations and OSIS codes', () => {
    expect(resolveBookId('Genesis')).toBe(1);
    expect(resolveBookId('gen')).toBe(1);
    expect(resolveBookId('GEN')).toBe(1);
    expect(resolveBookId('Psalms')).toBe(19);
    expect(resolveBookId('Psalm')).toBe(19);
    expect(resolveBookId('Ps')).toBe(19);
    expect(resolveBookId('1 Corinthians')).toBe(46);
    expect(resolveBookId('1Cor')).toBe(46);
    expect(resolveBookId('1 Cor')).toBe(46);
    expect(resolveBookId('I Corinthians')).toBe(46);
    expect(resolveBookId('Rev')).toBe(66);
    expect(resolveBookId('Jude')).toBe(65);
  });

  it('resolves numeric book ids', () => {
    expect(resolveBookId(1)).toBe(1);
    expect(resolveBookId(66)).toBe(66);
    expect(resolveBookId('43')).toBe(43);
    expect(resolveBookId(67)).toBeNull();
  });

  it('returns null for unknown names', () => {
    expect(resolveBookId('Gospel of Thomas')).toBeNull();
    expect(resolveBookId('')).toBeNull();
  });
});

describe('parseTranslationFile — JSON', () => {
  it('parses the documented canonical object format', () => {
    const json = JSON.stringify({
      name: 'Test Version',
      abbreviation: 'TV',
      language: 'English',
      books: [
        { book: 'Genesis', chapters: [['In the beginning God created the heaven and the earth.'], ['First verse of chapter two', 'Second verse']] },
        { book: 'John', chapters: [[], [], ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'For God so loved the world.']] },
      ],
    });
    const res = parseTranslationFile('test.json', json);
    expect(res.name).toBe('Test Version');
    expect(res.abbrev).toBe('TV');
    expect(res.stats.booksFound).toBe(2);
    expect(res.stats.verseCount).toBe(4);
    expect(res.data.books[0][0][0]).toBe('In the beginning God created the heaven and the earth.');
    expect(res.data.books[0][1][1]).toBe('Second verse');
    expect(res.data.books[42][2][15]).toBe('For God so loved the world.');
    expect(res.stats.warnings.some(w => w.includes('2 of 66'))).toBe(true);
  });

  it('parses a flat verse array', () => {
    const json = JSON.stringify([
      { book: 'John', chapter: 3, verse: 16, text: 'For God so loved the world' },
      { book: 'Psalm', chapter: 23, verse: 1, text: 'The LORD is my shepherd' },
    ]);
    const res = parseTranslationFile('flat.json', json);
    expect(res.stats.verseCount).toBe(2);
    expect(res.data.books[42][2][15]).toBe('For God so loved the world');
    expect(res.data.books[18][22][0]).toBe('The LORD is my shepherd');
  });

  it('parses thiagobodruk-style arrays with book names', () => {
    const json = JSON.stringify([
      { abbrev: 'gn', name: 'Genesis', chapters: [['In the beginning']] },
    ]);
    const res = parseTranslationFile('kjv-like.json', json);
    expect(res.data.books[0][0][0]).toBe('In the beginning');
    expect(res.stats.booksFound).toBe(1);
  });

  it('throws on non-JSON files', () => {
    expect(() => parseTranslationFile('bad.json', 'not json at all {')).toThrow(/JSON/i);
  });
});

describe('parseTranslationFile — CSV / TSV', () => {
  it('parses CSV with a header and quoted text', () => {
    const csv = [
      'Book,Chapter,Verse,Text',
      'John,3,16,"For God so loved the world, that he gave his only Son"',
      'John,3,17,"For God sent not his Son into the world to condemn the world"',
      'Psalm,23,1,"The LORD is my shepherd; I shall not want."',
    ].join('\n');
    const res = parseTranslationFile('custom.csv', csv);
    expect(res.stats.verseCount).toBe(3);
    expect(res.stats.booksFound).toBe(2);
    expect(res.data.books[42][2][15]).toBe('For God so loved the world, that he gave his only Son');
    expect(res.data.books[42][2][16]).toMatch(/condemn the world/);
    expect(res.data.books[18][22][0]).toMatch(/shepherd/);
  });

  it('parses CSV without a header', () => {
    const csv = 'Genesis,1,1,"In the beginning God created the heaven and the earth"\n';
    const res = parseTranslationFile('gen.csv', csv);
    expect(res.data.books[0][0][0]).toBe('In the beginning God created the heaven and the earth');
  });

  it('parses a two-column Reference<TAB>text file', () => {
    const tsv = ['John 3:16\tFor God so loved the world', 'Romans 8:28\tAll things work together for good'].join('\n');
    const res = parseTranslationFile('verses.tsv', tsv);
    expect(res.stats.verseCount).toBe(2);
    expect(res.data.books[42][2][15]).toBe('For God so loved the world');
    expect(res.data.books[44][7][27]).toBe('All things work together for good');
  });

  it('warns about and skips unrecognized book names', () => {
    const tsv = ['John 3:16\tFor God so loved the world', 'Gospel of Thomas 1:1\tSome other text'].join('\n');
    const res = parseTranslationFile('mixed.tsv', tsv);
    expect(res.stats.verseCount).toBe(1);
    expect(res.stats.warnings.some(w => w.includes('Gospel of Thomas') || w.includes('unrecognized'))).toBe(true);
  });

  it('throws when no verses can be read', () => {
    expect(() => parseTranslationFile('empty.csv', 'just some random text\nwith no references')).toThrow(/No verses/i);
  });
});
