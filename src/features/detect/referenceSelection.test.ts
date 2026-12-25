import { describe, it, expect } from 'vitest';
import { parseReferences } from './referenceParser';
import { formatReference } from '../bible/reference';
import { rankReferenceCandidates, tryEmitBestReference } from './referenceSelection';

const labels = (refs: ReturnType<typeof parseReferences>) => refs.map(r => formatReference(r.ref));

describe('rankReferenceCandidates', () => {
  it('puts a newly spoken reference ahead of an older one at the same confidence', () => {
    const refs = parseReferences(
      'Turn with me to John chapter 3 verse 16. And then Romans chapter 8 verse 28.',
    );
    expect(labels(rankReferenceCandidates(refs))).toEqual(['Romans 8:28', 'John 3:16']);
  });

  it('prefers higher confidence over recency and drops weak matches', () => {
    const refs = parseReferences('John chapter 3 verse 16 and Romans chapter 8 verse 28');
    const boosted = refs.map((r, i) => ({ ...r, confidence: i === 0 ? 0.95 : 0.85 }));
    expect(labels(rankReferenceCandidates(boosted))).toEqual(['John 3:16', 'Romans 8:28']);
    expect(rankReferenceCandidates(refs, 0.99)).toEqual([]);
  });
});

describe('tryEmitBestReference', () => {
  it('falls through to the next reference when the newest is on cooldown', () => {
    const refs = parseReferences(
      'Turn with me to John chapter 3 verse 16. And then Romans chapter 8 verse 28.',
    );
    const emitted: string[] = [];
    const onCooldown = new Set(['Romans 8:28']);
    const hadReference = tryEmitBestReference(refs, candidate => {
      const key = formatReference(candidate.ref);
      if (onCooldown.has(key)) return false;
      emitted.push(key);
      return true;
    });

    expect(hadReference).toBe(true);
    expect(emitted).toEqual(['John 3:16']);
  });

  it('reports that a reference was present when all candidates are on cooldown', () => {
    const refs = parseReferences('John 3:16 and Romans 8:28');
    const emitted: string[] = [];
    const hadReference = tryEmitBestReference(refs, candidate => {
      emitted.push(formatReference(candidate.ref));
      return false;
    });
    expect(hadReference).toBe(true);
    expect(emitted).toEqual(['Romans 8:28', 'John 3:16']);
  });

  it('returns false when no reference clears the confidence threshold', () => {
    const refs = parseReferences('John 3:16').map(r => ({ ...r, confidence: 0.2 }));
    let called = false;
    expect(
      tryEmitBestReference(refs, () => {
        called = true;
        return true;
      }),
    ).toBe(false);
    expect(called).toBe(false);
  });
});
