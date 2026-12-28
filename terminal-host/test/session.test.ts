import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostError } from '../src/errors.js';
import { Logger } from '../src/logger.js';
import type { ExitEventPayload, OutputEventPayload, WriteReadyEventPayload } from '../src/protocol.js';
import { Session, type SessionOptions } from '../src/session.js';
import { FakePty } from './helpers.js';

const silentLogger = new Logger('error', () => {});

function makeSession(overrides: Partial<SessionOptions> = {}) {
  const pty = new FakePty(80, 24);
  const outputs: OutputEventPayload[] = [];
  const exits: ExitEventPayload[] = [];
  const writeReady: WriteReadyEventPayload[] = [];
  const options: SessionOptions = {
    sessionId: 'session-1',
    streamEpoch: 1,
    shell: 'fake-shell',
    args: [],
    cwd: process.cwd(),
    cols: 80,
    rows: 24,
    pty,
    onOutput: (payload) => outputs.push(payload),
    onExit: (payload) => exits.push(payload),
    onWriteReady: (payload) => writeReady.push(payload),
    logger: silentLogger,
    highWaterBytes: 100,
    lowWaterBytes: 20,
    failSafeMs: 1_000,
    killTimeoutMs: 100,
    tombstoneTtlMs: 5_000,
    postAckGraceMs: 50,
    inputBudgetBytes: 100,
    inputRefillMs: 10,
    inputRefillBytes: 50,
    ...overrides,
  };
  const session = new Session(options);
  session.start();
  return { session, pty, outputs, exits, writeReady };
}

describe('Session', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('assigns sequences, emits batched output and acknowledges flow control', () => {
    const { session, pty, outputs } = makeSession();
    pty.emitData('hello');
    expect(outputs).toHaveLength(0);
    vi.advanceTimersByTime(16);
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toMatchObject({ sessionId: 'session-1', firstSeq: 1, endSeq: 1, data: 'hello', bytes: 5 });

    session.ack(1, 1);
    expect(pty.resumeCount).toBe(0);
    const snapshot = session.snapshot(0);
    expect(snapshot.chunks).toEqual(['hello']);
    expect(snapshot.degraded).toBe(false);
  });

  it('flushes pending output before snapshot so the restored baseline can be acknowledged', () => {
    const { session, pty, outputs } = makeSession();
    pty.emitData('pending-snapshot-output');
    expect(outputs).toHaveLength(0);

    const snapshot = session.snapshot(null);
    expect(outputs).toHaveLength(1);
    expect(snapshot.endSeq).toBe(outputs[0]?.endSeq);
    expect(snapshot.chunks).toEqual(['pending-snapshot-output']);

    expect(() => session.ack(1, snapshot.endSeq)).not.toThrow();
  });

  it('pauses at high water, resumes at low water, and enforces the fail-safe', () => {
    const { session, pty, outputs } = makeSession();
    pty.emitData('a'.repeat(120));
    vi.advanceTimersByTime(16);
    expect(outputs).toHaveLength(1);
    expect(pty.pauseCount).toBe(1);
    expect(pty.resumeCount).toBe(0);

    vi.advanceTimersByTime(1_000);
    expect(pty.resumeCount).toBe(1);
    pty.emitData('b');
    vi.advanceTimersByTime(16);
    expect(pty.pauseCount).toBe(2);

    session.ack(1, outputs[1]?.endSeq ?? 2);
    expect(pty.resumeCount).toBe(2);
  });

  it('returns WRITE_BACKPRESSURE and emits writeReady when the budget recovers', () => {
    const { session, pty, writeReady } = makeSession();
    expect(session.write('x'.repeat(80))).toEqual({ acceptedBytes: 80 });
    expect(pty.writes).toEqual(['x'.repeat(80)]);

    expect(() => session.write('y'.repeat(30))).toThrowError(HostError);
    try {
      session.write('y'.repeat(30));
    } catch (error) {
      const hostError = error as HostError;
      expect(hostError.code).toBe('WRITE_BACKPRESSURE');
      expect(hostError.retryable).toBe(true);
      expect(hostError.details?.retryAfterMs).toBe(10);
    }

    vi.advanceTimersByTime(10);
    expect(writeReady).toHaveLength(1);
    expect(session.write('z'.repeat(70))).toEqual({ acceptedBytes: 70 });
    expect(pty.writes).toHaveLength(2);
  });

  it('flushes pending output before emitting exit with finalSeq', () => {
    const { session, pty, outputs, exits } = makeSession();
    pty.emitData('before-exit');
    pty.emitExit(0);

    expect(outputs).toHaveLength(1);
    expect(exits).toHaveLength(1);
    expect(exits[0]).toMatchObject({
      sessionId: 'session-1',
      finalSeq: 1,
      exitCode: 0,
      reason: 'exited',
    });
    expect(session.currentState).toBe('Exited');
    expect(session.snapshot(null).chunks).toEqual(['before-exit']);
  });

  it('does not pause the PTY while flushing pending output on exit', () => {
    const { pty, exits } = makeSession();
    pty.emitData('x'.repeat(120));
    pty.emitExit(0);
    expect(pty.pauseCount).toBe(0);
    expect(exits).toHaveLength(1);
    expect(exits[0]?.finalSeq).toBe(1);
  });

  it('makes kill idempotent and escalates on Unix', () => {
    const { session, pty } = makeSession();
    expect(session.kill()).toEqual({ state: 'killing' });
    expect(session.kill()).toEqual({ state: 'killing' });
    if (process.platform === 'win32') {
      expect(pty.killSignals).toEqual([undefined]);
    } else {
      expect(pty.killSignals).toEqual(['SIGTERM']);
      vi.advanceTimersByTime(100);
      expect(pty.killSignals).toEqual(['SIGTERM', 'SIGKILL']);
    }
    pty.emitExit(0);
    expect(session.kill()).toEqual({ state: 'alreadyExited' });
    expect(session.currentState).toBe('Exited');
  });

  it('rejects writes and resize after exit, and upkeeps shape validation', () => {
    const { session, pty } = makeSession();
    expect(() => session.resize(0, 24)).toThrowError(HostError);
    expect(() => session.resize(80, 24)).not.toThrow();
    pty.emitExit(0);
    expect(() => session.write('x')).toThrowError(HostError);
    expect(() => session.resize(80, 24)).toThrowError(HostError);
  });
});
