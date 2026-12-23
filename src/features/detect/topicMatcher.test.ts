import { describe, it, expect } from 'vitest';
import { formatReference, isValidReference } from '../bible/reference';
import { primaryReference, suggestTopics, TOPICS } from './topicMatcher';

describe('topic definitions', () => {
  it('every topic reference is a valid canonical reference', () => {
    for (const topic of TOPICS) {
      expect(topic.references.length, `${topic.topic} has references`).toBeGreaterThan(0);
      for (const ref of topic.references) {
        expect(isValidReference(ref), `${topic.topic}: ${formatReference(ref)}`).toBe(true);
      }
    }
  });

  it('topics have unique names', () => {
    const names = TOPICS.map(t => t.topic);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('suggestTopics', () => {
  it('detects grace from a sermon sentence', () => {
    const s = suggestTopics('By grace you have been saved through faith, and this is a gift of God');
    expect(s.length).toBeGreaterThan(0);
    expect(s[0].topic).toBe('grace');
    expect(primaryReference(s[0])).not.toBeNull();
  });

  it('detects love from "God so loved the world"', () => {
    const s = suggestTopics('God so loved the world that he gave his only son');
    expect(s[0].topic).toBe('love');
  });

  it('matches inflected forms like praying and forgiven', () => {
    expect(suggestTopics('keep praying without ceasing').some(s => s.topic === 'prayer')).toBe(true);
    expect(suggestTopics('you are forgiven and set free').some(s => s.topic === 'forgiveness')).toBe(true);
  });

  it('returns nothing for ordinary filler speech', () => {
    expect(suggestTopics('hello everyone how are you today it is good to see you')).toEqual([]);
    expect(suggestTopics('')).toEqual([]);
  });
});
