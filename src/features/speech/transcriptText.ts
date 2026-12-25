function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '');
}

/**
 * Removes words at the start of `next` that repeat the end of `previous`.
 * Used after overlapping audio chunks so the transcript doesn't stutter across
 * chunk boundaries (e.g. previous "…turn to John chapter" + next "John chapter
 * 3 verse 16" → "3 verse 16").
 */
export function dedupeOverlap(previous: string, next: string): string {
  const nextTrimmed = next.trim();
  if (!nextTrimmed) return '';
  const prevWords = previous.trim().split(/\s+/).filter(Boolean);
  if (prevWords.length === 0) return nextTrimmed;

  const nextWords = nextTrimmed.split(/\s+/).filter(Boolean);
  const maxOverlap = Math.min(prevWords.length, nextWords.length, 16);
  let overlap = 0;

  for (let k = maxOverlap; k >= 1; k--) {
    let matches = true;
    for (let i = 0; i < k; i++) {
      const prevWord = normalizeWord(prevWords[prevWords.length - k + i]);
      const nextWord = normalizeWord(nextWords[i]);
      if (!prevWord || prevWord !== nextWord) {
        matches = false;
        break;
      }
    }
    if (matches) {
      overlap = k;
      break;
    }
  }

  if (overlap === 0) return nextTrimmed;
  return nextWords.slice(overlap).join(' ').trim();
}
