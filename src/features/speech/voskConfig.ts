/** File name of the bundled Vosk English model (served from public/models/). */
export const VOSK_MODEL_FILE = 'vosk-model-small-en-us-0.15.tar.gz';

/** Sample rate the bundled vosk-model-small-en-us-0.15 model was trained on. */
export const VOSK_SAMPLE_RATE = 16_000;

/** Public URL of the Vosk model archive, respecting Vite's base path. */
export const VOSK_MODEL_URL = `${(import.meta.env.BASE_URL || '/').replace(/\/?$/, '/')}models/${VOSK_MODEL_FILE}`;

export type AudioContextCtor = typeof AudioContext;

export function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/** Capabilities needed by the on-device Vosk engine (no network required). */
export function isVoskSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof Worker !== 'undefined' &&
    typeof WebAssembly !== 'undefined' &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    getAudioContextCtor() !== null &&
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia
  );
}
