import { describe, expect, it } from 'vitest';
import { ReplayRing } from '../src/output/replay.js';

describe('ReplayRing', () => {
  it('assigns monotonic sequence numbers and slices after a sequence', () => {
    const ring = new ReplayRing();
    ring.append('one');
    ring.append('two');
    ring.append('three');

    expect(ring.firstSeq).toBe(1);
    expect(ring.lastSeq).toBe(3);
    const all = ring.snapshot(null);
    expect(all.unavailable).toBe(false);
    if (!all.unavailable) {
      expect(all.entries.map((entry) => entry.data)).toEqual(['one', 'two', 'three']);
    }

    const tail = ring.snapshot(1);
    if (!tail.unavailable) {
      expect(tail.entries.map((entry) => entry.seq)).toEqual([2, 3]);
    }
    const empty = ring.snapshot(3);
    if (!empty.unavailable) {
      expect(empty.entries).toEqual([]);
    }
  });

  it('evicts oldest entries beyond the byte limit and reports unavailable gaps', () => {
    const ring = new ReplayRing(10);
    ring.append('12345');
    ring.append('67890');
    ring.append('abc');

    expect(ring.byteLength).toBe(8);
    expect(ring.firstSeq).toBe(2);
    expect(ring.lastSeq).toBe(3);
    const gap = ring.snapshot(0);
    expect(gap).toEqual({ unavailable: true, firstSeq: 2 });
    const valid = ring.snapshot(1);
    expect(valid.unavailable).toBe(false);
    if (!valid.unavailable) {
      expect(valid.entries.map((entry) => entry.seq)).toEqual([2, 3]);
    }
  });

  it('counts bytes as utf8 rather than string length', () => {
    const ring = new ReplayRing(10);
    ring.append('中文');
    expect(ring.byteLength).toBe(6);
    expect(ring.firstSeq).toBe(1);

    const tiny = new ReplayRing(5);
    tiny.append('中文');
    expect(tiny.byteLength).toBe(0);
    expect(tiny.firstSeq).toBeNull();
  });
});
