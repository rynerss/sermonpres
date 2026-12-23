import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { idbDeleteTranslation } from './features/bible/db';
import { resolvePassage } from './features/bible/resolver';
import type { Passage, Reference, TranslationMeta } from './features/bible/types';

const META_KEY = 'sermonpres.translationsMeta.v1';
const ACTIVE_KEY = 'sermonpres.activeTranslation.v1';
const HISTORY_KEY = 'sermonpres.history.v1';

export const BUNDLED_TRANSLATIONS: TranslationMeta[] = [
  { id: 'kjv', name: 'King James Version', abbrev: 'KJV', language: 'English', source: 'bundled', verseCount: 31102, notes: '66 books' },
  { id: 'web', name: 'World English Bible', abbrev: 'WEB', language: 'English', source: 'bundled', verseCount: 31098, notes: '66 books' },
];

export interface HistoryEntry {
  id: string;
  timestamp: number;
  ref: Reference;
  label: string;
  translationId: string;
  translationAbbrev: string;
  source: 'reference' | 'topic';
  topic?: string;
  textPreview: string;
  confidence?: number;
}

interface AppContextValue {
  translations: TranslationMeta[];
  activeTranslation: TranslationMeta;
  setActiveTranslationId: (id: string) => void;
  addCustomTranslation: (meta: TranslationMeta) => void;
  removeCustomTranslation: (id: string) => Promise<void>;
  history: HistoryEntry[];
  addHistory: (entry: HistoryEntry) => void;
  removeHistory: (id: string) => void;
  clearHistory: () => void;
  resolve: (ref: Reference, meta?: TranslationMeta) => Promise<Passage>;
  /** Resolves with the active translation, falling back to KJV and reporting why. */
  resolveWithFallback: (ref: Reference) => Promise<{ passage: Passage; notice?: string }>;
}

const AppContext = createContext<AppContextValue | null>(null);

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [customTranslations, setCustomTranslations] = useState<TranslationMeta[]>(() =>
    readJson<TranslationMeta[]>(META_KEY, []),
  );
  const [activeId, setActiveId] = useState<string>(() => localStorage.getItem(ACTIVE_KEY) || 'kjv');
  const [history, setHistory] = useState<HistoryEntry[]>(() => readJson<HistoryEntry[]>(HISTORY_KEY, []));

  const translations = useMemo(
    () => [...BUNDLED_TRANSLATIONS, ...customTranslations.filter(t => !BUNDLED_TRANSLATIONS.some(b => b.id === t.id))],
    [customTranslations],
  );

  const activeTranslation = useMemo(
    () => translations.find(t => t.id === activeId) ?? translations[0],
    [translations, activeId],
  );

  useEffect(() => {
    localStorage.setItem(META_KEY, JSON.stringify(customTranslations));
  }, [customTranslations]);

  useEffect(() => {
    localStorage.setItem(ACTIVE_KEY, activeTranslation.id);
  }, [activeTranslation.id]);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 150)));
    } catch (err) {
      console.warn('Could not persist history:', err);
    }
  }, [history]);

  const setActiveTranslationId = useCallback((id: string) => setActiveId(id), []);

  const addCustomTranslation = useCallback((meta: TranslationMeta) => {
    setCustomTranslations(prev => [...prev.filter(t => t.id !== meta.id), meta]);
  }, []);

  const removeCustomTranslation = useCallback(async (id: string) => {
    const target = customTranslations.find(t => t.id === id);
    setCustomTranslations(prev => prev.filter(t => t.id !== id));
    setActiveId(prev => (prev === id ? 'kjv' : prev));
    if (target && target.source === 'imported') {
      try {
        await idbDeleteTranslation(id);
      } catch (err) {
        console.warn('Could not delete stored translation:', err);
      }
    }
  }, [customTranslations]);

  const addHistory = useCallback((entry: HistoryEntry) => {
    setHistory(prev => [entry, ...prev].slice(0, 150));
  }, []);

  const removeHistory = useCallback((id: string) => {
    setHistory(prev => prev.filter(e => e.id !== id));
  }, []);

  const clearHistory = useCallback(() => setHistory([]), []);

  const resolve = useCallback(
    (ref: Reference, meta?: TranslationMeta) => {
      const target = meta ?? activeTranslation;
      return resolvePassage(target, ref);
    },
    [activeTranslation],
  );

  const resolveWithFallback = useCallback(
    async (ref: Reference): Promise<{ passage: Passage; notice?: string }> => {
      try {
        const passage = await resolvePassage(activeTranslation, ref);
        return { passage };
      } catch (err) {
        if (activeTranslation.id === 'kjv') throw err;
        const fallbackMeta = BUNDLED_TRANSLATIONS[0];
        const passage = await resolvePassage(fallbackMeta, ref);
        const reason = err instanceof Error ? err.message : 'unavailable';
        return {
          passage,
          notice: `${activeTranslation.abbrev} unavailable (${reason}) — showing ${fallbackMeta.abbrev}.`,
        };
      }
    },
    [activeTranslation],
  );

  const value: AppContextValue = {
    translations,
    activeTranslation,
    setActiveTranslationId,
    addCustomTranslation,
    removeCustomTranslation,
    history,
    addHistory,
    removeHistory,
    clearHistory,
    resolve,
    resolveWithFallback,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside <AppProvider>');
  return ctx;
}
