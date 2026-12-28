import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OutputBatcher, type OutputBatch } from '../src/output/batcher.js';
import type { OutputEntry } from '../src/output/replay.js';

function entry(seq: number, data: string): OutputEntry {
  return { seq, data, bytes: Buffer.byteLength(data, 'utf8') };
}

describe('OutputBatcher', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('flushes after the normal 16ms delay', () => {
    const batches: OutputBatch[] = [];
    const batcher = new OutputBatcher((batch) => batches.push(batch));
    batcher.push(entry(1, 'a'.repeat(100)));
    batcher.push(entry(2, 'b'.repeat(200)));
    expect(batches).toHaveLength(0);
    vi.advanceTimersByTime(15);
    expect(batches).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ firstSeq: 1, endSeq: 2, bytes: 300 });
    expect(batches[0]?.data).toBe(`${'a'.repeat(100)}${'b'.repeat(200)}`);
  });

  it('flushes immediately at 16 KB and uses the input delay', () => {
    const batches: OutputBatch[] = [];
    const batcher = new OutputBatcher((batch) => batches.push(batch));
    batcher.push(entry(1, 'a'.repeat(8 * 1024)));
    expect(batches).toHaveLength(0);
    batcher.noteInput();
    batcher.push(entry(2, 'b'.repeat(1024)));
    vi.advanceTimersByTime(4);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.endSeq).toBe(2);

    batcher.push(entry(3, 'c'.repeat(16 * 1024)));
    expect(batches).toHaveLength(2);
  });

  it('splits batches so no event exceeds 64 KB', () => {
    const batches: OutputBatch[] = [];
    const batcher = new OutputBatcher((batch) => batches.push(batch));
    batcher.push(entry(1, 'a'.repeat(40 * 1024)));
    batcher.push(entry(2, 'b'.repeat(40 * 1024)));
    expect(batches).toHaveLength(2);
    expect(batches[0]?.firstSeq).toBe(1);
    expect(batches[0]?.endSeq).toBe(1);
    expect(batches[1]?.firstSeq).toBe(2);
    expect(batches[1]?.endSeq).toBe(2);
    expect(batches.every((batch) => batch.bytes <= 64 * 1024)).toBe(true);
  });

  it('drops pending output on dispose', () => {
    const batches: OutputBatch[] = [];
    const batcher = new OutputBatcher((batch) => batches.push(batch));
    batcher.push(entry(1, 'pending'));
    batcher.dispose();
    vi.advanceTimersByTime(100);
    expect(batches).toHaveLength(0);
  });
});
