import type { DetectedReference } from './referenceParser';

/**
 * Orders detected references so the most confident one comes first and, on a
 * tie, the most recently spoken one wins. A sliding transcript window contains
 * older references too, so a newly spoken reference must not be hidden behind
 * an older one at the same confidence.
 */
export function rankReferenceCandidates(
  refs: DetectedReference[],
  minConfidence = 0.6,
): DetectedReference[] {
  return refs
    .filter(r => r.confidence >= minConfidence)
    .sort((a, b) => b.confidence - a.confidence || b.index - a.index);
}

/**
 * Tries each ranked reference until `emit` accepts one (for example, because
 * it isn't on cooldown). Returns true when at least one qualifying reference
 * was present, so callers can skip topic matching even if every reference was
 * on cooldown.
 */
export function tryEmitBestReference(
  refs: DetectedReference[],
  emit: (candidate: DetectedReference) => boolean,
  minConfidence = 0.6,
): boolean {
  const candidates = rankReferenceCandidates(refs, minConfidence);
  if (candidates.length === 0) return false;
  for (const candidate of candidates) {
    if (emit(candidate)) return true;
  }
  return true;
}
