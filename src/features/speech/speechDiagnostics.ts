import { getAudioContextCtor, isVoskSupported, VOSK_MODEL_URL } from './voskConfig';
import { GROQ_MODELS_URL, groqModelLabel, loadGroqConfig } from './groqConfig';

export interface SpeechDiagnostics {
  browser: string;
  online: boolean;
  secureContext: boolean;
  /** Web Workers, WebAssembly, Web Audio, getUserMedia — Vosk offline engine */
  voskSupported: boolean;
  /** whether the bundled Vosk model archive can be reached on this server */
  voskModel: 'available' | 'missing' | 'unknown';
  /** whether a Groq API key is saved in this browser */
  groqKeySaved: boolean;
  /** selected Groq Whisper model id */
  groqModel: string;
  /** whether api.groq.com responds from this browser (unauthenticated probe) */
  groqApi: 'reachable' | 'unreachable' | 'unknown';
  microphoneApi: boolean;
  permission: 'granted' | 'prompt' | 'denied' | 'unknown';
  inputDevices: number;
  embeddedFrame: boolean;
  workerApi: boolean;
  webAssembly: boolean;
  audioContext: boolean;
}

/** Short, human-readable browser + OS summary from a user agent string. */
export function describeBrowser(ua: string): string {
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /Android/i.test(ua)
      ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
      ? 'iOS'
    : /Mac OS X|Macintosh/i.test(ua)
      ? 'macOS'
    : /Linux/i.test(ua)
      ? 'Linux'
    : '';
  const pick = (re: RegExp) => ua.match(re)?.[1] ?? '';
  let name = '';
  const edge = pick(/Edg\/([\d.]+)/);
  const opera = pick(/OPR\/([\d.]+)/);
  const chrome = pick(/Chrome\/([\d.]+)/);
  const firefox = pick(/Firefox\/([\d.]+)/);
  const safari = pick(/Version\/([\d.]+).*Safari/);
  if (edge) name = `Edge ${edge.split('.')[0]}`;
  else if (opera) name = `Opera ${opera.split('.')[0]}`;
  else if (chrome) name = `Chrome ${chrome.split('.')[0]}`;
  else if (firefox) name = `Firefox ${firefox.split('.')[0]}`;
  else if (safari) name = `Safari ${safari.split('.')[0]}`;
  else name = 'Unknown browser';
  return os ? `${name} on ${os}` : name;
}

async function queryMicrophonePermission(): Promise<SpeechDiagnostics['permission']> {
  try {
    if (!navigator.permissions?.query) return 'unknown';
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    return status.state as SpeechDiagnostics['permission'];
  } catch {
    return 'unknown';
  }
}

async function countInputs(): Promise<number> {
  try {
    if (!navigator.mediaDevices?.enumerateDevices) return 0;
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'audioinput').length;
  } catch {
    return 0;
  }
}

async function probeVoskModel(): Promise<SpeechDiagnostics['voskModel']> {
  if (typeof fetch !== 'function') return 'unknown';
  const ac = new AbortController();
  const timer = window.setTimeout(() => ac.abort(), 5000);
  try {
    const res = await fetch(VOSK_MODEL_URL, { method: 'HEAD', signal: ac.signal, cache: 'no-store' });
    return res.ok ? 'available' : 'missing';
  } catch {
    return 'unknown';
  } finally {
    window.clearTimeout(timer);
  }
}

async function probeGroqApi(): Promise<SpeechDiagnostics['groqApi']> {
  if (typeof fetch !== 'function') return 'unknown';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'unreachable';
  const ac = new AbortController();
  const timer = window.setTimeout(() => ac.abort(), 5000);
  try {
    // Unauthenticated on purpose: any HTTP response (typically 401) means the API is reachable.
    await fetch(GROQ_MODELS_URL, { method: 'GET', signal: ac.signal, cache: 'no-store' });
    return 'reachable';
  } catch {
    return 'unreachable';
  } finally {
    window.clearTimeout(timer);
  }
}

export async function collectSpeechDiagnostics(): Promise<SpeechDiagnostics> {
  let embeddedFrame = false;
  try {
    embeddedFrame = window.self !== window.top;
  } catch {
    embeddedFrame = true;
  }
  const voskSupported = isVoskSupported();
  const workerApi = typeof Worker !== 'undefined';
  const webAssembly = typeof WebAssembly !== 'undefined';
  const audioContext = getAudioContextCtor() !== null;
  const groqConfig = loadGroqConfig();
  const [permission, inputDevices, voskModel, groqApi] = await Promise.all([
    queryMicrophonePermission(),
    countInputs(),
    voskSupported ? probeVoskModel() : Promise.resolve<SpeechDiagnostics['voskModel']>('unknown'),
    probeGroqApi(),
  ]);
  return {
    browser: describeBrowser(navigator.userAgent),
    online: typeof navigator.onLine === 'boolean' ? navigator.onLine : true,
    secureContext: !!window.isSecureContext,
    voskSupported,
    voskModel,
    groqKeySaved: groqConfig.apiKey.length > 0,
    groqModel: groqConfig.model,
    groqApi,
    microphoneApi: !!navigator.mediaDevices?.getUserMedia,
    permission,
    inputDevices,
    embeddedFrame,
    workerApi,
    webAssembly,
    audioContext,
  };
}

export function diagnosticsReport(d: SpeechDiagnostics): string {
  const voskModelLabel =
    d.voskModel === 'available'
      ? `available (${VOSK_MODEL_URL})`
      : d.voskModel === 'missing'
        ? `missing (expected at ${VOSK_MODEL_URL})`
        : 'unknown';
  const groqApiLabel =
    d.groqApi === 'reachable' ? 'reachable' : d.groqApi === 'unreachable' ? 'unreachable (offline or blocked)' : 'unknown';
  return [
    `SermonPres diagnostics — ${new Date().toLocaleString()}`,
    `Browser: ${d.browser}`,
    `Online: ${d.online ? 'yes' : 'no'}`,
    `Secure context (https/localhost): ${d.secureContext ? 'yes' : 'no'}`,
    `Vosk offline engine (Worker=${d.workerApi ? 'yes' : 'no'}, WebAssembly=${d.webAssembly ? 'yes' : 'no'}, AudioContext=${d.audioContext ? 'yes' : 'no'}, getUserMedia=${d.microphoneApi ? 'yes' : 'no'}): ${d.voskSupported ? 'available' : 'unavailable'}`,
    `Vosk model file: ${voskModelLabel}`,
    `Groq Whisper (cloud): ${d.groqKeySaved ? `key saved (${groqModelLabel(d.groqModel)})` : 'no API key saved'}`,
    `Groq API: ${groqApiLabel}`,
    `Microphone permission: ${d.permission}`,
    `Audio input devices: ${d.inputDevices}`,
    `Inside an iframe: ${d.embeddedFrame ? 'yes' : 'no'}`,
  ].join('\n');
}
