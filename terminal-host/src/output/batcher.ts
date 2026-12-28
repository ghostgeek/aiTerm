import type { OutputEntry } from './replay.js';

export interface OutputBatch {
  firstSeq: number;
  endSeq: number;
  data: string;
  bytes: number;
  entries: OutputEntry[];
}

export interface BatcherOptions {
  normalDelayMs?: number;
  inputDelayMs?: number;
  inputWindowMs?: number;
  batchBytes?: number;
  maxEventBytes?: number;
  now?: () => number;
}

export class OutputBatcher {
  private pending: OutputEntry[] = [];
  private pendingBytes = 0;
  private timer: NodeJS.Timeout | null = null;
  private lastInputAt = Number.NEGATIVE_INFINITY;

  private readonly normalDelayMs: number;
  private readonly inputDelayMs: number;
  private readonly inputWindowMs: number;
  private readonly batchBytes: number;
  private readonly maxEventBytes: number;
  private readonly now: () => number;

  constructor(
    private readonly emit: (batch: OutputBatch) => void,
    options: BatcherOptions = {},
  ) {
    this.normalDelayMs = options.normalDelayMs ?? 16;
    this.inputDelayMs = options.inputDelayMs ?? 4;
    this.inputWindowMs = options.inputWindowMs ?? 100;
    this.batchBytes = options.batchBytes ?? 16 * 1024;
    this.maxEventBytes = options.maxEventBytes ?? 64 * 1024;
    this.now = options.now ?? Date.now;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  get pendingByteLength(): number {
    return this.pendingBytes;
  }

  noteInput(): void {
    this.lastInputAt = this.now();
    if (this.pending.length > 0) {
      this.clearTimer();
      this.schedule();
    }
  }

  push(entry: OutputEntry): void {
    this.pending.push(entry);
    this.pendingBytes += entry.bytes;
    if (this.pendingBytes >= this.batchBytes) {
      this.flush();
      return;
    }
    this.schedule();
  }

  flush(): void {
    this.clearTimer();
    if (this.pending.length === 0) {
      return;
    }

    const pending = this.pending;
    this.pending = [];
    this.pendingBytes = 0;

    let index = 0;
    while (index < pending.length) {
      const group: OutputEntry[] = [];
      let groupBytes = 0;
      while (index < pending.length) {
        const entry = pending[index];
        if (!entry) {
          break;
        }
        if (group.length > 0 && groupBytes + entry.bytes > this.maxEventBytes) {
          break;
        }
        group.push(entry);
        groupBytes += entry.bytes;
        index += 1;
      }
      const first = group[0];
      const last = group[group.length - 1];
      if (!first || !last) {
        break;
      }
      this.emit({
        firstSeq: first.seq,
        endSeq: last.seq,
        data: group.map((entry) => entry.data).join(''),
        bytes: groupBytes,
        entries: group,
      });
    }
  }

  dispose(): void {
    this.clearTimer();
    this.pending = [];
    this.pendingBytes = 0;
  }

  private schedule(): void {
    if (this.timer) {
      return;
    }
    const delay = this.now() - this.lastInputAt < this.inputWindowMs
      ? this.inputDelayMs
      : this.normalDelayMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, delay);
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
