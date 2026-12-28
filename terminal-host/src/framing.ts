import { decode, encode } from '@msgpack/msgpack';
import { MAX_FRAME_BYTES } from './protocol.js';

export class FrameError extends Error {
  readonly code: 'FRAME_TOO_LARGE' | 'FRAME_INVALID' | 'FRAME_DECODE_FAILED';

  constructor(code: FrameError['code'], message: string) {
    super(message);
    this.name = 'FrameError';
    this.code = code;
  }
}

export function encodeFrame(message: unknown): Buffer {
  const payload = encode(message);
  if (payload.byteLength > MAX_FRAME_BYTES) {
    throw new FrameError('FRAME_TOO_LARGE', `frame length ${payload.byteLength} exceeds ${MAX_FRAME_BYTES}`);
  }
  const frame = Buffer.allocUnsafe(4 + payload.byteLength);
  frame.writeUInt32BE(payload.byteLength, 0);
  Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(frame, 4);
  return frame;
}

export class FrameDecoder {
  private buffered: Buffer = Buffer.alloc(0);

  get bufferedBytes(): number {
    return this.buffered.byteLength;
  }

  push(chunk: Buffer): unknown[] {
    if (chunk.byteLength === 0) {
      return [];
    }
    this.buffered = this.buffered.byteLength === 0 ? chunk : Buffer.concat([this.buffered, chunk]);
    const messages: unknown[] = [];

    while (this.buffered.byteLength >= 4) {
      const length = this.buffered.readUInt32BE(0);
      if (length === 0) {
        throw new FrameError('FRAME_INVALID', 'frame length must be greater than zero');
      }
      if (length > MAX_FRAME_BYTES) {
        throw new FrameError('FRAME_TOO_LARGE', `frame length ${length} exceeds ${MAX_FRAME_BYTES}`);
      }
      if (this.buffered.byteLength < 4 + length) {
        break;
      }
      const payload = this.buffered.subarray(4, 4 + length);
      this.buffered = this.buffered.subarray(4 + length);
      try {
        messages.push(decode(payload));
      } catch (error) {
        throw new FrameError('FRAME_DECODE_FAILED', `failed to decode frame: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    return messages;
  }
}
