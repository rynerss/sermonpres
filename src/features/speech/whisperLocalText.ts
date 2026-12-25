import {
  formatWhisperSize,
  whisperModelLabel,
  whisperModelSizeBytes,
  type WhisperBackend,
  type WhisperLocalModelId,
} from './whisperLocalConfig';
import { WhisperLocalError } from './whisperLocalModels';

/** Removes Whisper's non-speech annotations so they never reach the reference parser. */
export function cleanWhisperTranscript(raw: string): string {
  return String(raw ?? '')
    .replace(/\[[^\]\n]{0,40}\]/g, ' ')
    .replace(/\((?:blank_audio|silence|music|inaudible|applause|laughter|background noise|no speech)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function whisperModelMissingMessage(modelId: WhisperLocalModelId, backend: WhisperBackend): string {
  const label = whisperModelLabel(modelId);
  const size = formatWhisperSize(whisperModelSizeBytes(modelId, backend));
  return `Offline Whisper (${label}) isn't downloaded yet. Open Settings → Offline Whisper to download it (about ${size}, one time) — or switch to Vosk.`;
}

function firstLine(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : 'unknown error';
  const line =
    raw
      .split('\n')
      .map(part => part.trim())
      .find(Boolean) ?? 'unknown error';
  return line.length > 220 ? `${line.slice(0, 217)}…` : line;
}

/** Turns runtime/download failures into a short, actionable sentence. */
export function explainWhisperLocalError(err: unknown): string {
  if (err instanceof WhisperLocalError) return err.message;
  const msg = firstLine(err);
  const lower = msg.toLowerCase();
  if (
    /out of memory|outofmemory|allocation|maxbuffersize|maxstoragebuffer|device .*lost|device lost|webgpu|shader|requestadapter|create.*device/.test(
      lower,
    )
  ) {
    return `Offline Whisper hit a graphics/WebGPU problem: ${msg}. Close other graphics-heavy tabs, choose the Base model, or switch to Vosk and type what was said.`;
  }
  if (/failed to fetch|networkerror|network error|load failed|could not locate file/.test(lower)) {
    return 'Offline Whisper could not read its model files from browser storage. Re-download the model in Settings, or check that site data is allowed for this page.';
  }
  return `Offline Whisper stopped: ${msg}. Click Start listening to try again, or switch to Vosk.`;
}
