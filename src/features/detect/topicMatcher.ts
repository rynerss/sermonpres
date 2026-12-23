import { formatReference, isValidReference } from '../bible/reference';
import type { Reference } from '../bible/types';

export interface TopicSuggestion {
  topic: string;
  label: string;
  score: number;
  matched: string[];
  references: Reference[];
}

function r(bookId: number, chapter: number, verseStart?: number, verseEnd?: number): Reference {
  return {
    bookId,
    chapterStart: chapter,
    chapterEnd: chapter,
    ...(verseStart !== undefined ? { verseStart } : {}),
    ...(verseEnd !== undefined ? { verseEnd } : {}),
  };
}

interface TopicDef {
  topic: string;
  keywords: string[];
  references: Reference[];
}

// Curated topic -> scripture suggestions for common sermon themes.
export const TOPICS: TopicDef[] = [
  {
    topic: 'grace',
    keywords: ['grace', 'gracious', 'unmerited', 'favor', 'favour', 'undeserved'],
    references: [r(49, 2, 8, 9), r(56, 2, 11), r(47, 12, 9), r(58, 4, 16)],
  },
  {
    topic: 'faith',
    keywords: ['faith', 'believe', 'believing', 'belief', 'trust', 'trusting', 'trusted'],
    references: [r(58, 11, 1), r(45, 10, 17), r(47, 5, 7), r(40, 17, 20)],
  },
  {
    topic: 'love',
    keywords: ['love', 'loved', 'loving', 'loves', 'charity', 'beloved'],
    references: [r(46, 13, 4, 7), r(43, 3, 16), r(62, 4, 8), r(45, 5, 8), r(43, 13, 34, 35)],
  },
  {
    topic: 'hope',
    keywords: ['hope', 'hoping', 'hopeful', 'future'],
    references: [r(24, 29, 11), r(45, 15, 13), r(58, 6, 19), r(45, 8, 24, 25)],
  },
  {
    topic: 'salvation',
    keywords: ['salvation', 'saved', 'savior', 'saviour', 'save', 'saves', 'redeemed', 'redemption'],
    references: [r(43, 3, 16), r(45, 10, 9), r(49, 2, 8, 9), r(44, 4, 12), r(56, 3, 5)],
  },
  {
    topic: 'forgiveness',
    keywords: ['forgive', 'forgiveness', 'forgiven', 'forgiving', 'forgives', 'pardon', 'pardoned'],
    references: [r(49, 4, 32), r(62, 1, 9), r(51, 3, 13), r(40, 6, 14, 15), r(19, 103, 12)],
  },
  {
    topic: 'prayer',
    keywords: ['pray', 'prayer', 'prayers', 'praying', 'supplication', 'intercession'],
    references: [r(50, 4, 6, 7), r(52, 5, 17), r(40, 6, 9, 13), r(59, 5, 16), r(24, 33, 3)],
  },
  {
    topic: 'peace',
    keywords: ['peace', 'anxious', 'anxiety', 'worry', 'worried', 'fear', 'afraid', 'troubled'],
    references: [r(50, 4, 6, 7), r(43, 14, 27), r(23, 41, 10), r(55, 1, 7), r(19, 23, 1, 3)],
  },
  {
    topic: 'strength',
    keywords: ['strength', 'strong', 'weary', 'tired', 'courage', 'courageous', 'weak', 'weakness'],
    references: [r(50, 4, 13), r(23, 40, 31), r(47, 12, 9), r(19, 46, 1), r(6, 1, 9)],
  },
  {
    topic: 'wisdom',
    keywords: ['wisdom', 'wise', 'understanding', 'discernment', 'guidance', 'guide', 'direction'],
    references: [r(20, 3, 5, 6), r(59, 1, 5), r(20, 4, 7), r(19, 119, 105)],
  },
  {
    topic: 'resurrection',
    keywords: ['resurrection', 'risen', 'rose', 'raised', 'tomb', 'eternal life', 'everlasting life'],
    references: [r(46, 15, 20, 22), r(43, 11, 25, 26), r(45, 6, 4), r(40, 28, 5, 6), r(60, 1, 3)],
  },
  {
    topic: 'repentance',
    keywords: ['repent', 'repentance', 'repented', 'confess', 'confession', 'turn'],
    references: [r(44, 3, 19), r(14, 7, 14), r(62, 1, 9), r(19, 51, 10), r(42, 15, 7)],
  },
  {
    topic: 'joy',
    keywords: ['joy', 'joyful', 'rejoice', 'rejoicing', 'happiness', 'happy'],
    references: [r(50, 4, 4), r(16, 8, 10), r(19, 16, 11), r(43, 15, 11), r(45, 15, 13)],
  },
  {
    topic: 'generosity',
    keywords: ['generous', 'generosity', 'giving', 'giver', 'tithe', 'offering', 'cheerful'],
    references: [r(47, 9, 6, 7), r(20, 11, 25), r(42, 6, 38), r(44, 20, 35)],
  },
  {
    topic: 'humility',
    keywords: ['humble', 'humility', 'servant', 'serving', 'serve', 'serves'],
    references: [r(50, 2, 3, 4), r(41, 10, 45), r(59, 4, 6), r(60, 5, 6)],
  },
  {
    topic: 'comfort',
    keywords: ['comfort', 'comforted', 'comforting', 'grief', 'grieving', 'mourn', 'mourning', 'sorrow', 'loss'],
    references: [r(47, 1, 3, 4), r(40, 5, 4), r(19, 34, 18), r(66, 21, 4)],
  },
  {
    topic: 'healing',
    keywords: ['heal', 'healing', 'healed', 'heals', 'sick', 'sickness', 'disease', 'illness'],
    references: [r(23, 53, 5), r(19, 103, 2, 3), r(59, 5, 15, 16), r(24, 30, 17)],
  },
  {
    topic: 'mission',
    keywords: ['gospel', 'evangelism', 'mission', 'missions', 'missionary', 'witness', 'witnessing', 'disciples', 'disciple'],
    references: [r(40, 28, 19, 20), r(41, 16, 15), r(44, 1, 8), r(45, 1, 16)],
  },
  {
    topic: 'scripture',
    keywords: ['scripture', 'scriptures', 'bible', 'inspired', 'teaching', 'doctrine'],
    references: [r(55, 3, 16, 17), r(58, 4, 12), r(19, 119, 105), r(6, 1, 8)],
  },
  {
    topic: 'temptation',
    keywords: ['temptation', 'tempted', 'tempting', 'sinned', 'sinning', 'sinful', 'sins'],
    references: [r(46, 10, 13), r(59, 1, 12, 15), r(58, 4, 15), r(45, 3, 23), r(62, 1, 9)],
  },
];

/** Splits text into lowercase word tokens. */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function tokenMatchesKeyword(token: string, kw: string): boolean {
  if (token === kw) return true;
  if (kw.length >= 4 && token.startsWith(kw)) return true;
  if (token.length >= 4 && kw.startsWith(token)) return true;
  return false;
}

/** Finds topics mentioned in a window of transcript text, ranked by score. */
export function suggestTopics(text: string): TopicSuggestion[] {
  const tokens = words(text);
  if (!tokens.length) return [];
  const results: TopicSuggestion[] = [];

  for (const def of TOPICS) {
    const matched: string[] = [];
    const hitTokens = new Set<number>();
    for (const kw of def.keywords) {
      let kwHit = false;
      tokens.forEach((tok, idx) => {
        if (tokenMatchesKeyword(tok, kw)) {
          kwHit = true;
          hitTokens.add(idx);
        }
      });
      if (kwHit) matched.push(kw);
    }
    if (hitTokens.size > 0) {
      const firstHit = Math.min(...hitTokens);
      results.push({
        topic: def.topic,
        label: def.topic.charAt(0).toUpperCase() + def.topic.slice(1),
        score: hitTokens.size,
        matched,
        references: def.references,
      });
      // Keep earliest mention to break score ties (first theme named wins).
      (results[results.length - 1] as TopicSuggestion & { _first?: number })._first = firstHit;
    }
  }

  return results.sort((a, b) => {
    const fa = (a as TopicSuggestion & { _first?: number })._first ?? 0;
    const fb = (b as TopicSuggestion & { _first?: number })._first ?? 0;
    return b.score - a.score || fa - fb || a.topic.localeCompare(b.topic);
  });
}

/** The primary reference for a topic suggestion, guaranteed to be valid. */
export function primaryReference(suggestion: TopicSuggestion): Reference | null {
  return suggestion.references.find(isValidReference) ?? null;
}

export function describeSuggestion(suggestion: TopicSuggestion): string {
  const ref = primaryReference(suggestion);
  return ref ? formatReference(ref) : '';
}
