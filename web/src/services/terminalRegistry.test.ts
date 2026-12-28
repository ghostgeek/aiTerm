import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExitPayload, OutputPayload, SnapshotResult } from '../types';
import {
  SessionStream,
  type RegistryIpc,
  type TerminalSink,
} from './terminalRegistry';

function output(
  firstSeq: number,
  endSeq: number,
  data: string,
  bytes = data.length,
  streamEpoch = 1,
): OutputPayload {
  return {
    sessionId: 'session-1',
    streamEpoch,
    firstSeq,
    endSeq,
    data,
    bytes,
  };
}

function exit(finalSeq: number, streamEpoch = 1): ExitPayload {
  return {
    sessionId: 'session-1',
    streamEpoch,
    finalSeq,
    exitCode: 0,
    signal: null,
    reason: 'exited',
    message: null,
  };
}

function snapshot(endSeq: number, chunks: string[], degraded = false): SnapshotResult {
  return {
    snapshotId: 'snapshot-1',
    sessionId: 'session-1',
    streamEpoch: 1,
    firstSeq: 1,
    endSeq,
    totalBytes: chunks.reduce((sum, chunk) => sum + chunk.length, 0),
    chunkCount: chunks.length,
    chunks,
    degraded,
  };
}

type AckMock = ReturnType<typeof vi.fn<(sessionId: string, endSeq: number) => void>>;

function createIpc(
  getSnapshot: RegistryIpc['getSnapshot'],
): RegistryIpc & { ackOutput: AckMock } {
  const ackOutput = vi.fn<(sessionId: string, endSeq: number) => void>();
  return {
    ackOutput,
    getSnapshot: vi.fn(getSnapshot),
  };
}

function createSink(manual = false): {
  sink: TerminalSink;
  writes: string[];
  resets: number;
  notices: string[];
  callbacks: Array<() => void>;
} {
  const writes: string[] = [];
  const notices: string[] = [];
  const callbacks: Array<() => void> = [];
  let resets = 0;
  return {
    sink: {
      reset() {
        resets += 1;
      },
      write(data, callback) {
        writes.push(data);
        if (!manual) {
          callback?.();
        } else if (callback) {
          callbacks.push(callback);
        }
      },
      writeln(data) {
        notices.push(data);
      },
    },
    get writes() {
      return writes;
    },
    get resets() {
      return resets;
    },
    get notices() {
      return notices;
    },
    callbacks,
  };
}

async function flushPromises(rounds = 8): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllTimers();
});

describe('SessionStream', () => {
  it('writes continuous output in order and batches ACK', () => {
    vi.useFakeTimers();
    const ipc = createIpc(async () => snapshot(0, []));
    const harness = createSink();
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, { onExit: vi.fn() });
    stream.acceptOutput(output(1, 1, 'a'));
    stream.acceptOutput(output(2, 2, 'b'));
    expect(harness.writes).toEqual(['a', 'b']);
    expect(ipc.ackOutput).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60);
    expect(ipc.ackOutput).toHaveBeenCalledWith('session-1', 2);
    stream.dispose();
  });

  it('primes a reattached session from snapshot without duplicating buffered output', () => {
    vi.useFakeTimers();
    const ipc = createIpc(async () => snapshot(5, []));
    const harness = createSink();
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, { onExit: vi.fn() });

    stream.primeWithSnapshot(snapshot(5, ['restored']));
    expect(harness.writes).toEqual(['restored']);
    expect(ipc.ackOutput).toHaveBeenCalledWith('session-1', 5);

    stream.acceptOutput(output(4, 5, 'restored'));
    stream.acceptOutput(output(6, 6, 'live'));
    expect(harness.writes).toEqual(['restored', 'live']);
    expect(ipc.getSnapshot).not.toHaveBeenCalled();

    vi.advanceTimersByTime(60);
    expect(ipc.ackOutput).toHaveBeenCalledWith('session-1', 6);
    stream.dispose();
  });

  it('keeps input gated until snapshot replay has been parsed', () => {
    const ipc = createIpc(async () => snapshot(5, []));
    const harness = createSink(true);
    const onSnapshotStart = vi.fn();
    const onSnapshotEnd = vi.fn();
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, {
      onExit: vi.fn(),
      onSnapshotStart,
      onSnapshotEnd,
    });

    stream.primeWithSnapshot(snapshot(5, ['restored-1', 'restored-2']));
    expect(onSnapshotStart).toHaveBeenCalledOnce();
    expect(onSnapshotEnd).not.toHaveBeenCalled();

    harness.callbacks.shift()?.();
    expect(onSnapshotEnd).not.toHaveBeenCalled();

    harness.callbacks.shift()?.();
    expect(onSnapshotEnd).toHaveBeenCalledOnce();
    stream.dispose();
  });

  it('observes live output without replaying snapshot chunks', () => {
    const ipc = createIpc(async () => snapshot(5, []));
    const harness = createSink();
    const onLiveOutput = vi.fn();
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, {
      onExit: vi.fn(),
      onLiveOutput,
    });

    stream.primeWithSnapshot(snapshot(5, ['restored']));
    expect(onLiveOutput).not.toHaveBeenCalled();

    stream.acceptOutput(output(6, 6, 'live'));
    expect(onLiveOutput).toHaveBeenCalledWith('live');
    expect(onLiveOutput).toHaveBeenCalledTimes(1);
    stream.dispose();
  });

  it('recovers a sequence gap from the last acknowledged sequence', async () => {
    vi.useFakeTimers();
    const ipc = createIpc(async () => snapshot(2, ['b']));
    const harness = createSink();
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, { onExit: vi.fn() });
    stream.acceptOutput(output(1, 1, 'a'));
    stream.acceptOutput(output(3, 3, 'c'));
    await flushPromises();
    expect(ipc.getSnapshot).toHaveBeenCalledWith('session-1', 1);
    expect(harness.resets).toBe(1);
    expect(harness.writes).toEqual(['a', 'b', 'c']);
    expect(ipc.ackOutput).toHaveBeenCalledWith('session-1', 2);
    stream.dispose();
  });

  it('gates input around recovery snapshots until replay writes complete', async () => {
    vi.useFakeTimers();
    const ipc = createIpc(async () => snapshot(2, ['b']));
    const harness = createSink(true);
    const onSnapshotStart = vi.fn();
    const onSnapshotEnd = vi.fn();
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, {
      onExit: vi.fn(),
      onSnapshotStart,
      onSnapshotEnd,
    });

    stream.acceptOutput(output(1, 1, 'a'));
    harness.callbacks.shift()?.();
    stream.acceptOutput(output(3, 3, 'c'));
    await flushPromises();

    expect(onSnapshotStart).toHaveBeenCalledOnce();
    expect(onSnapshotEnd).not.toHaveBeenCalled();

    harness.callbacks.shift()?.();
    await flushPromises();
    expect(onSnapshotEnd).toHaveBeenCalledOnce();
    stream.dispose();
  });

  it('falls back to a full snapshot after replay eviction', async () => {
    vi.useFakeTimers();
    const getSnapshot = vi.fn()
      .mockRejectedValueOnce({ code: 'SNAPSHOT_UNAVAILABLE', message: 'evicted', retryable: true })
      .mockResolvedValueOnce(snapshot(3, ['a', 'b', 'c'], true));
    const ipc = createIpc(getSnapshot);
    const harness = createSink();
    const degraded = vi.fn();
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, {
      onExit: vi.fn(),
      onDegraded: degraded,
    });
    stream.acceptOutput(output(1, 1, 'a'));
    stream.acceptOutput(output(3, 3, 'c'));
    await flushPromises();
    expect(getSnapshot).toHaveBeenNthCalledWith(1, 'session-1', 1);
    expect(getSnapshot).toHaveBeenNthCalledWith(2, 'session-1', null);
    expect(harness.writes).toEqual(['a', 'a', 'b', 'c']);
    expect(harness.notices.at(-1)).toContain('部分历史不可用');
    expect(degraded).toHaveBeenCalled();
    stream.dispose();
  });

  it('enters recovery when the bounded write queue overflows', async () => {
    vi.useFakeTimers();
    const ipc = createIpc(async () => snapshot(70, ['recovered']));
    const harness = createSink(true);
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, { onExit: vi.fn() });
    for (let seq = 1; seq <= 70; seq += 1) {
      stream.acceptOutput(output(seq, seq, `x${seq}`, 1));
    }
    expect(harness.writes).toEqual(['x1']);
    harness.callbacks.shift()?.();
    await flushPromises();
    expect(ipc.getSnapshot).toHaveBeenCalled();
    expect(harness.resets).toBe(1);
    expect(harness.writes).toContain('recovered');
    stream.dispose();
  });

  it('waits for finalSeq output before reporting exit', async () => {
    vi.useFakeTimers();
    const ipc = createIpc(async () => snapshot(3, ['bc']));
    const harness = createSink();
    const onExit = vi.fn();
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, { onExit });
    stream.acceptOutput(output(1, 1, 'a'));
    stream.acceptExit(exit(3));
    expect(onExit).not.toHaveBeenCalled();
    await flushPromises();
    expect(harness.writes).toEqual(['a', 'bc']);
    expect(onExit).toHaveBeenCalledOnce();
    expect(ipc.ackOutput).toHaveBeenCalledWith('session-1', 3);
    stream.dispose();
  });

  it('reports an empty session exit without requesting a snapshot', () => {
    vi.useFakeTimers();
    const ipc = createIpc(async () => snapshot(0, []));
    const harness = createSink();
    const onExit = vi.fn();
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, { onExit });
    stream.acceptExit(exit(0));
    expect(onExit).toHaveBeenCalledOnce();
    expect(ipc.getSnapshot).not.toHaveBeenCalled();
    stream.dispose();
  });

  it('degrades after three failed snapshot attempts', async () => {
    vi.useFakeTimers();
    const ipc = createIpc(async () => {
      throw { code: 'HOST_TIMEOUT', message: 'timeout', retryable: true };
    });
    const harness = createSink();
    const stream = new SessionStream('session-1', 1, ipc, harness.sink, { onExit: vi.fn() });
    stream.acceptOutput(output(1, 1, 'a'));
    stream.acceptOutput(output(3, 3, 'c'));
    await flushPromises(20);
    expect(ipc.getSnapshot).toHaveBeenCalledTimes(3);
    expect(harness.notices.at(-1)).toContain('输出恢复失败');
    expect(stream.snapshot().degraded).toBe(true);
    stream.dispose();
  });
});
