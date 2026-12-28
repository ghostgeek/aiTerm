import { describe, expect, it, vi } from 'vitest';
import type { ExitPayload, OutputPayload, SnapshotResult } from '../types';

const harness = vi.hoisted(() => {
  const outputListeners = new Set<(payload: OutputPayload) => void>();
  const exitListeners = new Set<(payload: ExitPayload) => void>();
  return {
    outputListeners,
    exitListeners,
    service: {
      init: vi.fn(async () => {}),
      onOutput: vi.fn((listener: (payload: OutputPayload) => void) => {
        outputListeners.add(listener);
        return () => outputListeners.delete(listener);
      }),
      onExit: vi.fn((listener: (payload: ExitPayload) => void) => {
        exitListeners.add(listener);
        return () => exitListeners.delete(listener);
      }),
      ackOutput: vi.fn(),
      getSnapshot: vi.fn(async () => {
        throw new Error('snapshot recovery is not expected');
      }),
    },
  };
});

vi.mock('./terminalService', () => ({
  terminalService: harness.service,
  toApiError: (error: unknown) => ({
    code: 'UNKNOWN',
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
  }),
}));

import { terminalRegistry } from './terminalRegistry';

function output(seq: number, data: string): OutputPayload {
  return {
    sessionId: 'session-live',
    streamEpoch: 1,
    firstSeq: seq,
    endSeq: seq,
    data,
    bytes: data.length,
  };
}

function snapshot(endSeq: number, chunks: string[]): SnapshotResult {
  return {
    snapshotId: 'snapshot-live',
    sessionId: 'session-live',
    streamEpoch: 1,
    firstSeq: 1,
    endSeq,
    totalBytes: chunks.reduce((sum, chunk) => sum + chunk.length, 0),
    chunkCount: chunks.length,
    chunks,
    degraded: false,
  };
}

describe('TerminalRegistry.attach', () => {
  it('forwards live output without replaying snapshot chunks', async () => {
    await terminalRegistry.ensureStarted();
    const writes: string[] = [];
    const onLiveOutput = vi.fn();
    const detach = terminalRegistry.attach(
      'session-live',
      {
        reset: vi.fn(),
        write(data, callback) {
          writes.push(data);
          callback?.();
        },
        writeln: vi.fn(),
      },
      {
        onExit: vi.fn(),
        onLiveOutput,
      },
      snapshot(5, ['restored']),
    );

    expect(writes).toEqual(['restored']);
    expect(onLiveOutput).not.toHaveBeenCalled();

    for (const listener of harness.outputListeners) {
      listener(output(6, 'live'));
    }
    expect(writes).toEqual(['restored', 'live']);
    expect(onLiveOutput).toHaveBeenCalledOnce();
    expect(onLiveOutput).toHaveBeenCalledWith('live');

    detach();
  });
});
