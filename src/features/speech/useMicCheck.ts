import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MIC_DEVICE_KEY } from './micConfig';

export { MIC_DEVICE_KEY } from './micConfig';

/** Smoothed meter level (0-100) above which input counts as voice/sound. */
const SPEAK_THRESHOLD = 16;
const SPEAK_HOLD_MS = 500;

export interface MicDevice {
  deviceId: string;
  label: string;
}

export interface UseMicCheckResult {
  supported: boolean;
  devices: MicDevice[];
  selectedId: string;
  selectDevice: (id: string) => void;
  testing: boolean;
  /** true once the stream + analyser are actually running */
  live: boolean;
  level: number;
  speaking: boolean;
  signalSeen: boolean;
  error: string | null;
  startTest: () => void;
  stopTest: () => void;
}

function deviceRank(deviceId: string): number {
  if (deviceId === 'default') return 0;
  if (deviceId === 'communications') return 1;
  return 2;
}

function deviceLabel(d: MediaDeviceInfo, index: number): string {
  const label = d.label?.trim();
  if (label) return label;
  if (d.deviceId === 'default') return 'System default microphone';
  if (d.deviceId === 'communications') return 'Default communications microphone';
  return `Microphone ${index + 1}`;
}

function explainMicError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : (err as { name?: string } | null)?.name ?? '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'Microphone permission was blocked. Allow microphone access for this page (icon in the address bar), then test again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return 'That microphone is not available. Connect a microphone or choose another input from the list.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The microphone could not be opened — another app may be using it. Close that app and test again.';
    case 'AbortError':
      return 'The microphone request was interrupted. Try again.';
    default:
      return err instanceof Error && err.message ? err.message : 'Could not open the microphone.';
  }
}

/**
 * Microphone check: lists audio input devices, opens the chosen one with
 * getUserMedia and measures its live input level so the user can confirm the
 * mic is actually picking up sound before going live.
 */
export function useMicCheck(): UseMicCheckResult {
  const supported = useMemo(
    () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia,
    [],
  );

  const [devices, setDevices] = useState<MicDevice[]>([]);
  const [selectedId, setSelectedId] = useState<string>(() => {
    try {
      return localStorage.getItem(MIC_DEVICE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [testing, setTesting] = useState(false);
  const [live, setLive] = useState(false);
  const [level, setLevel] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [signalSeen, setSignalSeen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const genRef = useRef(0);
  const activeRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const persistSelected = useCallback((id: string) => {
    setSelectedId(id);
    try {
      if (id) localStorage.setItem(MIC_DEVICE_KEY, id);
      else localStorage.removeItem(MIC_DEVICE_KEY);
    } catch {
      // Storage may be unavailable (private mode) — selection still works for this session.
    }
  }, []);

  /** Stops capture without touching React state (safe during unmount). */
  const releaseStream = useCallback(() => {
    genRef.current++;
    activeRef.current = false;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => {
        track.onended = null;
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    if (ctxRef.current) {
      const ctx = ctxRef.current;
      ctxRef.current = null;
      void ctx.close().catch(() => {});
    }
  }, []);

  const stopStreamInternal = useCallback(() => {
    releaseStream();
    setLevel(0);
    setSpeaking(false);
    setLive(false);
  }, [releaseStream]);

  const refreshDevices = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const inputs = all.filter(d => d.kind === 'audioinput');
      const list = inputs
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: deviceLabel(d, i),
          hasLabel: !!d.label?.trim(),
        }))
        .sort((a, b) => deviceRank(a.deviceId) - deviceRank(b.deviceId));
      setDevices(list.map(({ deviceId, label }) => ({ deviceId, label })));
      // Only prune a saved selection once real labels are visible (permission
      // granted). Before that the browser hides physical device ids.
      if (list.some(d => d.hasLabel)) {
        setSelectedId(prev => (prev && !list.some(d => d.deviceId === prev) ? '' : prev));
      }
    } catch (err) {
      console.warn('Could not list microphones:', err);
    }
  }, []);

  const beginTest = useCallback(
    async (targetId: string) => {
      if (!supported) {
        setError('Microphone access is not available here. Use Chrome or Edge on https:// or localhost.');
        return;
      }
      releaseStream();
      const gen = genRef.current;
      setError(null);
      setTesting(true);
      setSignalSeen(false);
      setLevel(0);
      setSpeaking(false);
      setLive(false);

      try {
        const physicalId =
          targetId && targetId !== 'default' && targetId !== 'communications' ? targetId : null;
        const audio: MediaTrackConstraints = {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(physicalId ? { deviceId: { exact: physicalId } } : {}),
        };
        const stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
        if (gen !== genRef.current) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        streamRef.current = stream;

        const track = stream.getAudioTracks()[0];
        const actualId = track?.getSettings?.().deviceId;
        void refreshDevices();
        // When the system default was tested, reveal which physical mic it resolved to.
        if (!physicalId && actualId && actualId !== 'default' && actualId !== 'communications') {
          persistSelected(actualId);
        }

        const Ctor: typeof AudioContext | undefined =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) throw new Error('Audio level analysis is not available in this browser.');
        const ctx = new Ctor();
        ctxRef.current = ctx;
        if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
        if (gen !== genRef.current) return;

        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.3;
        source.connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);

        const onTrackEnded = () => {
          if (gen !== genRef.current) return;
          stopStreamInternal();
          setTesting(false);
          setError('The microphone was disconnected. Reconnect it or choose another input.');
        };
        track?.addEventListener('ended', onTrackEnded, { once: true });

        activeRef.current = true;
        setLive(true);

        let smooth = 0;
        let seen = false;
        let lastVoiceAt = 0;
        let lastPaint = 0;

        const tick = (ts: number) => {
          if (!activeRef.current || gen !== genRef.current) return;
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) {
            const x = (buf[i] - 128) / 128;
            sum += x * x;
          }
          const rms = Math.sqrt(sum / buf.length);
          // Map roughly -60 dB (silence) .. -12 dB (loud speech) onto 0..100.
          const db = 20 * Math.log10(rms + 1e-7);
          const pct = Math.max(0, Math.min(100, ((db + 60) / 48) * 100));
          // Fast attack, gentle decay so the meter is easy to read.
          smooth = pct > smooth ? smooth * 0.35 + pct * 0.65 : smooth * 0.88 + pct * 0.12;
          if (smooth >= SPEAK_THRESHOLD) {
            lastVoiceAt = ts;
            if (!seen) {
              seen = true;
              setSignalSeen(true);
            }
          }
          if (ts - lastPaint >= 50) {
            lastPaint = ts;
            setLevel(Math.round(smooth));
            setSpeaking(ts - lastVoiceAt < SPEAK_HOLD_MS);
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch (err) {
        if (gen !== genRef.current) return;
        stopStreamInternal();
        setTesting(false);
        setError(explainMicError(err));
      }
    },
    [supported, releaseStream, stopStreamInternal, refreshDevices, persistSelected],
  );

  const selectDevice = useCallback(
    (id: string) => {
      persistSelected(id);
      // If a test is already running, immediately retest the newly chosen mic.
      if (activeRef.current) void beginTest(id);
    },
    [persistSelected, beginTest],
  );

  const startTest = useCallback(() => {
    void beginTest(selectedId);
  }, [beginTest, selectedId]);

  const stopTest = useCallback(() => {
    stopStreamInternal();
    setTesting(false);
  }, [stopStreamInternal]);

  useEffect(() => {
    void refreshDevices();
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    const onDeviceChange = () => void refreshDevices();
    md?.addEventListener?.('devicechange', onDeviceChange);
    return () => {
      md?.removeEventListener?.('devicechange', onDeviceChange);
      releaseStream();
    };
  }, [refreshDevices, releaseStream]);

  return {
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
  };
}
