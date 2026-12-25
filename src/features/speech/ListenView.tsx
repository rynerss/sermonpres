import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import TopBar from '../../components/TopBar';
import { useApp, type HistoryEntry } from '../../store';
import { formatReference, referenceKey } from '../bible/reference';
import type { Reference, Verse } from '../bible/types';
import { parseReferences, type DetectedReference } from '../detect/referenceParser';
import { tryEmitBestReference } from '../detect/referenceSelection';
import { primaryReference, suggestTopics } from '../detect/topicMatcher';
import { useVoskRecognition } from './useVoskRecognition';
import { useGroqRecognition } from './useGroqRecognition';
import {
  useWhisperLocalRecognition,
  WHISPER_LOCAL_UNSUPPORTED_MESSAGE,
} from './useWhisperLocalRecognition';
import { groqModelLabel, loadGroqConfig } from './groqConfig';
import {
  GROQ_ENGINE,
  VOSK_ENGINE,
  WHISPER_ENGINE,
  loadSpeechEngine,
  saveSpeechEngine,
  type SpeechEngine,
} from './speechEngines';
import {
  formatWhisperSize,
  loadWhisperModel,
  whisperModelLabel,
  whisperModelSizeBytes,
  type WhisperBackend,
  type WhisperLocalModelId,
} from './whisperLocalConfig';
import { getWhisperCacheStatus, syncWhisperReadyHints } from './whisperLocalModels';
import { detectWhisperBackend, whisperBackendLabel } from './whisperLocalRuntime';
import MicCheck from './MicCheck';

export interface DisplayedVerse {
  id: string;
  ref: Reference;
  label: string;
  translationAbbrev: string;
  verses: Verse[];
  source: 'reference' | 'topic';
  topic?: string;
  notice?: string;
  timestamp: number;
}

const COOLDOWN_MS = 20_000;
const TOPIC_COOLDOWN_MS = 75_000;

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function ListenView() {
  const {
    translations,
    activeTranslation,
    setActiveTranslationId,
    resolveWithFallback,
    addHistory,
  } = useApp();

  const [interim, setInterim] = useState('');
  const [lastHeard, setLastHeard] = useState('');
  const [current, setCurrent] = useState<DisplayedVerse | null>(null);
  const [recent, setRecent] = useState<DisplayedVerse[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [typedInput, setTypedInput] = useState('');
  const [engine, setEngine] = useState<SpeechEngine>(() => loadSpeechEngine());
  const [groqConfig, setGroqConfig] = useState(() => loadGroqConfig());
  const [whisperModel, setWhisperModel] = useState<WhisperLocalModelId>(() => loadWhisperModel());
  const [whisperBackend, setWhisperBackend] = useState<WhisperBackend | null>(null);
  const [whisperCache, setWhisperCache] = useState<{
    modelId: WhisperLocalModelId;
    backend: WhisperBackend;
    ready: boolean;
  } | null>(null);
  const [whisperRefresh, setWhisperRefresh] = useState(0);
  /** True after the user picks an engine on this page; blocks auto-selection from overriding it. */
  const engineChosenRef = useRef(false);
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const listeningRef = useRef(false);

  const currentRef = useRef<DisplayedVerse | null>(null);
  currentRef.current = current;

  const lastEmittedRef = useRef<Map<string, number>>(new Map());
  const lastTopicRef = useRef<Map<string, number>>(new Map());
  const tailRef = useRef('');
  const topicTailRef = useRef('');
  const channelRef = useRef<BroadcastChannel | null>(null);

  const broadcast = useCallback((verse: DisplayedVerse | null) => {
    const ch = channelRef.current;
    if (!ch) return;
    try {
      ch.postMessage({ type: 'verse', verse });
    } catch {
      // Channel closed — ignore.
    }
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel('sermonpres-presenter');
    channelRef.current = ch;
    ch.onmessage = ev => {
      if (ev.data?.type === 'sync-request') {
        try {
          ch.postMessage({ type: 'verse', verse: currentRef.current });
        } catch {
          // ignore
        }
      }
    };
    return () => {
      ch.close();
      channelRef.current = null;
    };
  }, []);

  const applyCurrent = useCallback(
    (item: DisplayedVerse) => {
      setCurrent(item);
      currentRef.current = item;
      setRecent(prev => {
        const next = [item, ...prev.filter(x => x.id !== item.id && !(x.label === item.label && x.translationAbbrev === item.translationAbbrev))];
        return next.slice(0, 8);
      });
      setNotice(item.notice ?? null);
      broadcast(item);
    },
    [broadcast],
  );

  const showReference = useCallback(
    async (ref: Reference, source: 'reference' | 'topic', topic?: string, confidence?: number) => {
      const id = newId();
      const timestamp = Date.now();
      try {
        const { passage, notice: fallbackNotice } = await resolveWithFallback(ref);
        const item: DisplayedVerse = {
          id,
          ref,
          label: passage.label,
          translationAbbrev: passage.translationAbbrev,
          verses: passage.verses,
          source,
          topic,
          notice: fallbackNotice,
          timestamp,
        };
        applyCurrent(item);
        const entry: HistoryEntry = {
          id,
          timestamp,
          ref,
          label: passage.label,
          translationId: passage.translationId,
          translationAbbrev: passage.translationAbbrev,
          source,
          topic,
          confidence,
          textPreview: passage.verses.map(v => v.text).join(' ').slice(0, 500),
        };
        addHistory(entry);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Could not load that passage.';
        setNotice(msg);
      }
    },
    [applyCurrent, addHistory, resolveWithFallback],
  );

  const emitReference = useCallback(
    (ref: Reference, source: 'reference' | 'topic', opts?: { topic?: string; confidence?: number; force?: boolean }) => {
      const key = referenceKey(ref);
      const now = Date.now();
      const last = lastEmittedRef.current.get(key) ?? 0;
      if (!opts?.force && now - last < COOLDOWN_MS) return false;
      lastEmittedRef.current.set(key, now);
      void showReference(ref, source, opts?.topic, opts?.confidence);
      return true;
    },
    [showReference],
  );

  const handleFinal = useCallback(
    (text: string) => {
      setLastHeard(text);
      const windowText = `${tailRef.current} ${text}`.trim();
      tailRef.current = windowText.slice(-300);

      const refs = parseReferences(windowText);
      const hadReference = tryEmitBestReference(refs, candidate =>
        emitReference(candidate.ref, 'reference', { confidence: candidate.confidence }),
      );
      if (hadReference) return;

      topicTailRef.current = `${topicTailRef.current} ${text}`.trim().slice(-500);
      const suggestions = suggestTopics(topicTailRef.current);
      for (const s of suggestions) {
        if (s.score < 1) continue;
        const last = lastTopicRef.current.get(s.topic) ?? 0;
        if (Date.now() - last < TOPIC_COOLDOWN_MS) continue;
        const ref = primaryReference(s);
        if (!ref) continue;
        lastTopicRef.current.set(s.topic, Date.now());
        emitReference(ref, 'topic', { topic: s.label, force: false });
        break;
      }
    },
    [emitReference],
  );

  // Refresh settings made in another tab (or while away) and re-check the
  // offline Whisper model whenever this page regains focus.
  useEffect(() => {
    const refresh = () => {
      setGroqConfig(loadGroqConfig());
      setWhisperModel(loadWhisperModel());
      setWhisperRefresh(n => n + 1);
    };
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const voskSpeech = useVoskRecognition({
    onFinal: handleFinal,
    onInterim: setInterim,
  });
  const groqSpeech = useGroqRecognition({
    config: groqConfig,
    onFinal: handleFinal,
    onInterim: setInterim,
  });
  const whisperLocalSpeech = useWhisperLocalRecognition({
    modelId: whisperModel,
    onFinal: handleFinal,
    onInterim: setInterim,
  });

  // A different offline model means a different pipeline: stop the current one.
  useEffect(() => {
    whisperLocalSpeech.stop();
  }, [whisperModel, whisperLocalSpeech.stop]);

  const isWhisperLocal = engine === WHISPER_ENGINE;
  const isGroq = engine === GROQ_ENGINE;
  const speech = isWhisperLocal ? whisperLocalSpeech : isGroq ? groqSpeech : voskSpeech;
  const supported = speech.supported;
  const listening = speech.listening;
  const starting = speech.starting;
  const speechError = speech.error;
  const start = speech.start;
  const stop = speech.stop;
  listeningRef.current = listening || starting;
  const transcribing = isWhisperLocal ? whisperLocalSpeech.transcribing : isGroq ? groqSpeech.transcribing : false;
  const speechWarning = isWhisperLocal ? whisperLocalSpeech.warning : isGroq ? groqSpeech.warning : null;

  // Detect WebGPU/WebAssembly, verify cached models and keep the automatic
  // engine preference in sync (a manual choice on this page always wins).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const info = await detectWhisperBackend();
      if (cancelled) return;
      setWhisperBackend(info.backend);
      try {
        await syncWhisperReadyHints(info.backend);
      } catch {
        // Cache Storage unavailable — starting Whisper explains what is missing.
      }
      if (cancelled) return;
      try {
        const status = await getWhisperCacheStatus(loadWhisperModel(), info.backend);
        if (!cancelled) {
          setWhisperCache({ modelId: status.modelId, backend: status.backend, ready: status.ready });
        }
      } catch {
        if (!cancelled) setWhisperCache(null);
      }
      if (cancelled || engineChosenRef.current || listeningRef.current) return;
      const next = loadSpeechEngine();
      if (next !== engineRef.current) {
        setInterim('');
        setNotice(null);
        setEngine(next);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [whisperRefresh]);

  const handleMicToggle = () => {
    setNotice(null);
    if (listening || starting) stop();
    else start();
  };

  const handleEngineChange = (next: SpeechEngine) => {
    if (next === engine) return;
    engineChosenRef.current = true;
    voskSpeech.stop();
    groqSpeech.stop();
    whisperLocalSpeech.stop();
    setInterim('');
    setNotice(null);
    setEngine(next);
    saveSpeechEngine(next);
  };

  const handleTyped = (e: React.FormEvent) => {
    e.preventDefault();
    const text = typedInput.trim();
    if (!text) return;
    setTypedInput('');
    const refs: DetectedReference[] = parseReferences(text);
    if (refs.length) {
      emitReference(refs[0].ref, 'reference', { confidence: refs[0].confidence, force: true });
      return;
    }
    const suggestion = suggestTopics(text)[0];
    const ref = suggestion ? primaryReference(suggestion) : null;
    if (suggestion && ref) {
      emitReference(ref, 'topic', { topic: suggestion.label, force: true });
      return;
    }
    setNotice(`No Bible reference found in "${text}". Try "Genesis 1 verse 1" or "John 3:16".`);
  };

  // When the active translation changes, refresh the displayed verse.
  useEffect(() => {
    const cur = currentRef.current;
    if (!cur) return;
    let cancelled = false;
    resolveWithFallback(cur.ref)
      .then(({ passage, notice: fallbackNotice }) => {
        if (cancelled) return;
        const updated: DisplayedVerse = {
          ...cur,
          label: passage.label,
          translationAbbrev: passage.translationAbbrev,
          verses: passage.verses,
          notice: fallbackNotice,
          timestamp: Date.now(),
        };
        applyCurrent(updated);
      })
      .catch(err => {
        if (!cancelled) setNotice(err instanceof Error ? err.message : 'Could not load that passage.');
      });
    return () => {
      cancelled = true;
    };
    // Only react to translation switches here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTranslation.id]);

  const onSelectRecent = (item: DisplayedVerse) => {
    applyCurrent(item);
  };

  const errorText = speechError;
  const groqModelName = groqModelLabel(groqConfig.model);
  const hasGroqKey = groqConfig.apiKey.length > 0;
  const whisperModelName = whisperModelLabel(whisperModel);
  const whisperActiveBackend: WhisperBackend | null = isWhisperLocal
    ? whisperLocalSpeech.backend ?? whisperBackend
    : whisperBackend;
  const whisperBackendName = whisperActiveBackend ? whisperBackendLabel(whisperActiveBackend) : null;
  const whisperMissingNote =
    isWhisperLocal && whisperCache !== null && whisperCache.modelId === whisperModel && !whisperCache.ready;

  let statusLabel = 'Not listening';
  let statusDetail = '';
  if (isWhisperLocal) {
    if (listening) statusLabel = transcribing ? 'Listening — transcribing…' : 'Listening to the preacher';
    else if (starting) {
      statusLabel = whisperLocalSpeech.phase === 'loading-model' ? 'Loading offline Whisper…' : 'Opening microphone…';
    }
    const backendText = whisperBackendName ? ` on ${whisperBackendName}` : '';
    statusDetail = !supported
      ? 'Offline Whisper is not available here'
      : listening
        ? `On-device transcription (Whisper ${whisperModelName}${backendText}) — audio stays in this browser`
        : starting
          ? whisperLocalSpeech.phase === 'loading-model'
            ? `Loading Whisper ${whisperModelName} into memory${backendText}… the first load takes a few seconds`
            : `Opening the microphone for Whisper ${whisperModelName}…`
          : `Whisper ${whisperModelName}${backendText} • offline, no API key or internet needed`;
  } else if (isGroq) {
    if (listening) statusLabel = groqSpeech.transcribing ? 'Listening — transcribing…' : 'Listening to the preacher';
    else if (starting) statusLabel = 'Opening microphone…';
    statusDetail = supported
      ? listening
        ? `Cloud transcription (Groq ${groqModelName}) — speech clips are sent to Groq`
        : starting
          ? `Opening the microphone for Groq ${groqModelName}…`
          : `Groq ${groqModelName} (cloud) • needs internet + API key`
      : 'Cloud recognition is not available here';
  } else {
    const voskStartingText =
      voskSpeech.phase === 'loading-model'
        ? `Loading offline speech model…${voskSpeech.progress !== null ? ` ${voskSpeech.progress}%` : ''}`
        : voskSpeech.phase === 'starting-audio'
          ? 'Opening microphone…'
          : 'Starting offline recognition…';
    statusLabel = listening
      ? 'Listening to the preacher'
      : starting
        ? voskStartingText
        : 'Not listening';
    statusDetail = supported
      ? listening
        ? 'On-device recognition (Vosk) — transcript appears under “Heard”'
        : starting
          ? 'The 41 MB English model is loaded once; this device does the recognizing.'
          : 'Vosk offline • audio stays on this device'
      : 'Offline recognition is not available here';
  }
  const startButtonLabel = listening
    ? 'Stop listening'
    : starting
      ? isGroq || (isWhisperLocal && whisperLocalSpeech.phase !== 'loading-model')
        ? 'Cancel…'
        : 'Cancel loading…'
      : 'Start listening';

  return (
    <div className="app-shell">
      <TopBar />
      <main className="listen-grid">
        <section className="panel listen-panel" aria-label="Listening controls">
          <div className="eyebrow">Live listening</div>

          <div className="engine-picker">
            <div className="engine-toggle" role="group" aria-label="Speech recognition engine">
              <button
                type="button"
                className={`engine-option ${isWhisperLocal ? 'is-active' : ''}`}
                aria-pressed={isWhisperLocal}
                onClick={() => handleEngineChange(WHISPER_ENGINE)}
              >
                Whisper local <span className="engine-tag">Offline</span>
              </button>
              <button
                type="button"
                className={`engine-option ${!isWhisperLocal && !isGroq ? 'is-active' : ''}`}
                aria-pressed={!isWhisperLocal && !isGroq}
                onClick={() => handleEngineChange(VOSK_ENGINE)}
              >
                Vosk <span className="engine-tag">Fallback</span>
              </button>
              <button
                type="button"
                className={`engine-option ${isGroq ? 'is-active' : ''}`}
                aria-pressed={isGroq}
                onClick={() => handleEngineChange(GROQ_ENGINE)}
              >
                Groq <span className="engine-tag">Cloud</span>
              </button>
            </div>
            <p className="muted small engine-hint">
              {isWhisperLocal
                ? `On-device transcription with Whisper ${whisperModelName}${whisperBackendName ? ` (${whisperBackendName})` : ''}: audio stays in this browser — nothing is uploaded, and no internet is needed while listening.`
                : isGroq
                  ? `Cloud transcription with Groq ${groqModelName}: speech clips are sent from this device to Groq (internet + API key required).`
                  : 'On-device transcription with Vosk: audio stays in this browser; the 41 MB English model downloads once.'}
            </p>
            {isGroq && !hasGroqKey && (
              <p className="inline-note small-note">
                Groq needs an API key. <Link to="/settings">Add it in Settings</Link> — or switch to Offline Whisper / Vosk.
              </p>
            )}
            {whisperMissingNote && whisperCache && (
              <p className="inline-note small-note">
                Offline Whisper ({whisperModelName}) isn’t downloaded for this browser yet.{' '}
                <Link to="/settings" state={{ focus: 'offline-whisper' }}>
                  Download it in Settings
                </Link>{' '}
                ({formatWhisperSize(whisperModelSizeBytes(whisperModel, whisperCache.backend))}, one time) — or switch
                to Vosk.
              </p>
            )}
          </div>

          <div className="mic-row">
            <button
              type="button"
              className={`mic-button ${listening ? 'is-listening' : ''}`}
              onClick={handleMicToggle}
              aria-pressed={listening}
            >
              <span className="mic-icon" aria-hidden="true">{listening ? '■' : '🎙'}</span>
              <span>{startButtonLabel}</span>
            </button>
            <div className="mic-status">
              <span className={`status-pill ${listening ? 'live' : starting ? 'starting' : 'idle'}`}>
                <i className="status-dot" />
                {statusLabel}
              </span>
              <span className="muted small">{statusDetail}</span>
            </div>
          </div>

          {!supported && (
            <p className="inline-note warn">
              {isWhisperLocal
                ? WHISPER_LOCAL_UNSUPPORTED_MESSAGE
                : isGroq
                  ? 'Groq Whisper needs microphone access, Web Audio and fetch on https:// or localhost. Open this page directly in a modern browser — or switch to Offline Whisper / Vosk.'
                  : 'Offline recognition needs Web Workers, WebAssembly, Web Audio and microphone access. Open this page directly in a modern browser on https:// or localhost — or type what was said below.'}
            </p>
          )}
          {errorText && (
            <p className="inline-note warn" role="alert">{errorText}</p>
          )}
          {speechWarning && listening && (
            <p className="inline-note small-note" role="status">{speechWarning}</p>
          )}

          {!isGroq && !isWhisperLocal && voskSpeech.phase === 'loading-model' && (
            <div
              className="model-progress"
              role="progressbar"
              aria-label="Loading offline speech model"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={voskSpeech.progress ?? undefined}
            >
              <div
                className={`model-progress-fill ${voskSpeech.progress === null ? 'is-indeterminate' : ''}`}
                style={voskSpeech.progress !== null ? { width: `${Math.max(voskSpeech.progress, 2)}%` } : undefined}
              />
            </div>
          )}
          {isWhisperLocal && whisperLocalSpeech.phase === 'loading-model' && (
            <div
              className="model-progress"
              role="progressbar"
              aria-label="Loading offline Whisper model into memory"
              aria-valuetext="Loading the downloaded model into memory"
            >
              <div className="model-progress-fill is-indeterminate" />
            </div>
          )}

          <MicCheck />

          <div className="heard-box" aria-live="polite">
            <div className="heard-label">Heard</div>
            <p className="heard-text">
              {interim ||
                lastHeard ||
                (listening
                  ? 'Listening… speak or read a reference aloud.'
                  : starting
                    ? isWhisperLocal && whisperLocalSpeech.phase === 'loading-model'
                      ? 'Loading the offline Whisper model…'
                      : isGroq || isWhisperLocal
                        ? 'Opening microphone…'
                        : 'Preparing speech recognition…'
                    : 'Start listening, or type what was said below.')}
            </p>
            {listening && interim && <span className="interim-tag">interim</span>}
            {listening && transcribing && (
              <span className="interim-tag">transcribing clip…</span>
            )}
          </div>

          <form className="typed-form" onSubmit={handleTyped}>
            <label htmlFor="typed-input" className="field-label">Type or paste what was said</label>
            <div className="typed-row">
              <input
                id="typed-input"
                type="text"
                value={typedInput}
                onChange={e => setTypedInput(e.target.value)}
                placeholder='e.g. "Turn to Genesis chapter 1 verse 1"'
                autoComplete="off"
              />
              <button type="submit" className="btn btn-primary">Detect</button>
            </div>
          </form>

          {notice && <p className="inline-note" role="status">{notice}</p>}

          <div className="tips">
            <div className="tips-title">What it recognizes</div>
            <p>
              Spoken or typed references in many phrasings: <em>“Genesis 1:1”</em>, <em>“Genesis chapter 1 verse 1”</em>,{' '}
              <em>“book of Genesis one one”</em>, <em>“the twenty-third Psalm”</em>, <em>“Romans eight twenty-eight”</em>.
              If no reference is cited, a topic like grace, faith or hope suggests a related passage.
            </p>
          </div>
        </section>

        <section className="stage" aria-label="Detected scripture">
          <div className="stage-bar">
            <label className="translation-picker">
              <span>Translation</span>
              <select
                value={activeTranslation.id}
                onChange={e => setActiveTranslationId(e.target.value)}
                aria-label="Active Bible translation"
              >
                {translations.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.abbrev} — {t.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {current ? (
            <article className="verse-card" aria-live="polite">
              <div className="verse-card-head">
                <div>
                  <div className="verse-label">{current.label}</div>
                  <div className="verse-sub">{current.translationAbbrev}</div>
                </div>
                <span className={`source-badge ${current.source}`}>
                  {current.source === 'reference' ? 'Spoken reference' : `Suggested topic${current.topic ? ` · ${current.topic}` : ''}`}
                </span>
              </div>
              <div className="verse-text">
                {current.verses.length === 0 ? (
                  <p className="empty-passage">
                    This passage isn’t included in {current.translationAbbrev}. Choose another translation above, or try a
                    different reference.
                  </p>
                ) : (
                  current.verses.map((v, idx) => (
                    <p key={`${v.chapter}-${v.verse}-${idx}`} className="verse-line">
                      {current.verses.length > 1 && <sup className="verse-num">{v.verse}</sup>}
                      {v.text}
                    </p>
                  ))
                )}
              </div>
              {current.notice && <p className="inline-note small-note">{current.notice}</p>}
              <div className="verse-card-foot">
                <span className="muted small">
                  {formatReference(current.ref)} · {new Date(current.timestamp).toLocaleTimeString()}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => {
                    const text = `${current.label} (${current.translationAbbrev}): ${current.verses.map(v => v.text).join(' ')}`;
                    void navigator.clipboard?.writeText(text).then(() => setNotice('Verse copied to clipboard.')).catch(() => {});
                  }}
                >
                  Copy
                </button>
              </div>
            </article>
          ) : (
            <article className="verse-card placeholder-card">
              <div className="placeholder-glyph" aria-hidden="true">✦</div>
              <h2>Waiting for a reference</h2>
              <p>
                When the preacher says “turn to Genesis chapter 1 verse 1” or reads a passage, the verse appears here and
                mirrors to the presenter window.
              </p>
            </article>
          )}

          {recent.length > 0 && (
            <div className="recent">
              <div className="recent-title">This session</div>
              <ul className="recent-list">
                {recent.map(item => (
                  <li key={item.id}>
                    <button type="button" className="recent-item" onClick={() => onSelectRecent(item)}>
                      <span className="recent-ref">{item.label}</span>
                      <span className="recent-meta">{item.translationAbbrev}</span>
                      <span className="recent-snippet">
                        {item.verses[0]?.text ?? 'Not available in this translation'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
