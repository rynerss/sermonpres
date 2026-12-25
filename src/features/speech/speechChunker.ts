import { concatFloat32Arrays } from './audioUtils';

export type SpeechChunkReason = 'silence' | 'max-duration' | 'flush';

export interface SpeechChunk {
  samples: Float32Array;
  sampleRate: number;
  reason: SpeechChunkReason;
}

export interface SpeechChunkerOptions {
  sampleRate?: number;
  /** Analysis frame length. Audio is sliced into frames of this size. */
  frameMs?: number;
  /** Audio kept from before speech begins so the first syllable isn't clipped. */
  preRollMs?: number;
  /** Tail of a max-duration chunk repeated at the start of the next chunk. */
  overlapMs?: number;
  /** Overlap is dropped if speech doesn't resume for this long after a max-duration split. */
  overlapExpireMs?: number;
  /** Hard cap on a single uploaded chunk (keeps latency and request size bounded). */
  maxChunkMs?: number;
  /** Silence after speech that ends and uploads the current chunk. */
  silenceFlushMs?: number;
  /** Minimum voiced audio needed before a chunk counts as speech. */
  minSpeechMs?: number;
  /** RMS amplitude above which a frame counts as speech. */
  speechThreshold?: number;
}

const DEFAULTS: Required<SpeechChunkerOptions> = {
  sampleRate: 16_000,
  frameMs: 100,
  preRollMs: 400,
  overlapMs: 1_000,
  overlapExpireMs: 2_000,
  maxChunkMs: 10_000,
  silenceFlushMs: 900,
  minSpeechMs: 200,
  speechThreshold: 0.01,
};

function framesFor(ms: number, frameMs: number): number {
  return Math.max(0, Math.round(ms / frameMs));
}

function rmsOf(frame: Float32Array): number {
  if (frame.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

/**
 * Streams 16 kHz mono audio into speech-only chunks for cloud transcription.
 * Silence is never uploaded; a chunk is emitted when speech is followed by a
 * pause, when it reaches the maximum length (with an overlap tail so words cut
 * at the boundary still appear whole in the next chunk), or on an explicit
 * flush. Pure and deterministic, so it can be unit-tested without a browser.
 */
export class SpeechChunker {
  readonly sampleRate: number;

  private readonly frameSamples: number;
  private readonly preRollMaxFrames: number;
  private readonly overlapMaxFrames: number;
  private readonly overlapExpireFrames: number;
  private readonly maxChunkFrames: number;
  private readonly silenceFlushFrames: number;
  private readonly minSpeechFrames: number;
  private readonly speechThreshold: number;

  private pendingInput = new Float32Array(0);
  private preRoll: Float32Array[] = [];
  private pendingPrefix: Float32Array[] | null = null;
  private idleSincePrefix = 0;
  private chunkFrames: Float32Array[] = [];
  private speechFrames = 0;
  private silenceFrames = 0;

  constructor(options: SpeechChunkerOptions = {}) {
    const opts = { ...DEFAULTS, ...options };
    this.sampleRate = opts.sampleRate;
    this.frameSamples = Math.max(1, Math.round((opts.sampleRate * opts.frameMs) / 1000));
    this.preRollMaxFrames = framesFor(opts.preRollMs, opts.frameMs);
    this.overlapMaxFrames = framesFor(opts.overlapMs, opts.frameMs);
    this.overlapExpireFrames = Math.max(1, framesFor(opts.overlapExpireMs, opts.frameMs));
    this.maxChunkFrames = Math.max(1, Math.round(opts.maxChunkMs / opts.frameMs));
    this.silenceFlushFrames = Math.max(1, Math.round(opts.silenceFlushMs / opts.frameMs));
    this.minSpeechFrames = Math.max(1, Math.round(opts.minSpeechMs / opts.frameMs));
    this.speechThreshold = opts.speechThreshold;
  }

  /** Feed any number of mono samples; returns zero or more completed chunks. */
  push(samples: Float32Array): SpeechChunk[] {
    if (samples.length === 0) return [];
    const combined = new Float32Array(this.pendingInput.length + samples.length);
    combined.set(this.pendingInput);
    combined.set(samples, this.pendingInput.length);

    const chunks: SpeechChunk[] = [];
    let offset = 0;
    while (combined.length - offset >= this.frameSamples) {
      const frame = combined.slice(offset, offset + this.frameSamples);
      offset += this.frameSamples;
      const chunk = this.processFrame(frame);
      if (chunk) chunks.push(chunk);
    }
    this.pendingInput = combined.slice(offset);
    return chunks;
  }

  /**
   * Finish the current chunk (called when capture ends). Returns the remaining
   * speech chunk if there is one, otherwise null. Resets all state.
   */
  flush(): SpeechChunk | null {
    if (this.pendingInput.length > 0) {
      const padded = new Float32Array(this.frameSamples);
      padded.set(this.pendingInput);
      this.pendingInput = new Float32Array(0);
      const emitted = this.processFrame(padded);
      if (emitted) {
        // Flushing ends the capture, so don't keep an overlap tail for a next chunk.
        this.pendingPrefix = null;
        return emitted;
      }
    }
    if (this.chunkFrames.length > 0 && this.speechFrames >= this.minSpeechFrames) {
      return this.emit('flush');
    }
    this.resetChunk();
    return null;
  }

  /** Discard everything buffered and return to the idle state. */
  reset(): void {
    this.pendingInput = new Float32Array(0);
    this.resetChunk();
  }

  private resetChunk(): void {
    this.preRoll = [];
    this.pendingPrefix = null;
    this.idleSincePrefix = 0;
    this.chunkFrames = [];
    this.speechFrames = 0;
    this.silenceFrames = 0;
  }

  private processFrame(frame: Float32Array): SpeechChunk | null {
    const voiced = rmsOf(frame) >= this.speechThreshold;
    const inChunk = this.chunkFrames.length > 0;

    if (!inChunk) {
      if (!voiced) {
        this.preRoll.push(frame);
        if (this.preRoll.length > this.preRollMaxFrames) this.preRoll.shift();
        if (this.pendingPrefix) {
          this.idleSincePrefix += 1;
          if (this.idleSincePrefix > this.overlapExpireFrames) this.pendingPrefix = null;
        }
        return null;
      }

      // Speech starts: prepend any overlap tail from the previous split, then the pre-roll.
      if (this.pendingPrefix) {
        for (const prefixFrame of this.pendingPrefix) this.chunkFrames.push(prefixFrame);
        this.pendingPrefix = null;
      }
      for (const preRollFrame of this.preRoll) this.chunkFrames.push(preRollFrame);
      this.preRoll = [];
      this.chunkFrames.push(frame);
      this.speechFrames = 1;
      this.silenceFrames = 0;
      return this.chunkFrames.length >= this.maxChunkFrames ? this.emit('max-duration') : null;
    }

    this.chunkFrames.push(frame);
    if (voiced) {
      this.speechFrames += 1;
      this.silenceFrames = 0;
    } else {
      this.silenceFrames += 1;
    }

    if (this.chunkFrames.length >= this.maxChunkFrames) return this.emit('max-duration');

    if (this.silenceFrames >= this.silenceFlushFrames) {
      if (this.speechFrames >= this.minSpeechFrames) return this.emit('silence');
      // A brief click or noise burst — discard rather than upload silence.
      this.resetChunk();
    }
    return null;
  }

  private emit(reason: SpeechChunkReason): SpeechChunk {
    const frames = this.chunkFrames;
    const samples = concatFloat32Arrays(frames);
    const chunk: SpeechChunk = { samples, sampleRate: this.sampleRate, reason };

    if (reason === 'max-duration' && this.overlapMaxFrames > 0) {
      this.pendingPrefix = frames.slice(-this.overlapMaxFrames);
      this.idleSincePrefix = 0;
    } else {
      this.pendingPrefix = null;
    }
    this.preRoll = [];
    this.chunkFrames = [];
    this.speechFrames = 0;
    this.silenceFrames = 0;
    return chunk;
  }
}
