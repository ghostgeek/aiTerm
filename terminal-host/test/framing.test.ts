import { describe, expect, it } from 'vitest';
import { FrameDecoder, FrameError, encodeFrame } from '../src/framing.js';
import { MAX_FRAME_BYTES } from '../src/protocol.js';

describe('framing', () => {
  it('round-trips multiple frames across arbitrary chunk boundaries', () => {
    const first = { id: 1, method: 'init', params: { protocolVersion: 1 } };
    const second = { event: 'output', payload: { data: '中文🙂' } };
    const firstFrame = encodeFrame(first);
    const secondFrame = encodeFrame(second);
    const bytes = Buffer.concat([firstFrame, secondFrame]);
    const decoder = new FrameDecoder();

    expect(decoder.push(bytes.subarray(0, 3))).toEqual([]);
    expect(decoder.push(bytes.subarray(3, 7))).toEqual([]);
    expect(decoder.push(bytes.subarray(7, firstFrame.length - 1))).toEqual([]);
    expect(decoder.push(bytes.subarray(firstFrame.length - 1, firstFrame.length + 3))).toEqual([first]);
    expect(decoder.push(bytes.subarray(firstFrame.length + 3))).toEqual([second]);
    expect(decoder.bufferedBytes).toBe(0);
  });

  it('rejects oversized frames on encode and decode', () => {
    expect(() => encodeFrame('x'.repeat(MAX_FRAME_BYTES + 1))).toThrowError(FrameError);
    try {
      encodeFrame('x'.repeat(MAX_FRAME_BYTES + 1));
    } catch (error) {
      expect((error as FrameError).code).toBe('FRAME_TOO_LARGE');
    }

    const header = Buffer.alloc(4);
    header.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    const decoder = new FrameDecoder();
    expect(() => decoder.push(header)).toThrowError(FrameError);
  });

  it('rejects zero-length and malformed payload frames', () => {
    const decoder = new FrameDecoder();
    expect(() => decoder.push(Buffer.alloc(4))).toThrowError(FrameError);

    const malformed = Buffer.from([0, 0, 0, 1, 0xc1]);
    expect(() => new FrameDecoder().push(malformed)).toThrowError(FrameError);
  });

  it('decodes a large valid frame', () => {
    const message = { event: 'output', payload: { data: 'a'.repeat(100_000) } };
    const decoder = new FrameDecoder();
    const [decoded] = decoder.push(encodeFrame(message));
    expect(decoded).toEqual(message);
  });
});
