// Canonical metadata for all 66 books: display names, abbreviations used by
// API.Bible (USFM), spoken aliases, and whether a name is ambiguous in normal
// speech (e.g. "mark", "acts", "numbers") and therefore needs structural
// evidence before it counts as a reference.

export interface BookMeta {
  id: number;
  name: string;
  display: string;
  abbrev: string;
  usfm: string;
  nameLike: boolean;
  aliases: string[];
}

export interface AliasEntry {
  tokens: string[];
  bookId: number;
  fuzzyCandidate: boolean;
}

type Row = [name: string, display: string, abbrev: string, usfm: string, nameLike: boolean, extras: string[]];

const RAW: Row[] = [
  ['Genesis', 'Genesis', 'Gen', 'GEN', false, ['gen', 'gn', 'gene']],
  ['Exodus', 'Exodus', 'Exod', 'EXO', false, ['ex', 'exo']],
  ['Leviticus', 'Leviticus', 'Lev', 'LEV', false, ['lv']],
  ['Numbers', 'Numbers', 'Num', 'NUM', true, ['numb', 'nm']],
  ['Deuteronomy', 'Deuteronomy', 'Deut', 'DEU', false, ['dt']],
  ['Joshua', 'Joshua', 'Josh', 'JOS', false, ['josh', 'jos']],
  ['Judges', 'Judges', 'Judg', 'JDG', true, ['judg', 'jdg', 'jgs']],
  ['Ruth', 'Ruth', 'Ruth', 'RUT', true, ['ru', 'rut']],
  ['1 Samuel', '1 Samuel', '1Sam', '1SA', false, ['1 sam', '1sa', 'first samuel', 'i samuel', 'one samuel']],
  ['2 Samuel', '2 Samuel', '2Sam', '2SA', false, ['2 sam', '2sa', 'second samuel', 'ii samuel', 'two samuel']],
  ['1 Kings', '1 Kings', '1Kgs', '1KI', false, ['1 kgs', '1kgs', '1 kg', '1 king', 'first kings', 'i kings', 'one kings']],
  ['2 Kings', '2 Kings', '2Kgs', '2KI', false, ['2 kgs', '2kgs', '2 kg', '2 king', 'second kings', 'ii kings', 'two kings']],
  ['1 Chronicles', '1 Chronicles', '1Chr', '1CH', false, ['1 chr', '1ch', '1 chron', 'first chronicles', 'i chronicles', 'one chronicles']],
  ['2 Chronicles', '2 Chronicles', '2Chr', '2CH', false, ['2 chr', '2ch', '2 chron', 'second chronicles', 'ii chronicles', 'two chronicles']],
  ['Ezra', 'Ezra', 'Ezra', 'EZR', false, ['ezr']],
  ['Nehemiah', 'Nehemiah', 'Neh', 'NEH', false, ['neh']],
  ['Esther', 'Esther', 'Esth', 'EST', false, ['est', 'esth']],
  ['Job', 'Job', 'Job', 'JOB', true, []],
  ['Psalms', 'Psalm', 'Ps', 'PSA', false, ['psalm', 'ps', 'psa']],
  ['Proverbs', 'Proverbs', 'Prov', 'PRO', false, ['prov', 'pro', 'prv', 'pr']],
  ['Ecclesiastes', 'Ecclesiastes', 'Eccl', 'ECC', false, ['ecc', 'eccl', 'eccles']],
  ['Song of Solomon', 'Song of Solomon', 'Song', 'SNG', true, ['song of songs', 'song of sol', 'song', 'canticles', 'canticle', 'sos']],
  ['Isaiah', 'Isaiah', 'Isa', 'ISA', false, ['isa', 'is']],
  ['Jeremiah', 'Jeremiah', 'Jer', 'JER', false, ['jer']],
  ['Lamentations', 'Lamentations', 'Lam', 'LAM', false, ['lam']],
  ['Ezekiel', 'Ezekiel', 'Ezek', 'EZK', false, ['ezek', 'eze', 'ezk']],
  ['Daniel', 'Daniel', 'Dan', 'DAN', false, ['dan', 'dn']],
  ['Hosea', 'Hosea', 'Hos', 'HOS', false, ['hos']],
  ['Joel', 'Joel', 'Joel', 'JOL', false, []],
  ['Amos', 'Amos', 'Amos', 'AMO', false, []],
  ['Obadiah', 'Obadiah', 'Obad', 'OBA', false, ['obad', 'ob']],
  ['Jonah', 'Jonah', 'Jonah', 'JON', false, ['jon']],
  ['Micah', 'Micah', 'Mic', 'MIC', false, ['mic']],
  ['Nahum', 'Nahum', 'Nah', 'NAM', false, ['nah']],
  ['Habakkuk', 'Habakkuk', 'Hab', 'HAB', false, ['hab']],
  ['Zephaniah', 'Zephaniah', 'Zeph', 'ZEP', false, ['zeph', 'zep']],
  ['Haggai', 'Haggai', 'Hag', 'HAG', false, ['hag']],
  ['Zechariah', 'Zechariah', 'Zech', 'ZEC', false, ['zech', 'zec']],
  ['Malachi', 'Malachi', 'Mal', 'MAL', false, ['mal']],
  ['Matthew', 'Matthew', 'Matt', 'MAT', false, ['matt', 'mat', 'mt']],
  ['Mark', 'Mark', 'Mark', 'MRK', true, ['mrk', 'mk']],
  ['Luke', 'Luke', 'Luke', 'LUK', false, ['lk', 'luk']],
  ['John', 'John', 'John', 'JHN', true, ['jn', 'jhn']],
  ['Acts', 'Acts', 'Acts', 'ACT', true, ['act', 'acts of the apostles']],
  ['Romans', 'Romans', 'Rom', 'ROM', false, ['rom', 'rm']],
  ['1 Corinthians', '1 Corinthians', '1Cor', '1CO', false, ['1 cor', '1cor', '1 co', 'first corinthians', 'i corinthians', 'one corinthians']],
  ['2 Corinthians', '2 Corinthians', '2Cor', '2CO', false, ['2 cor', '2cor', '2 co', 'second corinthians', 'ii corinthians', 'two corinthians']],
  ['Galatians', 'Galatians', 'Gal', 'GAL', false, ['gal']],
  ['Ephesians', 'Ephesians', 'Eph', 'EPH', false, ['eph', 'ephes']],
  ['Philippians', 'Philippians', 'Phil', 'PHP', false, ['phil', 'php']],
  ['Colossians', 'Colossians', 'Col', 'COL', false, ['col', 'coloss']],
  ['1 Thessalonians', '1 Thessalonians', '1Thess', '1TH', false, ['1 thess', '1thess', '1 th', '1th', 'first thessalonians', 'i thessalonians', 'one thessalonians']],
  ['2 Thessalonians', '2 Thessalonians', '2Thess', '2TH', false, ['2 thess', '2thess', '2 th', '2th', 'second thessalonians', 'ii thessalonians', 'two thessalonians']],
  ['1 Timothy', '1 Timothy', '1Tim', '1TI', false, ['1 tim', '1tim', '1 ti', '1ti', 'first timothy', 'i timothy', 'one timothy']],
  ['2 Timothy', '2 Timothy', '2Tim', '2TI', false, ['2 tim', '2tim', '2 ti', '2ti', 'second timothy', 'ii timothy', 'two timothy']],
  ['Titus', 'Titus', 'Titus', 'TIT', false, ['tit']],
  ['Philemon', 'Philemon', 'Phlm', 'PHM', false, ['philem', 'philm', 'phlm', 'phm']],
  ['Hebrews', 'Hebrews', 'Heb', 'HEB', false, ['heb']],
  ['James', 'James', 'Jas', 'JAS', false, ['jas', 'jam']],
  ['1 Peter', '1 Peter', '1Pet', '1PE', false, ['1 pet', '1pet', '1 pe', '1pe', 'first peter', 'i peter', 'one peter']],
  ['2 Peter', '2 Peter', '2Pet', '2PE', false, ['2 pet', '2pet', '2 pe', '2pe', 'second peter', 'ii peter', 'two peter']],
  ['1 John', '1 John', '1John', '1JN', false, ['1 jn', '1jn', 'first john', 'i john', 'one john']],
  ['2 John', '2 John', '2John', '2JN', false, ['2 jn', '2jn', 'second john', 'ii john', 'two john']],
  ['3 John', '3 John', '3John', '3JN', false, ['3 jn', '3jn', 'third john', 'iii john', 'three john']],
  ['Jude', 'Jude', 'Jude', 'JUD', false, ['jud']],
  ['Revelation', 'Revelation', 'Rev', 'REV', false, ['rev', 'revelations', 'apocalypse', 'revelation of john', 'apocalypse of john']],
];

export function aliasToTokens(alias: string): string[] {
  return alias
    .toLowerCase()
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export const BOOKS: BookMeta[] = [];
export const BOOK_ALIAS_INDEX = new Map<string, AliasEntry[]>();
export const FUZZY_BOOKS: Array<{ token: string; bookId: number }> = [];

for (let idx = 0; idx < RAW.length; idx++) {
  const [name, display, abbrev, usfm, nameLike, extras] = RAW[idx];
  const id = idx + 1;
  const aliasSet = new Set<string>();
  const all = [name, display, abbrev, ...extras];
  for (const a of all) {
    const tokens = aliasToTokens(a);
    if (tokens.length) aliasSet.add(tokens.join(' '));
  }
  const aliases = [...aliasSet];

  BOOKS.push({ id, name, display, abbrev, usfm, nameLike, aliases });

  for (const alias of aliases) {
    const tokens = alias.split(' ');
    const first = tokens[0];
    const entry: AliasEntry = { tokens, bookId: id, fuzzyCandidate: tokens.length === 1 && tokens[0].length >= 6 };
    const list = BOOK_ALIAS_INDEX.get(first) ?? [];
    if (!list.some(e => e.tokens.join(' ') === alias)) list.push(entry);
    BOOK_ALIAS_INDEX.set(first, list);
    if (entry.fuzzyCandidate) FUZZY_BOOKS.push({ token: tokens[0], bookId: id });
  }
}

// Longest aliases first so "1 John" wins over "John", "song of songs" over "song".
for (const list of BOOK_ALIAS_INDEX.values()) {
  list.sort((a, b) => b.tokens.length - a.tokens.length);
}
FUZZY_BOOKS.sort((a, b) => b.token.length - a.token.length);

export function getBook(id: number): BookMeta {
  return BOOKS[id - 1];
}
