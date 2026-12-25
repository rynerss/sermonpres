import { describe, it, expect } from 'vitest';
import { SpeechChunker } from './speechChunker';

const SR = 16_000;
const FRAME = 1600; // 100 ms at 16 kHz

function frames(count: number, amplitude: number): Float32Array {
  const out = new Float32Array(count * FRAME);
  for (let i = 0; i < count; i++) out.fill(amplitude, i * FRAME, (i + 1) * FRAME);
  return out;
}

describe('SpeechChunker', () => {
  it('never emits chunks for silence', () => {
    const chunker = new SpeechChunker();
    expect(chunker.push(frames(200, 0))).toEqual([]);
    expect(chunker.flush()).toBeNull();
  });

  it('emits a chunk after speech plus a 900 ms pause, with pre-roll included', () => {
    const chunker = new SpeechChunker();
    expect(chunker.push(frames(3, 0))).toEqual([]); // pre-roll only
    expect(chunker.push(frames(5, 0.2))).toEqual([]); // speech
    const chunks = chunker.push(frames(9, 0)); // 900 ms silence
    expect(chunks).toHaveLength(1);
    expect(chunks[0].reason).toBe('silence');
    expect(chunks[0].sampleRate).toBe(SR);
    // 3 pre-roll + 5 speech + 9 trailing silence frames
    expect(chunks[0].samples.length).toBe((3 + 5 + 9) * FRAME);
  });

  it('discards a brief click that is shorter than the minimum speech length', () => {
    const chunker = new SpeechChunker();
    expect(chunker.push(frames(1, 0.2))).toEqual([]); // 1 frame of speech < 200 ms min
    expect(chunker.push(frames(9, 0))).toEqual([]); // silence flushes and discards
    expect(chunker.flush()).toBeNull();
  });

  it('flushes speech still in progress when capture ends', () => {
    const chunker = new SpeechChunker();
    expect(chunker.push(frames(5, 0.2))).toEqual([]);
    const flushed = chunker.flush();
    expect(flushed?.reason).toBe('flush');
    expect(flushed?.samples.length).toBe(5 * FRAME);
    expect(chunker.flush()).toBeNull();
  });

  it('splits long speech at the maximum length and repeats an overlap tail', () => {
    const chunker = new SpeechChunker({ maxChunkMs: 1000, overlapMs: 200, silenceFlushMs: 5000 });
    const chunks = chunker.push(frames(25, 0.2));

    expect(chunks).toHaveLength(2);
    expect(chunks.map(c => c.reason)).toEqual(['max-duration', 'max-duration']);
    expect(chunks[0].samples.length).toBe(10 * FRAME);
    expect(chunks[1].samples.length).toBe(10 * FRAME);

    // The second chunk starts with the last 2 frames (200 ms) of the first chunk.
    const firstLastTwo = chunks[0].samples.slice(8 * FRAME);
    const secondFirstTwo = chunks[1].samples.slice(0, 2 * FRAME);
    expect(Array.from(secondFirstTwo)).toEqual(Array.from(firstLastTwo));

    // The pending 7 new frames plus the 2-frame overlap are flushed at capture end.
    const tail = chunker.flush();
    expect(tail?.reason).toBe('flush');
    expect(tail?.samples.length).toBe(9 * FRAME);
    const secondLastTwo = chunks[1].samples.slice(8 * FRAME);
    expect(Array.from(tail!.samples.slice(0, 2 * FRAME))).toEqual(Array.from(secondLastTwo));
  });

  it('drops the overlap tail when speech does not resume soon after a split', () => {
    const chunker = new SpeechChunker({
      maxChunkMs: 1000,
      overlapMs: 200,
      overlapExpireMs: 500,
      silenceFlushMs: 5000,
    });
    const first = chunker.push(frames(10, 0.2));
    expect(first).toHaveLength(1);
    // More than 500 ms of silence expires the overlap.
    expect(chunker.push(frames(6, 0))).toEqual([]);
    chunker.push(frames(3, 0.2));
    const tail = chunker.flush();
    expect(tail?.reason).toBe('flush');
    // 4 pre-roll + 3 speech frames, no old overlap frames.
    expect(tail?.samples.length).toBe(7 * FRAME);
  });

  it('reassembles frames when audio arrives in uneven slices', () => {
    const chunker = new SpeechChunker();
    const speech = frames(4, 0.2);
    expect(chunker.push(speech.slice(0, 700))).toEqual([]);
    expect(chunker.push(speech.slice(700, 1500))).toEqual([]);
    const rest = chunker.push(speech.slice(1500));
    expect(rest).toEqual([]);
    const flushed = chunker.flush();
    expect(flushed?.samples.length).toBe(4 * FRAME);
    expect(flushed?.reason).toBe('flush');
  });
});
