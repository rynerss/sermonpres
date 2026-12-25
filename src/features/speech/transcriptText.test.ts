import { describe, it, expect } from 'vitest';
import { dedupeOverlap } from './transcriptText';

describe('dedupeOverlap', () => {
  it('removes words repeated at the chunk boundary', () => {
    expect(dedupeOverlap('turn to John chapter', 'John chapter 3 verse 16')).toBe('3 verse 16');
  });

  it('ignores case and punctuation when matching the overlap', () => {
    expect(dedupeOverlap('please read Romans 8:28,', 'romans 8:28 says we know')).toBe('says we know');
    expect(dedupeOverlap('the grace of', 'of God')).toBe('God');
  });

  it('returns the next text unchanged when there is no overlap', () => {
    expect(dedupeOverlap('turn to John chapter 3', 'verse 16 says')).toBe('verse 16 says');
    expect(dedupeOverlap('', 'Genesis 1:1')).toBe('Genesis 1:1');
  });

  it('returns an empty string when the whole next chunk repeats the previous text', () => {
    expect(dedupeOverlap('John 3:16', 'John 3:16')).toBe('');
    expect(dedupeOverlap('for God so loved the world', 'loved the world')).toBe('');
  });

  it('returns an empty string for blank next text', () => {
    expect(dedupeOverlap('John 3:16', '   ')).toBe('');
  });
});
