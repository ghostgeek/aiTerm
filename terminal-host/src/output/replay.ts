import { utf8Bytes } from './text.js';

export interface OutputEntry {
  seq: number;
  data: string;
  bytes: number;
}

export type ReplaySnapshot =
  | { unavailable: false; entries: OutputEntry[] }
  | { unavailable: true; firstSeq: number };

export class ReplayRing {
  private entries: OutputEntry[] = [];
  private totalBytes = 0;
  private nextSeq = 1;

  constructor(private readonly maxBytes = 1024 * 1024) {}

  append(data: string): OutputEntry {
    const entry: OutputEntry = {
      seq: this.nextSeq++,
      data,
      bytes: utf8Bytes(data),
    };
    this.entries.push(entry);
    this.totalBytes += entry.bytes;

    while (this.totalBytes > this.maxBytes && this.entries.length > 0) {
      const removed = this.entries.shift();
      if (removed) {
        this.totalBytes -= removed.bytes;
      }
    }
    return entry;
  }

  get firstSeq(): number | null {
    return this.entries[0]?.seq ?? null;
  }

  get lastSeq(): number {
    return this.entries[this.entries.length - 1]?.seq ?? 0;
  }

  get byteLength(): number {
    return this.totalBytes;
  }

  snapshot(afterSeq: number | null): ReplaySnapshot {
    if (this.entries.length === 0) {
      return { unavailable: false, entries: [] };
    }

    const firstAvailable = this.entries[0]?.seq ?? 1;
    if (afterSeq !== null && afterSeq < firstAvailable - 1) {
      return { unavailable: true, firstSeq: firstAvailable };
    }

    const entries = afterSeq === null
      ? [...this.entries]
      : this.entries.filter((entry) => entry.seq > afterSeq);
    return { unavailable: false, entries };
  }
}
