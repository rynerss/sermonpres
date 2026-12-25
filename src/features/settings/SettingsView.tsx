import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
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
import { speechEngineLabel } from '../speech/speechEngines';
import { isAbortError } from '../speech/audioUtils';
import {
  formatWhisperSize,
  loadWhisperModel,
  saveWhisperModel,
  WHISPER_LOCAL_MODELS,
  whisperModelLabel,
  whisperModelSizeBytes,
  type WhisperBackend,
  type WhisperLocalModelId,
} from '../speech/whisperLocalConfig';
import {
  downloadWhisperModel,
  getWhisperCacheStatus,
  removeWhisperModel,
  syncWhisperReadyHints,
  type WhisperCacheStatus,
} from '../speech/whisperLocalModels';
import {
  detectWhisperBackend,
  releaseWhisperPipeline,
  type WhisperBackendInfo,
} from '../speech/whisperLocalRuntime';
import { explainWhisperLocalError } from '../speech/whisperLocalText';

const API_KEY_STORAGE = 'sermonpres.apiBibleKey.v1';

interface WhisperDownloadState {
  modelId: WhisperLocalModelId;
  backend: WhisperBackend;
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  filePath: string;
}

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

  const location = useLocation();
  const [whisperModel, setWhisperModel] = useState<WhisperLocalModelId>(() => loadWhisperModel());
  const [whisperBackendInfo, setWhisperBackendInfo] = useState<WhisperBackendInfo | null>(null);
  const [whisperPrimary, setWhisperPrimary] = useState<WhisperCacheStatus | null>(null);
  const [whisperFallback, setWhisperFallback] = useState<WhisperCacheStatus | null>(null);
  const [whisperCacheError, setWhisperCacheError] = useState<string | null>(null);
  const [whisperChecking, setWhisperChecking] = useState(true);
  const [whisperDownload, setWhisperDownload] = useState<WhisperDownloadState | null>(null);
  const [whisperNotice, setWhisperNotice] = useState<{ kind: 'ok' | 'warn' | 'info'; text: string } | null>(null);
  const [whisperTick, setWhisperTick] = useState(0);
  const whisperAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const refreshDiag = () => {
    void collectSpeechDiagnostics().then(result => {
      if (mountedRef.current) setDiag(result);
    });
  };

  const handleWhisperModelChange = (model: WhisperLocalModelId) => {
    if (model === whisperModel || whisperDownload) return;
    setWhisperModel(model);
    saveWhisperModel(model);
    setWhisperNotice(null);
    setWhisperTick(t => t + 1);
    refreshDiag();
  };

  const handleWhisperDownload = async (modelId: WhisperLocalModelId, backend: WhisperBackend) => {
    if (whisperDownload || whisperAbortRef.current) return;
    const ac = new AbortController();
    whisperAbortRef.current = ac;
    setWhisperNotice(null);
    setWhisperDownload({
      modelId,
      backend,
      loadedBytes: 0,
      totalBytes: whisperModelSizeBytes(modelId, backend),
      percent: 0,
      filePath: '',
    });
    try {
      await downloadWhisperModel(modelId, backend, {
        signal: ac.signal,
        onProgress: progress => {
          if (whisperAbortRef.current !== ac) return;
          setWhisperDownload(prev => (prev ? { ...prev, ...progress } : prev));
        },
      });
      if (whisperAbortRef.current !== ac) return;
      try {
        await syncWhisperReadyHints(whisperBackendInfo?.backend ?? backend);
      } catch {
        // Cache Storage unavailable; the status refresh below reports it.
      }
      if (whisperAbortRef.current !== ac) return;
      const isFallback = backend === 'wasm' && whisperBackendInfo?.backend === 'webgpu';
      setWhisperNotice({
        kind: 'ok',
        text: isFallback
          ? `${whisperModelLabel(modelId)} WebAssembly fallback downloaded (${formatWhisperSize(whisperModelSizeBytes(modelId, 'wasm'))}). It is used automatically if WebGPU fails at runtime.`
          : `${whisperModelLabel(modelId)} is downloaded and ready on this device (${formatWhisperSize(whisperModelSizeBytes(modelId, backend))}). ${
              whisperBackendInfo?.backend === 'webgpu' ? 'It runs on WebGPU.' : 'It runs with WebAssembly.'
            } Pick “Whisper local” on the Listen page — it is also selected automatically when no engine was chosen manually.`,
      });
    } catch (err) {
      if (whisperAbortRef.current !== ac) return;
      if (isAbortError(err) || ac.signal.aborted) {
        setWhisperNotice({
          kind: 'info',
          text: 'Download stopped. Finished files are kept — click Download again to resume.',
        });
      } else {
        setWhisperNotice({ kind: 'warn', text: explainWhisperLocalError(err) });
      }
    } finally {
      if (whisperAbortRef.current === ac) {
        whisperAbortRef.current = null;
        if (mountedRef.current) {
          setWhisperDownload(null);
          setWhisperTick(t => t + 1);
          refreshDiag();
        }
      }
    }
  };

  const handleWhisperCancel = () => {
    whisperAbortRef.current?.abort();
  };

  const handleWhisperRemove = async (modelId: WhisperLocalModelId) => {
    if (whisperDownload) return;
    setWhisperNotice(null);
    try {
      const result = await removeWhisperModel(modelId);
      await releaseWhisperPipeline();
      if (!mountedRef.current) return;
      setWhisperNotice({
        kind: 'info',
        text: `Removed ${whisperModelLabel(modelId)} from this browser (${formatWhisperSize(result.freedBytes)} freed).`,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setWhisperNotice({ kind: 'warn', text: explainWhisperLocalError(err) });
    } finally {
      if (mountedRef.current) {
        setWhisperTick(t => t + 1);
        refreshDiag();
      }
    }
  };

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

  // Detect the Whisper backend once and keep the cached-model hints honest.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const info = await detectWhisperBackend();
      if (cancelled) return;
      setWhisperBackendInfo(info);
      try {
        await syncWhisperReadyHints(info.backend);
      } catch {
        // Cache Storage unavailable — the status check below explains it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      whisperAbortRef.current?.abort();
      whisperAbortRef.current = null;
    };
  }, []);

  // Check which files of the selected Whisper model are cached for this backend.
  useEffect(() => {
    if (!whisperBackendInfo) return;
    let cancelled = false;
    setWhisperChecking(true);
    void (async () => {
      try {
        const primary = await getWhisperCacheStatus(whisperModel, whisperBackendInfo.backend);
        const fallback =
          whisperBackendInfo.backend === 'webgpu' ? await getWhisperCacheStatus(whisperModel, 'wasm') : null;
        if (cancelled) return;
        setWhisperPrimary(primary);
        setWhisperFallback(fallback);
        setWhisperCacheError(null);
      } catch (err) {
        if (cancelled) return;
        setWhisperPrimary(null);
        setWhisperFallback(null);
        setWhisperCacheError(explainWhisperLocalError(err));
      } finally {
        if (!cancelled) setWhisperChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [whisperModel, whisperBackendInfo, whisperTick]);

  // Re-check when the page regains focus (e.g. after clearing site data elsewhere).
  useEffect(() => {
    const refresh = () => setWhisperTick(t => t + 1);
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  // "Download it in Settings" on the Listen page links straight to this panel.
  useEffect(() => {
    const focus = (location.state as { focus?: string } | null)?.focus;
    if (focus === 'offline-whisper') {
      document.getElementById('offline-whisper')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [location.state]);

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
    if (!diag.online) diagIssues.push('This device is offline: Groq Whisper (cloud) will not work until you reconnect. Offline Whisper and Vosk still work.');
    if (diag.groqKeySaved && diag.groqApi === 'unreachable') diagIssues.push('Groq API (api.groq.com) is not reachable from this browser. Check your network or content blocker, or use Whisper local / Vosk (offline).');
    if (diag.selectedEngine === 'groq' && !diag.groqKeySaved) diagIssues.push('Groq Whisper is selected on the Listen page but no Groq API key is saved. Save a key below, or switch to Whisper local or Vosk on the Listen page.');
    if (diag.selectedEngine === 'whisper' && diag.whisperModelReady === 'missing') diagIssues.push(`Whisper local is selected on the Listen page, but the ${whisperModelLabel(diag.whisperModel)} model isn't downloaded for this browser yet. Download it under Offline Whisper above, or switch to Vosk on the Listen page.`);
    if (diag.whisperBackend === 'wasm' && !diag.crossOriginIsolated) diagIssues.push('Cross-origin isolation headers (COOP/COEP) are missing, so the Whisper WebAssembly engine runs single-threaded and may lag behind speech. Serve the app with the headers in vercel.json.');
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

        <section className="panel settings-section offline-whisper" id="offline-whisper">
          <h2>Offline Whisper transcription <span className="section-tag">On-device · Whisper</span></h2>
          <p className="muted small">
            Whisper runs entirely inside this browser — speech never leaves this device, and no API key or internet
            connection is needed while listening. The model downloads once from Hugging Face and stays in this browser’s
            cache until you remove it. Pick <strong>Whisper local</strong> in the speech engine selector on the Listen
            page.
          </p>
          {whisperBackendInfo && (
            <p className="muted small engine-hint">
              This browser runs Whisper on{' '}
              <strong>{whisperBackendInfo.backend === 'webgpu' ? 'WebGPU (graphics card)' : 'WebAssembly (CPU)'}</strong>
              .
              {whisperBackendInfo.backend === 'webgpu'
                ? ' If WebGPU is unavailable at runtime, Whisper falls back to the WebAssembly build when it is downloaded.'
                : whisperBackendInfo.webGpuAvailable
                  ? ''
                  : ' WebGPU is not available in this browser, so the smaller quantised WebAssembly build is used.'}
              {!whisperBackendInfo.crossOriginIsolated &&
                ' Cross-origin isolation headers are missing, so WebAssembly runs single-threaded (slower).'}
            </p>
          )}

          <div className="field-row">
            <label htmlFor="whisper-model" className="field-label">
              Offline Whisper model
            </label>
            <select
              id="whisper-model"
              value={whisperModel}
              onChange={e => handleWhisperModelChange(e.target.value as WhisperLocalModelId)}
              disabled={!!whisperDownload || !whisperBackendInfo}
            >
              {WHISPER_LOCAL_MODELS.map(m => {
                const bytes = whisperBackendInfo ? whisperModelSizeBytes(m.id, whisperBackendInfo.backend) : null;
                return (
                  <option key={m.id} value={m.id}>
                    {m.label} — {m.description}
                    {bytes !== null ? ` (${formatWhisperSize(bytes)} download)` : ''}
                  </option>
                );
              })}
            </select>
            <p className="muted small">
              Base English is the default: fast enough to keep up with live preaching on most laptops and accurate on
              clean speech. Small English is more accurate with hard book names and background noise, but it is larger
              and needs a fast GPU to keep up in real time (on WebAssembly it will lag behind speech). Both stay on this
              device and can be switched at any time.
            </p>
          </div>

          {whisperCacheError ? (
            <p className="inline-note warn" role="alert">
              {whisperCacheError}
            </p>
          ) : !whisperPrimary && whisperChecking ? (
            <p className="muted small">Checking downloaded models…</p>
          ) : whisperPrimary ? (
            <div className="whisper-status">
              {whisperPrimary.ready ? (
                <p className="inline-note success small-note" role="status">
                  Downloaded — ready on this device ({formatWhisperSize(whisperPrimary.totalBytes)}).
                </p>
              ) : (
                <p className="inline-note small-note" role="status">
                  Not downloaded yet.{' '}
                  {whisperPrimary.cachedBytes > 0
                    ? `${formatWhisperSize(whisperPrimary.cachedBytes)} of ${formatWhisperSize(whisperPrimary.totalBytes)} is already cached — the download resumes from there.`
                    : `One-time download: ${formatWhisperSize(whisperPrimary.totalBytes)}.`}
                </p>
              )}

              {whisperBackendInfo?.backend === 'webgpu' && whisperFallback && (
                <p className="muted small engine-hint">
                  WebAssembly fallback (used automatically if WebGPU fails):{' '}
                  {whisperFallback.ready
                    ? `downloaded (${formatWhisperSize(whisperFallback.totalBytes)}).`
                    : `not downloaded (${formatWhisperSize(whisperFallback.totalBytes)}).`}
                </p>
              )}

              {!whisperDownload && (
                <div className="preview-actions">
                  {!whisperPrimary.ready && (
                    <button
                      type="button"
                      className="btn btn-primary btn-small"
                      onClick={() => void handleWhisperDownload(whisperModel, whisperBackendInfo?.backend ?? 'wasm')}
                      disabled={!whisperBackendInfo || whisperChecking}
                    >
                      {whisperPrimary.cachedBytes > 0
                        ? `Resume download (${formatWhisperSize(whisperPrimary.totalBytes)})`
                        : `Download ${whisperModelLabel(whisperModel)} (${formatWhisperSize(whisperPrimary.totalBytes)})`}
                    </button>
                  )}
                  {whisperBackendInfo?.backend === 'webgpu' &&
                    whisperPrimary.ready &&
                    whisperFallback &&
                    !whisperFallback.ready && (
                      <button
                        type="button"
                        className="btn btn-outline btn-small"
                        onClick={() => void handleWhisperDownload(whisperModel, 'wasm')}
                      >
                        Download WebAssembly fallback ({formatWhisperSize(whisperFallback.totalBytes)})
                      </button>
                    )}
                  {(whisperPrimary.ready ||
                    whisperPrimary.cachedBytes > 0 ||
                    (whisperFallback?.cachedBytes ?? 0) > 0) && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => void handleWhisperRemove(whisperModel)}
                    >
                      Remove downloaded files
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : null}

          {whisperDownload && (
            <div className="whisper-download">
              <div className="whisper-download-head">
                <span>
                  Downloading {whisperModelLabel(whisperDownload.modelId)}
                  {whisperDownload.backend === 'wasm' && whisperBackendInfo?.backend === 'webgpu'
                    ? ' WebAssembly fallback'
                    : ''}
                  …
                </span>
                <strong>{whisperDownload.percent}%</strong>
              </div>
              <div
                className="model-progress"
                role="progressbar"
                aria-label="Downloading offline Whisper model"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={whisperDownload.percent}
              >
                <div
                  className="model-progress-fill"
                  style={{ width: `${Math.max(whisperDownload.percent, 2)}%` }}
                />
              </div>
              <div className="whisper-download-meta">
                <span>
                  {formatWhisperSize(whisperDownload.loadedBytes)} of {formatWhisperSize(whisperDownload.totalBytes)}
                  {whisperDownload.filePath ? ` · ${whisperDownload.filePath.split('/').pop()}` : ''}
                </span>
                <button type="button" className="btn btn-outline btn-small" onClick={handleWhisperCancel}>
                  Cancel download
                </button>
              </div>
              <p className="muted small">
                Keep this tab open while the model downloads. Cancelling keeps the files that already finished, so the
                next download resumes from them.
              </p>
            </div>
          )}

          {whisperNotice && (
            <p
              className={`inline-note small-note ${whisperNotice.kind === 'ok' ? 'success' : whisperNotice.kind === 'warn' ? 'warn' : ''}`}
              role={whisperNotice.kind === 'warn' ? 'alert' : 'status'}
            >
              {whisperNotice.text}
            </p>
          )}

          <p className="muted small">
            Models are ONNX conversions of OpenAI’s Whisper (MIT) published by{' '}
            <span className="mono">onnx-community</span> on Hugging Face. Only the selected model’s files are downloaded,
            straight into this browser’s Cache Storage; nothing is uploaded. Removing the files frees the space
            immediately.
          </p>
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
            Groq console; for long services use Whisper local or Vosk (offline), or a paid Groq plan.
          </p>
        </section>

        <section className="panel settings-section">
          <h2>Speech diagnostics <span className="section-tag">Mic &amp; recognition check</span></h2>
          <p className="muted small">
            Live listening works offline with <strong>Whisper local</strong> — OpenAI’s Whisper runs entirely on this
            device (WebGPU when available, WebAssembly otherwise) after a one-time model download — or with{' '}
            <strong>Vosk (offline)</strong>, a small bundled 41 MB English model that loads quickly. Optionally,{' '}
            <strong>Groq Whisper large-v3 (cloud)</strong> sends short speech clips to Groq using your API key. For
            reliable live results, open SermonPres directly in a desktop browser (not inside an in-app or embedded
            browser) and allow microphone permission.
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
                <span>Whisper local engine (WebAssembly, Cache Storage, Web Audio)</span>
                <strong className={diag.whisperSupported ? 'diag-ok' : 'diag-bad'}>
                  {diag.whisperSupported ? 'Available' : 'Not available'}
                </strong>
              </li>
              <li>
                <span>Whisper acceleration</span>
                <strong className={diag.webGpuAvailable ? 'diag-ok' : ''}>
                  {diag.webGpuAvailable
                    ? 'WebGPU'
                    : `WebAssembly (${diag.wasmThreads} thread${diag.wasmThreads === 1 ? '' : 's'}${diag.crossOriginIsolated ? '' : ', not cross-origin isolated'})`}
                </strong>
              </li>
              <li>
                <span>Offline Whisper model ({whisperModelLabel(diag.whisperModel)})</span>
                <strong
                  className={
                    diag.whisperModelReady === 'ready'
                      ? 'diag-ok'
                      : diag.whisperModelReady === 'missing'
                        ? 'diag-bad'
                        : ''
                  }
                >
                  {diag.whisperModelReady === 'ready'
                    ? `Downloaded (${formatWhisperSize(whisperModelSizeBytes(diag.whisperModel, diag.whisperBackend))}, ${diag.whisperBackend === 'webgpu' ? 'WebGPU' : 'WebAssembly'})`
                    : diag.whisperModelReady === 'missing'
                      ? 'Not downloaded'
                      : 'Could not check'}
                </strong>
              </li>
              {diag.whisperBackend === 'webgpu' && (
                <li>
                  <span>Whisper WebAssembly fallback</span>
                  <strong
                    className={
                      diag.whisperWasmFallback === 'ready'
                        ? 'diag-ok'
                        : diag.whisperWasmFallback === 'missing'
                          ? 'diag-bad'
                          : ''
                    }
                  >
                    {diag.whisperWasmFallback === 'ready'
                      ? 'Downloaded'
                      : diag.whisperWasmFallback === 'missing'
                        ? 'Not downloaded'
                        : 'Could not check'}
                  </strong>
                </li>
              )}
              <li>
                <span>Speech engine selected on Listen page</span>
                <strong>{speechEngineLabel(diag.selectedEngine)}</strong>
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
            <li><strong>Whisper local (offline)</strong> runs OpenAI’s Whisper inside a Web Worker on this device, using
            WebGPU when the browser offers it and WebAssembly otherwise. The Base English model is about 168 MB on
            WebGPU (80 MB on WebAssembly) and downloads once into this browser’s Cache Storage; Small English is larger
            (about 412 MB / 252 MB) and more accurate in noise, but needs a fast GPU to keep up. Audio never leaves the
            browser, and spread-out references are captured better than with Vosk — a short pause between chapter and
            verse is still one clip. Whisper is not streaming, so expect a few seconds of delay before each phrase
            appears under “Heard”.</li>
            <li><strong>Vosk (offline fallback)</strong> runs speech recognition entirely on this device in a Web Worker
            using WebAssembly. The English model is bundled at{' '}
            <span className="mono">models/vosk-model-small-en-us-0.15.tar.gz</span> (about 41 MB, downloaded once when you
            first start it). It loads fast and needs no download, but is less accurate than Whisper on hard book names
            and noisy rooms.</li>
            <li><strong>Groq Whisper large-v3 (cloud)</strong> records short speech-only clips in the browser (16 kHz mono
            WAV, up to about 10 seconds each, overlapping slightly) and sends them to Groq for transcription. Audio leaves
            this device and goes to Groq; internet access and your Groq API key are required. Whisper is not streaming,
            so expect a few seconds of delay before each phrase appears under “Heard”.</li>
            <li>Use <strong>Mic check</strong> on the Listen page to pick a microphone and confirm it hears you (live
            level meter) before starting. All engines use the selected microphone directly.</li>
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
