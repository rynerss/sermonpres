import { MIC_DEVICE_KEY } from './micConfig';

export function abortError(): Error {
  try {
    return new DOMException('Aborted', 'AbortError');
  } catch {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return err;
  }
}

export function isAbortError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError';
}

/** Linear-interpolation resample of a Float32Array from one sample rate to another. */
export function resampleFloat32(
  input: Float32Array,
  inputRate: number,
  outputRate: number,
): Float32Array {
  if (inputRate === outputRate) return input;
  const ratio = inputRate / outputRate;
  const outputLength = Math.floor(input.length / ratio);
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(idx0 + 1, input.length - 1);
    const frac = srcPos - idx0;
    output[i] = input[idx0] * (1 - frac) + input[idx1] * frac;
  }
  return output;
}

export function concatFloat32Arrays(parts: Float32Array[]): Float32Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const output = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

export function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore
    }
  }
}

function getSavedMicDeviceId(): string {
  try {
    return localStorage.getItem(MIC_DEVICE_KEY) ?? '';
  } catch {
    return '';
  }
}

/** Opens the microphone chosen under "Mic check" (falling back to the default input once). */
export async function openMicrophoneStream(): Promise<MediaStream> {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md?.getUserMedia) {
    throw Object.assign(new Error('Microphone access is not available here.'), { name: 'NotSupportedError' });
  }

  const saved = getSavedMicDeviceId();
  const physicalId = saved && saved !== 'default' && saved !== 'communications' ? saved : '';
  const base: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  };
  try {
    return await md.getUserMedia({
      audio: physicalId ? { ...base, deviceId: { exact: physicalId } } : base,
      video: false,
    });
  } catch (err) {
    const name = err && typeof err === 'object' ? (err as { name?: string }).name : '';
    // A remembered device may have been unplugged — fall back to the default input once.
    if (physicalId && (name === 'OverconstrainedError' || name === 'NotFoundError' || name === 'DevicesNotFoundError')) {
      return await md.getUserMedia({ audio: base, video: false });
    }
    throw err;
  }
}

export function explainMicError(err: unknown): string {
  const name = err && typeof err === 'object' ? (err as { name?: string }).name ?? '' : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'Microphone access was blocked. Allow microphone permission for this site (icon in the address bar), then click Start listening again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No microphone was found. Connect one, then click Start listening again — or type what was said below.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The microphone could not be opened — another app may be using it. Close that app (or choose another microphone under Mic check), then try again.';
    case 'OverconstrainedError':
      return 'The saved microphone is not available. Choose another input under Mic check, then click Start listening again.';
    case 'NotSupportedError':
      return 'Microphone access is not available here. Open this page directly in Chrome, Edge, Firefox or Safari on https:// or localhost — or type what was said below.';
    case 'AbortError':
      return 'The microphone request was interrupted. Click Start listening again.';
    default:
      return err instanceof Error && err.message ? err.message : 'Could not open the microphone.';
  }
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

/**
 * Encodes mono float samples as a 16-bit PCM WAV file (44-byte RIFF header).
 * Groq recommends 16 kHz mono WAV for the lowest transcription latency.
 */
export function encodeWavBytes(samples: Float32Array, sampleRate: number): Uint8Array {
  const numSamples = samples.length;
  const bytesPerSample = 2;
  const dataSize = numSamples * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true); // byte rate
  view.setUint16(32, bytesPerSample, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const raw = samples[i];
    const clamped = raw > 1 ? 1 : raw < -1 ? -1 : raw;
    const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
    view.setInt16(offset, int16, true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

export function encodeWavBlob(samples: Float32Array, sampleRate: number): Blob {
  return new Blob([encodeWavBytes(samples, sampleRate)], { type: 'audio/wav' });
}
