import { useCallback, useEffect, useMemo, useState } from 'react';
import TopBar from '../../components/TopBar';
import { useApp } from '../../store';
import { listApiBibles, type ApiBibleOption } from '../bible/apiBible';
import { collectSpeechDiagnostics, diagnosticsReport, type SpeechDiagnostics } from '../speech/speechDiagnostics';
import { idbPutTranslation } from '../bible/db';
import { makeImportedId, parseTranslationFile, type ImportResult } from '../bible/importer';
import type { TranslationMeta } from '../bible/types';
import { loadPresenterPrefs, savePresenterPrefs, type PresenterPrefs } from '../../lib/presenterPrefs';
import {
  GROQ_MODELS,
  groqModelLabel,
  loadGroqConfig,
  saveGroqConfig,
  type GroqConfig,
} from '../speech/groqConfig';
import { explainGroqError, verifyGroqKey } from '../speech/groqClient';
import { loadSpeechEngine } from '../speech/speechEngines';

const API_KEY_STORAGE = 'sermonpres.apiBibleKey.v1';

interface ImportPreview {
  filename: string;
  result: ImportResult;
  name: string;
  abbrev: string;
}

function sourceLabel(meta: TranslationMeta): string {
  if (meta.source === 'bundled') return 'Bundled · works offline';
  if (meta.source === 'imported') return 'Imported · stored locally';
  return 'API.Bible · fetched online';
}

export default function SettingsView() {
  const {
    translations,
    activeTranslation,
    setActiveTranslationId,
    addCustomTranslation,
    removeCustomTranslation,
  } = useApp();

  const [apiKey, setApiKey] = useState(() => localStorage.getItem(API_KEY_STORAGE) ?? '');
  const [bibles, setBibles] = useState<ApiBibleOption[]>([]);
  const [apiLoading, setApiLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [apiLoaded, setApiLoaded] = useState(false);
  const [filter, setFilter] = useState('');

  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const [flash, setFlash] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [diag, setDiag] = useState<SpeechDiagnostics | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagCopied, setDiagCopied] = useState(false);

  const [presenterPrefs, setPresenterPrefs] = useState<PresenterPrefs>(() => loadPresenterPrefs());

  const [groqConfig, setGroqConfig] = useState<GroqConfig>(() => loadGroqConfig());
  const [groqKeyDraft, setGroqKeyDraft] = useState(() => loadGroqConfig().apiKey);
  const [showGroqKey, setShowGroqKey] = useState(false);
  const [groqTesting, setGroqTesting] = useState(false);
  const [groqStatus, setGroqStatus] = useState<{ kind: 'ok' | 'warn' | 'info'; text: string } | null>(null);

  const handleSaveGroqKey = () => {
    const next: GroqConfig = { ...groqConfig, apiKey: groqKeyDraft.trim() };
    saveGroqConfig(next);
    setGroqConfig(next);
    setGroqKeyDraft(next.apiKey);
    setDiag(prev => (prev ? { ...prev, groqKeySaved: next.apiKey.length > 0, groqModel: next.model } : prev));
    setGroqStatus(
      next.apiKey
        ? { kind: 'ok', text: 'Groq API key saved in this browser.' }
        : { kind: 'info', text: 'Groq API key removed from this browser.' },
    );
  };

  const handleGroqModelChange = (model: GroqConfig['model']) => {
    const next: GroqConfig = { ...groqConfig, model };
    setGroqConfig(next);
    saveGroqConfig(next);
    setDiag(prev => (prev ? { ...prev, groqModel: model } : prev));
    setGroqStatus(null);
  };

  const handleClearGroqKey = () => {
    const next: GroqConfig = { ...groqConfig, apiKey: '' };
    setGroqKeyDraft('');
    setGroqConfig(next);
    saveGroqConfig(next);
    setDiag(prev => (prev ? { ...prev, groqKeySaved: false } : prev));
    setGroqStatus({ kind: 'info', text: 'Groq API key removed from this browser.' });
  };

  const handleTestGroq = async () => {
    const key = groqKeyDraft.trim();
    if (!key) {
      setGroqStatus({ kind: 'warn', text: 'Enter a Groq API key first.' });
      return;
    }
    setGroqTesting(true);
    setGroqStatus(null);
    try {
      const result = await verifyGroqKey(key, groqConfig.model);
      if (result.modelAvailable) {
        setGroqStatus({
          kind: 'ok',
          text: `Connected to Groq — ${groqModelLabel(groqConfig.model)} is available with this key.`,
        });
      } else {
        const whisperModels = result.models.filter(id => id.includes('whisper'));
        setGroqStatus({
          kind: 'warn',
          text: `The key works, but ${groqModelLabel(groqConfig.model)} was not listed for this account. Available Whisper models: ${whisperModels.join(', ') || 'none'}.`,
        });
      }
    } catch (err) {
      setGroqStatus({ kind: 'warn', text: explainGroqError(err) });
    } finally {
      setGroqTesting(false);
    }
  };

  const runDiagnostics = async () => {
    setDiagBusy(true);
    try {
      setDiag(await collectSpeechDiagnostics());
    } finally {
      setDiagBusy(false);
    }
  };

  const copyDiagnostics = () => {
    if (!diag) return;
    void navigator.clipboard
      ?.writeText(diagnosticsReport(diag))
      .then(() => {
        setDiagCopied(true);
        window.setTimeout(() => setDiagCopied(false), 2000);
      })
      .catch(() => {});
  };

  useEffect(() => {
    let cancelled = false;
    void collectSpeechDiagnostics().then(result => {
      if (!cancelled) setDiag(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load presenter appearance prefs and broadcast to any open presenter window.
  useEffect(() => {
    setPresenterPrefs(loadPresenterPrefs());
    const ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sermonpres-presenter-settings') : null;
    ch?.postMessage({ type: 'presenter-settings', prefs: loadPresenterPrefs() });
    return () => {
      ch?.close();
    };
  }, []);

  const handlePresenterPrefsChange = (key: keyof PresenterPrefs, value: string | number) => {
    const next = { ...presenterPrefs, [key]: value };
    setPresenterPrefs(next);
    savePresenterPrefs(next);
    const ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sermonpres-presenter-settings') : null;
    ch?.postMessage({ type: 'presenter-settings', prefs: next });
    ch?.close();
  };

  const diagIssues: string[] = [];
  if (diag) {
    if (!diag.secureContext) diagIssues.push('This page is not on https:// or localhost, so browsers block microphone access.');
    if (!diag.microphoneApi) diagIssues.push('Microphone input (getUserMedia) is not available here, so neither live engine nor Mic check can run.');
    if (diag.permission === 'denied') diagIssues.push('Microphone permission is blocked for this site. Allow it from the icon in the address bar.');
    if (!diag.voskSupported) diagIssues.push('This browser lacks one of Web Workers, WebAssembly, Web Audio or microphone access needed by the Vosk offline engine.');
    if (diag.voskModel === 'missing') diagIssues.push('The Vosk model file is missing from this deployment. Publish public/models/vosk-model-small-en-us-0.15.tar.gz with the app.');
    if (!diag.online) diagIssues.push('This device is offline: Groq Whisper (cloud) will not work until you reconnect. Vosk (offline) still works.');
    if (diag.groqKeySaved && diag.groqApi === 'unreachable') diagIssues.push('Groq API (api.groq.com) is not reachable from this browser. Check your network or content blocker, or use Vosk (offline).');
    if (loadSpeechEngine() === 'groq' && !diag.groqKeySaved) diagIssues.push('Groq Whisper is selected on the Listen page but no Groq API key is saved. Save a key below, or switch to Offline (Vosk) on the Listen page.');
    if (diag.embeddedFrame) diagIssues.push('This page is running inside an iframe; embedded views often block microphone access. Open it in its own browser tab.');
  }

  useEffect(() => {
    if (apiKey.trim()) localStorage.setItem(API_KEY_STORAGE, apiKey);
    else localStorage.removeItem(API_KEY_STORAGE);
  }, [apiKey]);

  const filteredBibles = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return bibles;
    return bibles.filter(
      b =>
        b.name.toLowerCase().includes(q) ||
        b.abbreviation.toLowerCase().includes(q) ||
        b.id.toLowerCase().includes(q),
    );
  }, [bibles, filter]);

  const handleLoadBibles = async () => {
    setApiError(null);
    setFlash(null);
    if (!apiKey.trim()) {
      setApiError('Enter your API.Bible key first.');
      return;
    }
    setApiLoading(true);
    try {
      const list = await listApiBibles(apiKey.trim());
      setBibles(list);
      setApiLoaded(true);
      if (!list.length) setApiError('No English Bibles were returned for this key.');
    } catch (err) {
      setApiLoaded(false);
      setApiError(err instanceof Error ? err.message : 'Could not reach API.Bible.');
    } finally {
      setApiLoading(false);
    }
  };

  const handleConnectBible = (b: ApiBibleOption) => {
    const id = `api-${b.id}`;
    const meta: TranslationMeta = {
      id,
      name: b.name,
      abbrev: (b.abbreviation || b.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase() || 'API',
      language: 'English',
      source: 'api',
      apiKey: apiKey.trim(),
      bibleId: b.id,
    };
    addCustomTranslation(meta);
    setActiveTranslationId(id);
    setApiError(null);
    setFlash(`${b.name} is now connected and active. Only the verses you display are fetched from API.Bible.`);
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportError(null);
    setFlash(null);
    setImportPreview(null);
    if (file.size > 25 * 1024 * 1024) {
      setImportError('That file is larger than 25 MB. Split it or use a more compact JSON format.');
      return;
    }
    try {
      const content = await file.text();
      const result = parseTranslationFile(file.name, content);
      setImportPreview({
        filename: file.name,
        result,
        name: result.name,
        abbrev: result.abbrev,
      });
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Could not read that file.');
    }
  };

  const handleConfirmImport = async () => {
    if (!importPreview) return;
    const name = importPreview.name.trim() || 'Imported Bible';
    const abbrev = importPreview.abbrev.trim().toUpperCase();
    if (!/^[A-Z0-9]{1,8}$/.test(abbrev)) {
      setImportError('Abbreviation must be 1–8 letters or numbers (e.g. NKJV).');
      return;
    }
    setImportError(null);
    setImporting(true);
    try {
      const id = makeImportedId(abbrev);
      const data = { ...importPreview.result.data, id };
      await idbPutTranslation(data);
      const meta: TranslationMeta = {
        id,
        name,
        abbrev,
        language: importPreview.result.language,
        source: 'imported',
        verseCount: importPreview.result.stats.verseCount,
        notes: `Imported from ${importPreview.filename}`,
      };
      addCustomTranslation(meta);
      setActiveTranslationId(id);
      setFlash(`Imported ${name} (${abbrev}) with ${importPreview.result.stats.verseCount.toLocaleString()} verses. It is now active and stored only in this browser.`);
      setImportPreview(null);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Could not save the translation locally.');
    } finally {
      setImporting(false);
    }
  };

  const handleRemove = async (id: string) => {
    await removeCustomTranslation(id);
    setConfirmDeleteId(null);
    setFlash('Translation removed from this browser.');
  };

  return (
    <div className="app-shell">
      <TopBar />
      <main className="page-narrow">
        <div className="page-head">
          <div>
            <div className="eyebrow">Preferences</div>
            <h1>Settings</h1>
            <p className="muted">Translations and preferences stay in this browser.</p>
          </div>
        </div>

        {flash && <p className="inline-note success" role="status">{flash}</p>}

        <section className="panel settings-section">
          <h2>Translations</h2>
          <p className="muted small">
            The active translation is used for verse cards, history and the presenter window. Bundled KJV and WEB work
            fully offline.
          </p>
          <ul className="translation-list">
            {translations.map(t => {
              const active = t.id === activeTranslation.id;
              return (
                <li key={t.id} className={`translation-row ${active ? 'active' : ''}`}>
                  <div className="translation-info">
                    <div className="translation-name">
                      <span className="badge-abbrev">{t.abbrev}</span>
                      <strong>{t.name}</strong>
                      {active && <span className="active-tag">Active</span>}
                    </div>
                    <div className="muted small">
                      {sourceLabel(t)}
                      {t.verseCount ? ` · ${t.verseCount.toLocaleString()} verses` : ''}
                      {t.language && t.language !== 'English' ? ` · ${t.language}` : ''}
                    </div>
                  </div>
                  <div className="translation-actions">
                    {!active && (
                      <button type="button" className="btn btn-outline btn-small" onClick={() => setActiveTranslationId(t.id)}>
                        Use
                      </button>
                    )}
                    {t.source !== 'bundled' && (
                      confirmDeleteId === t.id ? (
                        <>
                          <button type="button" className="btn btn-danger btn-small" onClick={() => void handleRemove(t.id)}>
                            Confirm delete
                          </button>
                          <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirmDeleteId(null)}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirmDeleteId(t.id)}>
                          Delete
                        </button>
                      )
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="panel settings-section">
          <h2>Connect API.Bible <span className="section-tag">NKJV and more</span></h2>
          <p className="muted small">
            NKJV is copyrighted, so it isn’t bundled. With your own free API.Bible key you can license NKJV (and other
            translations available on your plan) and fetch displayed verses online. Your key is kept only in this
            browser, and licensed text is cached in memory for the session only — never written to local storage.
          </p>
          <div className="field-row">
            <label htmlFor="api-key" className="field-label">API.Bible key</label>
            <div className="typed-row">
              <input
                id="api-key"
                type="password"
                value={apiKey}
                onChange={e => setApiKey(e.target.value)}
                placeholder="Paste your API.Bible key"
                autoComplete="off"
              />
              <button type="button" className="btn btn-primary" onClick={() => void handleLoadBibles()} disabled={apiLoading}>
                {apiLoading ? 'Loading…' : 'Find Bibles'}
              </button>
            </div>
            <p className="muted small">
              Create a key at <span className="mono">api.bible</span>. On the free Starter plan you can enable up to three
              licensed Bibles for non-commercial use. API.Bible also requires its fair-use analytics for web apps — see
              their terms before deploying publicly.
            </p>
          </div>

          {apiError && <p className="inline-note warn" role="alert">{apiError}</p>}

          {apiLoaded && (
            <div className="bible-picker">
              <div className="typed-row">
                <input
                  type="text"
                  value={filter}
                  onChange={e => setFilter(e.target.value)}
                  placeholder="Filter e.g. NKJV, KJV, ASV, WEB"
                  aria-label="Filter API.Bible translations"
                />
                <span className="muted small picker-count">{filteredBibles.length} of {bibles.length}</span>
              </div>
              <ul className="api-bible-list">
                {filteredBibles.slice(0, 40).map(b => {
                  const connected = translations.some(t => t.id === `api-${b.id}`);
                  return (
                    <li key={b.id} className="api-bible-row">
                      <div>
                        <strong>{b.abbreviation}</strong> <span className="muted">{b.name}</span>
                        <div className="muted small mono">{b.id}</div>
                      </div>
                      <button type="button" className="btn btn-outline btn-small" onClick={() => handleConnectBible(b)}>
                        {connected ? 'Reconnect' : 'Connect'}
                      </button>
                    </li>
                  );
                })}
                {filteredBibles.length === 0 && <li className="muted small">No matching Bibles in the returned list.</li>}
              </ul>
              {filteredBibles.length > 40 && (
                <p className="muted small">Showing the first 40 matches — refine the filter to narrow the list.</p>
              )}
              <p className="muted small">
                Only translations enabled for your API.Bible key will work. If a fetch fails, the app falls back to KJV
                and tells you why.
              </p>
            </div>
          )}
        </section>

        <section className="panel settings-section">
          <h2>Import your preferred version <span className="section-tag">Upload</span></h2>
          <p className="muted small">
            Upload a Bible text file you have the rights to use. It is parsed in your browser and stored in IndexedDB
            on this device only — nothing is uploaded anywhere. Supported formats:
          </p>
          <ul className="format-list muted small">
            <li><strong>JSON</strong> — <span className="mono">{'{ name, abbreviation, language, books: [{ book, chapters: [[...]] }] }'}</span>, a flat <span className="mono">{'[{ book, chapter, verse, text }]'}</span> array, or thiagobodruk-style <span className="mono">{'[{ name, abbrev, chapters }]'}</span>.</li>
            <li><strong>CSV / TSV</strong> — <span className="mono">Book,Chapter,Verse,Text</span> (header optional) or <span className="mono">Reference&lt;TAB&gt;Text</span>.</li>
            <li><strong>Zefania XML</strong> (<span className="mono">BIBLEBOOK → CHAPTER → VERS</span>) and <strong>OSIS XML</strong> (<span className="mono">verse osisID="Gen.1.1"</span>).</li>
          </ul>

          <div className="field-row">
            <label htmlFor="bible-file" className="field-label">Bible file (.json, .csv, .tsv, .txt, .xml)</label>
            <input
              id="bible-file"
              type="file"
              accept=".json,.csv,.tsv,.txt,.xml,.osis"
              onChange={e => void handleFileSelected(e)}
              className="file-input"
            />
          </div>

          {importError && <p className="inline-note warn" role="alert">{importError}</p>}

          {importPreview && (
            <div className="import-preview">
              <h3>Review import</h3>
              <div className="preview-stats">
                <div><strong>{importPreview.result.stats.verseCount.toLocaleString()}</strong><span>verses</span></div>
                <div><strong>{importPreview.result.stats.chapterCount.toLocaleString()}</strong><span>chapters</span></div>
                <div><strong>{importPreview.result.stats.booksFound} / 66</strong><span>books found</span></div>
              </div>
              {importPreview.result.stats.warnings.length > 0 && (
                <ul className="preview-warnings">
                  {importPreview.result.stats.warnings.map((w, i) => <li key={i}>{w}</li>)}
                </ul>
              )}
              <div className="preview-fields">
                <div>
                  <label htmlFor="import-name" className="field-label">Display name</label>
                  <input
                    id="import-name"
                    type="text"
                    value={importPreview.name}
                    onChange={e => setImportPreview({ ...importPreview, name: e.target.value })}
                  />
                </div>
                <div>
                  <label htmlFor="import-abbrev" className="field-label">Abbreviation</label>
                  <input
                    id="import-abbrev"
                    type="text"
                    value={importPreview.abbrev}
                    maxLength={8}
                    onChange={e => setImportPreview({ ...importPreview, abbrev: e.target.value.toUpperCase() })}
                  />
                </div>
              </div>
              <div className="preview-actions">
                <button type="button" className="btn btn-primary" onClick={() => void handleConfirmImport()} disabled={importing}>
                  {importing ? 'Saving…' : 'Import & use translation'}
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => setImportPreview(null)} disabled={importing}>
                  Cancel
                </button>
              </div>
              <p className="muted small">Only import text you are licensed or legally permitted to use on your device.</p>
            </div>
          )}
        </section>

        <section className="panel settings-section groq-config">
          <h2>Groq Whisper transcription <span className="section-tag">Cloud · API key</span></h2>
          <p className="muted small">
            Groq’s Whisper Large v3 transcribes speech in the cloud with high accuracy. Pick <strong>Groq</strong> in the
            speech engine selector on the Listen page to use it. Short speech clips (about 1–10 seconds, silence is never
            sent) are uploaded from this device to Groq; SermonPres has no server and stores no recordings. Internet
            access and your own Groq API key are required.
          </p>
          <form
            className="groq-form"
            onSubmit={e => {
              e.preventDefault();
              handleSaveGroqKey();
            }}
          >
            <div className="field-row">
              <label htmlFor="groq-key" className="field-label">Groq API key</label>
              <div className="typed-row">
                <input
                  id="groq-key"
                  type={showGroqKey ? 'text' : 'password'}
                  value={groqKeyDraft}
                  onChange={e => setGroqKeyDraft(e.target.value)}
                  placeholder="gsk_…"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="btn btn-outline btn-small"
                  onClick={() => setShowGroqKey(s => !s)}
                  aria-pressed={showGroqKey}
                >
                  {showGroqKey ? 'Hide' : 'Show'}
                </button>
              </div>
              <p className="muted small">
                Create a key at <span className="mono">console.groq.com/keys</span>. It is stored only in this browser
                and sent only to <span className="mono">api.groq.com</span>.
              </p>
            </div>
            <div className="field-row">
              <label htmlFor="groq-model" className="field-label">Whisper model</label>
              <select
                id="groq-model"
                value={groqConfig.model}
                onChange={e => handleGroqModelChange(e.target.value as GroqConfig['model'])}
              >
                {GROQ_MODELS.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.label} — {m.description}
                  </option>
                ))}
              </select>
            </div>
            {groqStatus && (
              <p
                className={`inline-note small-note ${groqStatus.kind === 'ok' ? 'success' : groqStatus.kind === 'warn' ? 'warn' : ''}`}
                role={groqStatus.kind === 'warn' ? 'alert' : 'status'}
              >
                {groqStatus.text}
              </p>
            )}
            <div className="preview-actions">
              <button type="submit" className="btn btn-primary btn-small">
                Save key
              </button>
              <button
                type="button"
                className="btn btn-outline btn-small"
                onClick={() => void handleTestGroq()}
                disabled={groqTesting}
              >
                {groqTesting ? 'Testing…' : 'Test key'}
              </button>
              {groqConfig.apiKey && (
                <button type="button" className="btn btn-ghost btn-small" onClick={handleClearGroqKey}>
                  Remove key
                </button>
              )}
            </div>
          </form>
          <p className="muted small">
            List pricing is about $0.111 per audio hour for Whisper Large v3 ($0.04 for Turbo), with a 10-second minimum
            billed per request. Free Groq accounts have strict rate limits (requests per minute and per day) — check your
            Groq console; for long services use Vosk (offline) or a paid Groq plan.
          </p>
        </section>

        <section className="panel settings-section">
          <h2>Speech diagnostics <span className="section-tag">Mic &amp; recognition check</span></h2>
          <p className="muted small">
            Live listening can use <strong>Vosk (offline)</strong> — recognition runs entirely on this device via
            WebAssembly with a bundled 41 MB English model, no internet needed — or <strong>Groq Whisper large-v3
            (cloud)</strong>, which sends short speech clips to Groq using your API key. For reliable live results, open
            SermonPres directly in a desktop browser (not inside an in-app or embedded browser) and allow microphone
            permission.
          </p>
          {diag && (
            <ul className="diag-list">
              <li>
                <span>Browser</span>
                <strong>{diag.browser}</strong>
              </li>
              <li>
                <span>Vosk offline engine (Worker, WebAssembly, Web Audio)</span>
                <strong className={diag.voskSupported ? 'diag-ok' : 'diag-bad'}>
                  {diag.voskSupported ? 'Available' : 'Not available'}
                </strong>
              </li>
              <li>
                <span>Offline speech model file (Vosk)</span>
                <strong
                  className={
                    diag.voskModel === 'available' ? 'diag-ok' : diag.voskModel === 'missing' ? 'diag-bad' : ''
                  }
                >
                  {diag.voskModel === 'available'
                    ? 'Found on this server'
                    : diag.voskModel === 'missing'
                      ? 'Missing'
                      : 'Could not check'}
                </strong>
              </li>
              <li>
                <span>Groq Whisper API key</span>
                <strong className={diag.groqKeySaved ? 'diag-ok' : ''}>
                  {diag.groqKeySaved ? `Saved (${groqModelLabel(diag.groqModel)})` : 'Not saved'}
                </strong>
              </li>
              <li>
                <span>Groq API reachability</span>
                <strong
                  className={
                    diag.groqApi === 'reachable' ? 'diag-ok' : diag.groqApi === 'unreachable' ? 'diag-bad' : ''
                  }
                >
                  {diag.groqApi === 'reachable'
                    ? 'Reachable'
                    : diag.groqApi === 'unreachable'
                      ? 'Not reachable'
                      : 'Could not check'}
                </strong>
              </li>
              <li>
                <span>Microphone input (getUserMedia)</span>
                <strong className={diag.microphoneApi ? 'diag-ok' : 'diag-bad'}>
                  {diag.microphoneApi ? 'Available' : 'Not available'}
                </strong>
              </li>
              <li>
                <span>Microphone permission</span>
                <strong className={diag.permission === 'granted' ? 'diag-ok' : diag.permission === 'denied' ? 'diag-bad' : ''}>
                  {diag.permission === 'granted'
                    ? 'Granted'
                    : diag.permission === 'denied'
                      ? 'Blocked'
                      : diag.permission === 'prompt'
                        ? 'Will ask when needed'
                        : 'Unknown'}
                </strong>
              </li>
              <li>
                <span>Audio input devices</span>
                <strong>{diag.inputDevices}</strong>
              </li>
              <li>
                <span>Online</span>
                <strong className={diag.online ? 'diag-ok' : 'diag-bad'}>{diag.online ? 'Yes' : 'No'}</strong>
              </li>
              <li>
                <span>Secure context</span>
                <strong className={diag.secureContext ? 'diag-ok' : 'diag-bad'}>{diag.secureContext ? 'Yes' : 'No'}</strong>
              </li>
              <li>
                <span>Inside an iframe</span>
                <strong className={diag.embeddedFrame ? 'diag-bad' : 'diag-ok'}>{diag.embeddedFrame ? 'Yes' : 'No'}</strong>
              </li>
            </ul>
          )}
          {diagIssues.length > 0 && (
            <ul className="preview-warnings">
              {diagIssues.map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
            </ul>
          )}
          <div className="preview-actions">
            <button type="button" className="btn btn-outline btn-small" onClick={() => void runDiagnostics()} disabled={diagBusy}>
              {diagBusy ? 'Checking…' : 'Run check'}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={copyDiagnostics} disabled={!diag}>
              {diagCopied ? 'Copied' : 'Copy report'}
            </button>
          </div>
          <p className="muted small">
            Start a real test on the Listen page: click <strong>Test mic</strong> to confirm input level, then{' '}
            <strong>Start listening</strong> and say “John 3:16”. The status pill should read “Listening to the
            preacher” and your words should appear under “Heard”.
          </p>
        </section>

        <section className="panel settings-section">
          <h2>Listening notes</h2>
          <ul className="notes-list muted small">
            <li><strong>Vosk (offline)</strong> runs speech recognition entirely on this device in a Web Worker using
            WebAssembly. The English model is bundled at <span className="mono">models/vosk-model-small-en-us-0.15.tar.gz</span>
            (about 41 MB, downloaded once when you first start it). Audio never leaves the browser; works best in a
            quiet room with a close microphone.</li>
            <li><strong>Groq Whisper large-v3 (cloud)</strong> records short speech-only clips in the browser (16 kHz mono
            WAV, up to about 10 seconds each, overlapping slightly) and sends them to Groq for transcription. Audio leaves
            this device and goes to Groq; internet access and your Groq API key are required. Whisper is not streaming,
            so expect a few seconds of delay before each phrase appears under “Heard”.</li>
            <li>Use <strong>Mic check</strong> on the Listen page to pick a microphone and confirm it hears you (live
            level meter) before starting. Both engines use the selected microphone directly.</li>
            <li>Recognition runs continuously while listening. Reference detection and topic matching happen locally in
            this page either way.</li>
            <li>If a microphone isn’t available, type what the preacher said into the box on the Listen page — detection
            works the same way.</li>
            <li>Verse history and settings are stored in <span className="mono">localStorage</span>; imported Bible text
            and the cached KJV/WEB text live in <span className="mono">IndexedDB</span>. Clearing site data removes them.</li>
          </ul>
        </section>

        <section className="panel settings-section">
          <h2>Presenter appearance <span className="section-tag">Projector window</span></h2>
          <p className="muted small">
            Customize how the presenter/projector window looks. Changes are saved in this browser and pushed to any
            open presenter window automatically.
          </p>
          <div className="field-row">
            <label htmlFor="presenter-bg-type" className="field-label">Background</label>
            <select
              id="presenter-bg-type"
              value={presenterPrefs.backgroundType}
              onChange={e => void handlePresenterPrefsChange('backgroundType', e.target.value as PresenterPrefs['backgroundType'])}
            >
              <option value="solid">Solid color</option>
              <option value="gradient">Gradient</option>
              <option value="image">Image URL</option>
            </select>
          </div>

          {(presenterPrefs.backgroundType === 'solid' || presenterPrefs.backgroundType === 'gradient') && (
            <div className="field-row">
              <label htmlFor="presenter-bg-color" className="field-label">Background color</label>
              <input
                id="presenter-bg-color"
                type="color"
                value={presenterPrefs.backgroundColor}
                onChange={e => void handlePresenterPrefsChange('backgroundColor', e.target.value)}
              />
            </div>
          )}
          {presenterPrefs.backgroundType === 'image' && (
            <div className="field-row">
              <label htmlFor="presenter-bg-image" className="field-label">Image URL</label>
              <input
                id="presenter-bg-image"
                type="text"
                value={presenterPrefs.backgroundImageUrl}
                placeholder="https://example.com/background.jpg"
                onChange={e => void handlePresenterPrefsChange('backgroundImageUrl', e.target.value)}
              />
              <p className="muted small">Use a direct image URL (JPG, PNG, WebP). The image covers the whole screen.</p>
            </div>
          )}
          <div className="field-row">
            <label htmlFor="presenter-text-color" className="field-label">Text color</label>
            <input
              id="presenter-text-color"
              type="color"
              value={presenterPrefs.textColor}
              onChange={e => void handlePresenterPrefsChange('textColor', e.target.value)}
            />
          </div>
          <div className="field-row">
            <label htmlFor="presenter-accent-color" className="field-label">Accent color</label>
            <input
              id="presenter-accent-color"
              type="color"
              value={presenterPrefs.accentColor}
              onChange={e => void handlePresenterPrefsChange('accentColor', e.target.value)}
            />
            <p className="muted small">Used for verse references and verse numbers.</p>
          </div>
          <div className="field-row">
            <label htmlFor="presenter-font-size" className="field-label">Default text size</label>
            <input
              id="presenter-font-size"
              type="range"
              min="0.65"
              max="1.6"
              step="0.05"
              value={presenterPrefs.fontSize}
              onChange={e => void handlePresenterPrefsChange('fontSize', Number(e.target.value))}
            />
            <span className="muted small">{Math.round(presenterPrefs.fontSize * 100)}%</span>
          </div>
        </section>
      </main>
    </div>
  );
}
