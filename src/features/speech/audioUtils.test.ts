import { describe, it, expect } from 'vitest';
import { encodeWavBytes, resampleFloat32 } from './audioUtils';

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[start + i]);
  return out;
}

describe('encodeWavBytes', () => {
  it('writes a 16-bit mono PCM RIFF/WAVE header and samples', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const bytes = encodeWavBytes(samples, 16000);
    expect(bytes.length).toBe(44 + samples.length * 2);

    expect(readAscii(bytes, 0, 4)).toBe('RIFF');
    expect(readAscii(bytes, 8, 4)).toBe('WAVE');
    expect(readAscii(bytes, 12, 4)).toBe('fmt ');
    expect(readAscii(bytes, 36, 4)).toBe('data');

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(4, true)).toBe(36 + samples.length * 2);
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(samples.length * 2);

    expect(view.getInt16(44, true)).toBe(0);
    expect(view.getInt16(46, true)).toBe(Math.round(0.5 * 0x7fff));
    expect(view.getInt16(48, true)).toBe(Math.round(-0.5 * 0x8000));
    expect(view.getInt16(50, true)).toBe(0x7fff);
    expect(view.getInt16(52, true)).toBe(-0x8000);
  });

  it('clamps out-of-range samples instead of wrapping them', () => {
    const bytes = encodeWavBytes(new Float32Array([2.5, -3.2]), 8000);
    const view = new DataView(bytes.buffer);
    expect(view.getInt16(44, true)).toBe(0x7fff);
    expect(view.getInt16(46, true)).toBe(-0x8000);
  });

  it('handles an empty sample array', () => {
    const bytes = encodeWavBytes(new Float32Array(0), 16000);
    expect(bytes.length).toBe(44);
    expect(new DataView(bytes.buffer).getUint32(40, true)).toBe(0);
  });
});

describe('resampleFloat32', () => {
  it('returns the input unchanged when the rates match', () => {
    const input = new Float32Array([0.1, 0.2, 0.3]);
    expect(resampleFloat32(input, 16000, 16000)).toBe(input);
  });

  it('downsamples 48 kHz to 16 kHz with linear interpolation', () => {
    const input = new Float32Array(12);
    for (let i = 0; i < input.length; i++) input[i] = i;
    const output = resampleFloat32(input, 48000, 16000);
    expect(Array.from(output)).toEqual([0, 3, 6, 9]);
  });

  it('upsamples 8 kHz to 16 kHz', () => {
    const input = new Float32Array([0, 1, 2]);
    const output = resampleFloat32(input, 8000, 16000);
    expect(output.length).toBe(6);
    expect(output[0]).toBeCloseTo(0);
    expect(output[1]).toBeCloseTo(0.5);
    expect(output[2]).toBeCloseTo(1);
    expect(output[5]).toBeCloseTo(2);
  });
});
