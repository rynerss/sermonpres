import { useCallback, useEffect, useRef, useState } from 'react';
import type { DisplayedVerse } from '../speech/ListenView';
import { loadPresenterPrefs, type PresenterPrefs } from '../../lib/presenterPrefs';

const SETTINGS_CHANNEL = 'sermonpres-presenter-settings';

export default function PresenterView() {
  const [verse, setVerse] = useState<DisplayedVerse | null>(null);
  const [connected, setConnected] = useState(false);
  const [blank, setBlank] = useState(false);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const settingsChannelRef = useRef<BroadcastChannel | null>(null);
  const prefsRef = useRef<PresenterPrefs>(loadPresenterPrefs());

  // ---- Verse sync over BroadcastChannel ----
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel('sermonpres-presenter');
    channelRef.current = ch;
    ch.onmessage = ev => {
      if (ev.data?.type === 'verse') {
        setConnected(true);
        const v = ev.data.verse as DisplayedVerse | null;
        setVerse(v);
      }
    };
    ch.postMessage({ type: 'sync-request' });
    const onFocus = () => ch.postMessage({ type: 'sync-request' });
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      ch.close();
      channelRef.current = null;
    };
  }, []);

  // ---- Real-time settings updates from the main window ----
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(SETTINGS_CHANNEL);
    settingsChannelRef.current = ch;
    ch.onmessage = ev => {
      if (ev.data?.type === 'presenter-settings') {
        prefsRef.current = ev.data.prefs;
        applyStyles(prefsRef.current);
      }
    };
    return () => {
      ch.close();
      settingsChannelRef.current = null;
    };
  }, []);

  // ---- Apply saved styles on mount ----
  useEffect(() => {
    applyStyles(prefsRef.current);
  }, []);

  const applyStyles = useCallback((prefs: PresenterPrefs) => {
    const root = document.documentElement;
    root.style.setProperty('--sp-bg-color', prefs.backgroundColor);
    root.style.setProperty('--sp-text-color', prefs.textColor);
    root.style.setProperty('--sp-accent-color', prefs.accentColor);
    root.style.setProperty('--sp-font-size', String(prefs.fontSize));

    const el = document.querySelector('.presenter') as HTMLElement | null;
    if (!el) return;

    if (prefs.backgroundType === 'image' && prefs.backgroundImageUrl) {
      el.style.backgroundImage = `url(${prefs.backgroundImageUrl})`;
      el.style.backgroundSize = 'cover';
      el.style.backgroundPosition = 'center';
      el.style.backgroundRepeat = 'no-repeat';
    } else if (prefs.backgroundType === 'gradient') {
      el.style.backgroundImage =
        'linear-gradient(135deg, ' + prefs.backgroundColor + ', #2a2218)';
      el.style.backgroundSize = 'cover';
      el.style.backgroundPosition = 'center';
      el.style.backgroundRepeat = 'no-repeat';
    } else {
      el.style.backgroundImage = 'none';
      el.style.backgroundSize = '';
      el.style.backgroundPosition = '';
      el.style.backgroundRepeat = '';
    }
    el.style.backgroundColor = prefs.backgroundType === 'solid' ? prefs.backgroundColor : '';
    el.style.color = prefs.textColor;
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        setBlank(b => !b);
      } else if (e.key === '+' || e.key === '=' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = Math.min(1.6, Math.round((prefsRef.current.fontSize + 0.08) * 100) / 100);
        prefsRef.current = { ...prefsRef.current, fontSize: next };
        applyStyles(prefsRef.current);
      } else if (e.key === '-' || e.key === '_' || e.key === 'ArrowDown') {
        e.preventDefault();
        const next = Math.max(0.65, Math.round((prefsRef.current.fontSize - 0.08) * 100) / 100);
        prefsRef.current = { ...prefsRef.current, fontSize: next };
        applyStyles(prefsRef.current);
      } else if (e.key === '0') {
        e.preventDefault();
        prefsRef.current = { ...prefsRef.current, fontSize: 1 };
        applyStyles(prefsRef.current);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [applyStyles]);

  if (blank) {
    return (
      <div className="presenter presenter-blank" onClick={() => setBlank(false)}>
        <div className="presenter-blank-hint">Presentation paused — press Space or click to resume</div>
      </div>
    );
  }

  const style = {
    fontSize: `calc(clamp(2rem, 3.6vw, 4.25rem) * ${prefsRef.current.fontSize})`,
  };

  return (
    <div className="presenter">
      <div className="presenter-topbar">
        <span className="presenter-brand">SermonPres · Presenter</span>
        <span className="presenter-controls">
          <button type="button" className="presenter-btn" onClick={() => {
            const next = Math.max(0.65, prefsRef.current.fontSize - 0.08);
            prefsRef.current = { ...prefsRef.current, fontSize: next };
            applyStyles(prefsRef.current);
          }} aria-label="Decrease text size">A−</button>
          <button type="button" className="presenter-btn" onClick={() => {
            prefsRef.current = { ...prefsRef.current, fontSize: 1 };
            applyStyles(prefsRef.current);
          }} aria-label="Reset text size">A</button>
          <button type="button" className="presenter-btn" onClick={() => {
            const next = Math.min(1.6, prefsRef.current.fontSize + 0.08);
            prefsRef.current = { ...prefsRef.current, fontSize: next };
            applyStyles(prefsRef.current);
          }} aria-label="Increase text size">A+</button>
          <button type="button" className="presenter-btn" onClick={() => setBlank(true)}>Blank (Space)</button>
        </span>
      </div>

      {verse ? (
        <main className="presenter-stage" aria-live="polite">
          <div className="presenter-reference-large">{verse.label}</div>
          <div className="presenter-meta">
            {verse.translationAbbrev}
            {verse.source === 'topic' ? ` · Suggested topic${verse.topic ? `: ${verse.topic}` : ''}` : ' · Spoken reference'}
          </div>
          <div
            className="presenter-text"
            style={style}
          >
            {verse.verses.length === 0 ? (
              <p className="presenter-missing">This passage isn’t included in {verse.translationAbbrev}.</p>
            ) : (
              verse.verses.map((v, idx) => (
                <p key={`${v.chapter}-${v.verse}-${idx}`} className="presenter-line">
                  {verse.verses.length > 1 && <sup className="presenter-verse-num">{v.verse}</sup>}
                  {v.text}
                </p>
              ))
            )}
          </div>
          {verse.notice && <p className="presenter-notice">{verse.notice}</p>}
        </main>
      ) : (
        <main className="presenter-stage presenter-waiting">
          <div className="presenter-reference-large">Waiting for a verse</div>
          <p className="presenter-waiting-text">
            Keep the Listen window open and start listening. Detected references appear here automatically.
          </p>
          {!connected && (
            <p className="presenter-waiting-hint">
              No listener connection yet — open the Presenter button from the Listen page.
            </p>
          )}
        </main>
      )}

      <footer className="presenter-footer">
        <span>Space: blank</span>
        <span>↑ / ↓: text size</span>
        <span>0: reset</span>
      </footer>
    </div>
  );
}
