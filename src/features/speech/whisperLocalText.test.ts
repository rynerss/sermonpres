import { describe, expect, it } from 'vitest';
import { cleanWhisperTranscript, explainWhisperLocalError, whisperModelMissingMessage } from './whisperLocalText';
import { WhisperLocalError } from './whisperLocalModels';

describe('cleanWhisperTranscript', () => {
  it('removes Whisper annotations and collapses whitespace', () => {
    expect(cleanWhisperTranscript('  [Music]  Turn to   John chapter 3 verse 16  ')).toBe(
      'Turn to John chapter 3 verse 16',
    );
    expect(cleanWhisperTranscript('[BLANK_AUDIO]')).toBe('');
    expect(cleanWhisperTranscript('Read (silence) Romans 8:28 (inaudible)')).toBe('Read Romans 8:28');
  });

  it('keeps normal bracketed Bible text intact and tolerates empty input', () => {
    expect(cleanWhisperTranscript('Psalm 23')).toBe('Psalm 23');
    expect(cleanWhisperTranscript('')).toBe('');
    expect(cleanWhisperTranscript(undefined as unknown as string)).toBe('');
  });
});

describe('whisperModelMissingMessage', () => {
  it('names the model, the Settings location and a size', () => {
    const msg = whisperModelMissingMessage('base.en', 'webgpu');
    expect(msg).toContain('Base English');
    expect(msg).toContain('Settings → Offline Whisper');
    expect(msg).toContain('168 MB');
    expect(msg).toContain('Vosk');
    expect(whisperModelMissingMessage('small.en', 'wasm')).toContain('Small English');
  });
});

describe('explainWhisperLocalError', () => {
  it('passes WhisperLocalError messages through unchanged', () => {
    const err = new WhisperLocalError('storage', 'Disk full.');
    expect(explainWhisperLocalError(err)).toBe('Disk full.');
  });

  it('explains graphics failures with next steps', () => {
    const msg = explainWhisperLocalError(new Error('Failed to create WebGPU device: out of memory'));
    expect(msg).toContain('graphics/WebGPU problem');
    expect(msg).toContain('Base model');
    expect(msg).toContain('Vosk');
  });

  it('explains missing cache files and unknown failures', () => {
    const cacheMsg = explainWhisperLocalError(new Error('Could not locate file "encoder_model_fp16.onnx" in cache.'));
    expect(cacheMsg).toContain('browser storage');
    expect(cacheMsg).toContain('Re-download');
    const unknown = explainWhisperLocalError(new Error('something odd\nsecond line'));
    expect(unknown).toContain('Offline Whisper stopped: something odd');
    expect(unknown).toContain('Vosk');
  });
});
