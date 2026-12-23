// Verifies bundled Bible JSON files against the canonical KJV chapter/verse
// positions (66 books, 1,189 chapters, 31,102 verses). A few translations
// (e.g. WEB) legitimately omit verses that are absent from older manuscripts;
// those must be present as empty-string placeholders so verse numbers stay
// aligned.
//
// Usage: node scripts/verify-bible.mjs [files...]
import { readFileSync } from 'node:fs';

const CANON = [
  ['Genesis', 50, 1533], ['Exodus', 40, 1213], ['Leviticus', 27, 859], ['Numbers', 36, 1288],
  ['Deuteronomy', 34, 959], ['Joshua', 24, 658], ['Judges', 21, 618], ['Ruth', 4, 85],
  ['1 Samuel', 31, 810], ['2 Samuel', 24, 695], ['1 Kings', 22, 816], ['2 Kings', 25, 719],
  ['1 Chronicles', 29, 942], ['2 Chronicles', 36, 822], ['Ezra', 10, 280], ['Nehemiah', 13, 406],
  ['Esther', 10, 167], ['Job', 42, 1070], ['Psalms', 150, 2461], ['Proverbs', 31, 915],
  ['Ecclesiastes', 12, 222], ['Song of Solomon', 8, 117], ['Isaiah', 66, 1292], ['Jeremiah', 52, 1364],
  ['Lamentations', 5, 154], ['Ezekiel', 48, 1273], ['Daniel', 12, 357], ['Hosea', 14, 197],
  ['Joel', 3, 73], ['Amos', 9, 146], ['Obadiah', 1, 21], ['Jonah', 4, 48], ['Micah', 7, 105],
  ['Nahum', 3, 47], ['Habakkuk', 3, 56], ['Zephaniah', 3, 53], ['Haggai', 2, 38], ['Zechariah', 14, 211],
  ['Malachi', 4, 55], ['Matthew', 28, 1071], ['Mark', 16, 678], ['Luke', 24, 1151], ['John', 21, 879],
  ['Acts', 28, 1007], ['Romans', 16, 433], ['1 Corinthians', 16, 437], ['2 Corinthians', 13, 257],
  ['Galatians', 6, 149], ['Ephesians', 6, 155], ['Philippians', 4, 104], ['Colossians', 4, 95],
  ['1 Thessalonians', 5, 89], ['2 Thessalonians', 3, 47], ['1 Timothy', 6, 113], ['2 Timothy', 4, 83],
  ['Titus', 3, 46], ['Philemon', 1, 25], ['Hebrews', 13, 303], ['James', 5, 108],
  ['1 Peter', 5, 105], ['2 Peter', 3, 61], ['1 John', 5, 105], ['2 John', 1, 13],
  ['3 John', 1, 14], ['Jude', 1, 25], ['Revelation', 22, 404],
];

const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['public/bibles/kjv.json', 'public/bibles/web.json'];

let anyFailed = false;

for (const file of files) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const books = Array.isArray(data) ? data : data.books;
  const problems = [];
  const omissions = [];
  let totalVerses = 0;
  let totalChapters = 0;
  let emptyVerses = 0;

  if (books.length !== 66) problems.push(`Expected 66 books, found ${books.length}`);

  books.forEach((book, i) => {
    const [name, expChapters, expVerses] = CANON[i] ?? ['?', 0, 0];
    const chapters = book.chapters ?? [];
    const verses = chapters.reduce((n, ch) => n + (Array.isArray(ch) ? ch.length : 0), 0);
    totalChapters += chapters.length;
    totalVerses += verses;
    chapters.forEach((ch, ci) => {
      if (!Array.isArray(ch)) return;
      ch.forEach((v, vi) => {
        if (typeof v !== 'string' || v.trim() === '') {
          emptyVerses++;
          omissions.push(`${name} ${ci + 1}:${vi + 1}`);
        }
      });
    });
    if (chapters.length !== expChapters) problems.push(`${name}: ${chapters.length} chapters (expected ${expChapters})`);
    if (verses !== expVerses) problems.push(`${name}: ${verses} verse slots (expected ${expVerses})`);
  });

  console.log(`\nFile: ${file}`);
  console.log(`  Books:      ${books.length} / 66`);
  console.log(`  Chapters:   ${totalChapters} / 1189`);
  console.log(`  Verses:     ${totalVerses} / 31102 positions`);
  console.log(`  First/last: ${books[0]?.name} … ${books[65]?.name}`);
  console.log(`  Omitted verse slots (empty, numbered): ${emptyVerses}${omissions.length ? ` — ${omissions.join('; ')}` : ''}`);
  if (problems.length) {
    anyFailed = true;
    console.log('  PROBLEMS:');
    for (const p of problems) console.log('   - ' + p);
  } else {
    console.log('  OK: all 66 books, 1,189 chapters and 31,102 verse positions are present and aligned.');
  }
}

if (anyFailed) process.exit(1);
