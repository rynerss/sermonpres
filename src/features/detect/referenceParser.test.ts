import { describe, it, expect } from 'vitest';
import { parseReferences } from './referenceParser';
import { formatReference } from '../bible/reference';

function first(text: string): string | null {
  const refs = parseReferences(text);
  return refs[0] ? formatReference(refs[0].ref) : null;
}

function all(text: string): string[] {
  return parseReferences(text).map(r => formatReference(r.ref));
}

describe('spoken reference parser — positive cases', () => {
  const cases: Array<[string, string]> = [
    // Genesis 1:1 in many phrasings
    ['Genesis 1:1', 'Genesis 1:1'],
    ['Genesis 1 verse 1', 'Genesis 1:1'],
    ['Genesis 1 1', 'Genesis 1:1'],
    ['Genesis one one', 'Genesis 1:1'],
    ['Genesis one verse one', 'Genesis 1:1'],
    ['Genesis chapter 1 verse 1', 'Genesis 1:1'],
    ['Genesis chapter one verse one', 'Genesis 1:1'],
    ['book of Genesis chapter 1 verse 1', 'Genesis 1:1'],
    ['book of Genesis 1:1', 'Genesis 1:1'],
    ['book of genesis one one', 'Genesis 1:1'],
    ['turn with me to Genesis chapter 1 verse 1.', 'Genesis 1:1'],
    ['Genesis chapter one, verse one', 'Genesis 1:1'],

    // John 3:16
    ['John 3:16', 'John 3:16'],
    ['John three sixteen', 'John 3:16'],
    ['John three, sixteen', 'John 3:16'],
    ['John chapter 3 verse 16', 'John 3:16'],
    ['the gospel of John chapter 3 verse 16', 'John 3:16'],
    ['John 3 16', 'John 3:16'],

    // Romans
    ['Romans 8:28', 'Romans 8:28'],
    ['Romans chapter 8 verse 28', 'Romans 8:28'],
    ['Romans eight twenty-eight', 'Romans 8:28'],
    ['Romans chapter eight verses twenty-eight to thirty', 'Romans 8:28-30'],
    ['Romans chapter 8 verses 28 through 30', 'Romans 8:28-30'],

    // Numbered books
    ['First Corinthians thirteen four through seven', '1 Corinthians 13:4-7'],
    ['1 Corinthians 13:4-7', '1 Corinthians 13:4-7'],
    ['1corinthians 13 4', '1 Corinthians 13:4'],
    ['one corinthians thirteen four', '1 Corinthians 13:4'],
    ['I Corinthians thirteen four', '1 Corinthians 13:4'],
    ['second Corinthians chapter five verse seventeen', '2 Corinthians 5:17'],
    ['2 Timothy one seven', '2 Timothy 1:7'],
    ['First John four eight', '1 John 4:8'],
    ['Third John 1:4', '3 John 1:4'],
    ['1 John 4:8', '1 John 4:8'],
    ['I John four eight', '1 John 4:8'],

    // Whole chapters and Psalm forms
    ['the twenty-third Psalm', 'Psalm 23'],
    ['the 23rd Psalm', 'Psalm 23'],
    ['Psalm twenty-three', 'Psalm 23'],
    ['Psalm 23', 'Psalm 23'],
    ['Psalm twenty three', 'Psalm 23'],
    ['Psalm 119:105', 'Psalm 119:105'],
    ['Psalm one hundred nineteen one hundred five', 'Psalm 119:105'],
    ['Psalm 23:1-3', 'Psalm 23:1-3'],
    ['Psalm twenty three one', 'Psalm 23:1'],
    ['John chapter 3', 'John 3'],

    // Chapter and verse ranges
    ['Genesis chapters 1 and 2', 'Genesis 1-2'],
    ['Genesis 1-3', 'Genesis 1-3'],
    ['Genesis chapter 1 through 3', 'Genesis 1-3'],
    ['Ephesians chapter two verses eight and nine', 'Ephesians 2:8-9'],

    // Reversed "verse X of Book chapter Y"
    ['verse 16 of John chapter 3', 'John 3:16'],
    ['verse sixteen of John chapter three', 'John 3:16'],

    // Other books and tricky names
    ['Song of Songs chapter 2 verse 1', 'Song of Solomon 2:1'],
    ['Song of Solomon 2:1', 'Song of Solomon 2:1'],
    ['Revelations twenty-one four', 'Revelation 21:4'],
    ['Revelation 21:4', 'Revelation 21:4'],
    ['Philippians 4:13', 'Philippians 4:13'],
    ['Philippians four thirteen', 'Philippians 4:13'],
    ['phillipians four thirteen', 'Philippians 4:13'],
    ['Jude 1:3', 'Jude 1:3'],
    ['Jude chapter 1 verse 3', 'Jude 1:3'],
    ['Hebrews 11:1', 'Hebrews 11:1'],
    ['Isaiah 40:31', 'Isaiah 40:31'],
    ['Matthew 6:33', 'Matthew 6:33'],
    ['Matthew chapter five verse forty four', 'Matthew 5:44'],
    ['Proverbs 3:5-6', 'Proverbs 3:5-6'],
    ['Jeremiah 29:11', 'Jeremiah 29:11'],
    ['Lamentations 3:22-23', 'Lamentations 3:22-23'],
    ['Ecclesiastes 3:1', 'Ecclesiastes 3:1'],
    ['Obadiah 1:3', 'Obadiah 1:3'],
    ['Philemon 1:6', 'Philemon 1:6'],
    ['Habakkuk 2:4', 'Habakkuk 2:4'],
    ['Luke 2 1', 'Luke 2:1'],
    ['Mark chapter 2 verse 1', 'Mark 2:1'],
    ['the book of Mark chapter 2', 'Mark 2'],
    ['Acts 2:38', 'Acts 2:38'],
    ['turn to Acts chapter 2 verse 38', 'Acts 2:38'],
    ['Job chapter 3 verse 2', 'Job 3:2'],
    ['job 3:2', 'Job 3:2'],
    ['Numbers chapter 14 verse 18', 'Numbers 14:18'],
    ['Judges chapter 6 verse 12', 'Judges 6:12'],
  ];

  for (const [input, expected] of cases) {
    it(`"${input}" -> ${expected}`, () => {
      expect(first(input)).toBe(expected);
    });
  }
});

describe('spoken reference parser — multiple references', () => {
  it('finds two references in one sentence', () => {
    expect(all('Turn to Genesis 1:1 and then John 3:16')).toEqual(['Genesis 1:1', 'John 3:16']);
  });

  it('finds references separated by "and"', () => {
    expect(all('Read Romans chapter 8 verse 28 and Ephesians chapter 2 verse 8')).toEqual([
      'Romans 8:28',
      'Ephesians 2:8',
    ]);
  });

  it('does not duplicate when overlapping aliases exist', () => {
    expect(all('1 John 4:8')).toEqual(['1 John 4:8']);
    expect(all('Song of Songs chapter 2 verse 1')).toEqual(['Song of Solomon 2:1']);
  });
});

describe('spoken reference parser — false positives and invalid references', () => {
  const negatives = [
    'mark my words',
    'let me tell you about Job',
    'the numbers are in',
    'the judges said',
    'he acts like that',
    'turn with me to the book of John',
    'Genesis 1:32',
    'Psalm 151',
    'John 3:99',
    'Psalm 23:7',
    'the first shall be last',
    'one of you',
    'read page 3 16',
    'John said one thing',
    'Judges 5 people',
    'Mark 5 people',
    'a song of praise',
    'please turn to hymn 3 16',
    'Mark my words chapter 2 of my story',
    'I have one thing to say',
  ];

  for (const input of negatives) {
    it(`rejects "${input}"`, () => {
      expect(parseReferences(input)).toEqual([]);
    });
  }
});

describe('confidence and ordering', () => {
  it('gives explicit cues higher confidence', () => {
    const plain = parseReferences('Genesis 1:1')[0];
    const cued = parseReferences('book of Genesis chapter 1 verse 1')[0];
    expect(cued.confidence).toBeGreaterThanOrEqual(plain.confidence);
    expect(plain.confidence).toBeGreaterThan(0.8);
  });

  it('orders multiple references by appearance', () => {
    const refs = parseReferences('John 3:16 ... Genesis 1:1');
    expect(refs.map(r => formatReference(r.ref))).toEqual(['John 3:16', 'Genesis 1:1']);
  });
});
