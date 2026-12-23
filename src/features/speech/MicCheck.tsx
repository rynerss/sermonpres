import { useMicCheck } from './useMicCheck';

/**
 * "Mic check" control: pick an audio input, open it and watch a live level
 * meter so you can confirm the microphone actually hears you before relying
 * on live listening.
 */
export default function MicCheck() {
  const {
    supported,
    devices,
    selectedId,
    selectDevice,
    testing,
    live,
    level,
    speaking,
    signalSeen,
    error,
    startTest,
    stopTest,
  } = useMicCheck();

  const selectedInList = devices.some(d => d.deviceId === selectedId);
  const selectable = devices.filter(d => d.deviceId !== 'default');
  const physicalSelected = !!selectedId && selectedId !== 'default' && selectedId !== 'communications';

  let status = '';
  if (testing) {
    if (!live) status = 'Waiting for microphone permission…';
    else if (speaking) status = 'Sound detected — your microphone is working.';
    else if (signalSeen) status = 'Microphone is working — quiet right now.';
    else status = 'Microphone is on — say something or tap the mic to test input.';
  }

  return (
    <section className="mic-check" aria-label="Microphone check">
      <div className="mic-check-row">
        <label htmlFor="mic-device" className="mic-check-label">
          Mic check
        </label>
        <select
          id="mic-device"
          className="mic-device-select"
          value={selectedId}
          onChange={e => selectDevice(e.target.value)}
          disabled={!supported}
          aria-label="Microphone to test"
        >
          <option value="">System default microphone</option>
          {selectedId && !selectedInList && (
            <option value={selectedId}>Previously chosen microphone</option>
          )}
          {selectable.map(d => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-outline btn-small"
          onClick={testing ? stopTest : startTest}
          disabled={!supported}
          aria-pressed={testing}
        >
          {testing ? 'Stop test' : 'Test mic'}
        </button>
      </div>

      {testing && (
        <div className="mic-meter-block">
          <div
            className={`mic-meter ${speaking ? 'is-hot' : ''}`}
            role="meter"
            aria-label="Microphone input level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={live ? level : 0}
          >
            <div
              className="mic-meter-fill"
              style={{ width: `${live ? Math.max(level, 2) : 0}%` }}
            />
          </div>
          <div
            className={`mic-status-text ${speaking ? 'hot' : signalSeen ? 'ok' : ''}`}
            role="status"
          >
            {status}
          </div>
        </div>
      )}

      {error && (
        <p className="inline-note warn small-note" role="alert">
          {error}
        </p>
      )}

      {!supported && !error && (
        <p className="mic-check-note muted small">
          Microphone testing needs Chrome or Edge on a secure page (<span className="mono">https://</span> or{' '}
          <span className="mono">localhost</span>).
        </p>
      )}

      {physicalSelected && (
        <p className="mic-check-note muted small">
          Live listening uses the microphone selected here.
        </p>
      )}
    </section>
  );
}
