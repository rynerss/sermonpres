import TopBar from '../../components/TopBar';
import { useApp } from '../../store';

export default function HistoryView() {
  const { history, removeHistory, clearHistory } = useApp();

  return (
    <div className="app-shell">
      <TopBar />
      <main className="page-narrow">
        <div className="page-head">
          <div>
            <div className="eyebrow">Session archive</div>
            <h1>Verse history</h1>
            <p className="muted">Recent detections are saved in this browser only.</p>
          </div>
          {history.length > 0 && (
            <button type="button" className="btn btn-outline btn-small" onClick={clearHistory}>
              Clear all
            </button>
          )}
        </div>

        {history.length === 0 ? (
          <div className="panel empty-state">
            <div className="placeholder-glyph" aria-hidden="true">✦</div>
            <h2>Nothing detected yet</h2>
            <p>Start listening on the Listen page, or type a reference, and detections will appear here.</p>
          </div>
        ) : (
          <ul className="history-list">
            {history.map(entry => (
              <li key={entry.id} className="history-item panel">
                <div className="history-head">
                  <div>
                    <div className="history-ref">{entry.label}</div>
                    <div className="history-meta">
                      <span className="badge-abbrev">{entry.translationAbbrev}</span>
                      <span className={`source-badge ${entry.source}`}>
                        {entry.source === 'reference' ? 'Spoken reference' : `Suggested topic${entry.topic ? ` · ${entry.topic}` : ''}`}
                      </span>
                      <span className="muted small">{new Date(entry.timestamp).toLocaleString()}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => removeHistory(entry.id)}
                    aria-label={`Delete ${entry.label}`}
                  >
                    Delete
                  </button>
                </div>
                {entry.textPreview && <p className="history-preview">{entry.textPreview}{entry.textPreview.length >= 500 ? '…' : ''}</p>}
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
