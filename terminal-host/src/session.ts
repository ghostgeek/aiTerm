import { randomUUID } from 'node:crypto';
import { HostError } from './errors.js';
import type { Logger } from './logger.js';
import { OutputBatcher } from './output/batcher.js';
import { ReplayRing, type OutputEntry } from './output/replay.js';
import { splitByUtf8Bytes, utf8Bytes } from './output/text.js';
import {
  MAX_INPUT_BYTES,
  MAX_OUTPUT_EVENT_BYTES,
  type ExitEventPayload,
  type KillResult,
  type OutputEventPayload,
  type SnapshotResult,
  type WriteReadyEventPayload,
  type WriteResult,
} from './protocol.js';
import type { PtyDisposable, PtyExit, PtyProcess } from './pty/node-pty.js';

const DEFAULT_HIGH_WATER_BYTES = 256 * 1024;
const DEFAULT_LOW_WATER_BYTES = 32 * 1024;
const DEFAULT_FAIL_SAFE_MS = 5_000;
const DEFAULT_KILL_TIMEOUT_MS = 3_000;
const DEFAULT_TOMBSTONE_TTL_MS = 60_000;
const DEFAULT_POST_ACK_GRACE_MS = 1_000;
const DEFAULT_INPUT_BUDGET_BYTES = 256 * 1024;
const DEFAULT_INPUT_REFILL_MS = 4;
const DEFAULT_INPUT_REFILL_BYTES = 64 * 1024;

export type SessionState = 'Starting' | 'Running' | 'Killing' | 'Exited' | 'Failed';

export interface SessionInfo {
  sessionId: string;
  sessionKey: string | null;
  state: SessionState;
  pid: number;
  cols: number;
  rows: number;
  createdAt: number;
  exitedAt: number | null;
}

export interface SessionOptions {
  sessionId: string;
  sessionKey?: string | null;
  streamEpoch: number;
  shell: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  pty: PtyProcess;
  onOutput: (payload: OutputEventPayload) => void;
  onExit: (payload: ExitEventPayload) => void;
  onWriteReady: (payload: WriteReadyEventPayload) => void;
  onExpire?: ((sessionId: string) => void) | undefined;
  logger?: Logger;
  now?: (() => number) | undefined;
  highWaterBytes?: number | undefined;
  lowWaterBytes?: number | undefined;
  failSafeMs?: number | undefined;
  killTimeoutMs?: number | undefined;
  tombstoneTtlMs?: number | undefined;
  postAckGraceMs?: number | undefined;
  inputBudgetBytes?: number | undefined;
  inputRefillMs?: number | undefined;
  inputRefillBytes?: number | undefined;
}

interface ExitWaiter {
  resolve: (exited: boolean) => void;
  timer: NodeJS.Timeout;
}

export class Session {
  readonly sessionId: string;
  readonly sessionKey: string | null;
  readonly streamEpoch: number;
  readonly shell: string;
  readonly args: string[];
  readonly cwd: string;
  readonly createdAt: number;

  private state: SessionState = 'Starting';
  private cols: number;
  private rows: number;
  private exitedAt: number | null = null;
  private exited = false;
  private finishing = false;
  private killReason: 'killed' | 'failed' = 'killed';
  private finalSeq = 0;
  private lastSeq = 0;
  private lastSentSeq = 0;
  private ackedSeq = 0;
  private readonly replay: ReplayRing;
  private readonly batcher: OutputBatcher;
  private readonly unacked: OutputEntry[] = [];
  private unackedBytes = 0;
  private paused = false;
  private failSafeTimer: NodeJS.Timeout | null = null;
  private killTimer: NodeJS.Timeout | null = null;
  private tombstoneTimer: NodeJS.Timeout | null = null;
  private inputRefillTimer: NodeJS.Timeout | null = null;
  private inputPendingBytes = 0;
  private writeBackpressured = false;
  private dataDisposable: PtyDisposable | null = null;
  private exitDisposable: PtyDisposable | null = null;
  private readonly exitWaiters = new Set<ExitWaiter>();

  private readonly highWaterBytes: number;
  private readonly lowWaterBytes: number;
  private readonly failSafeMs: number;
  private readonly killTimeoutMs: number;
  private readonly tombstoneTtlMs: number;
  private readonly postAckGraceMs: number;
  private readonly inputBudgetBytes: number;
  private readonly inputRefillMs: number;
  private readonly inputRefillBytes: number;
  private readonly now: () => number;

  constructor(private readonly options: SessionOptions) {
    this.sessionId = options.sessionId;
    this.sessionKey = options.sessionKey ?? null;
    this.streamEpoch = options.streamEpoch;
    this.shell = options.shell;
    this.args = options.args;
    this.cwd = options.cwd;
    this.cols = options.cols;
    this.rows = options.rows;
    this.createdAt = (options.now ?? Date.now)();
    this.now = options.now ?? Date.now;
    this.highWaterBytes = options.highWaterBytes ?? DEFAULT_HIGH_WATER_BYTES;
    this.lowWaterBytes = options.lowWaterBytes ?? DEFAULT_LOW_WATER_BYTES;
    this.failSafeMs = options.failSafeMs ?? DEFAULT_FAIL_SAFE_MS;
    this.killTimeoutMs = options.killTimeoutMs ?? DEFAULT_KILL_TIMEOUT_MS;
    this.tombstoneTtlMs = options.tombstoneTtlMs ?? DEFAULT_TOMBSTONE_TTL_MS;
    this.postAckGraceMs = options.postAckGraceMs ?? DEFAULT_POST_ACK_GRACE_MS;
    this.inputBudgetBytes = options.inputBudgetBytes ?? DEFAULT_INPUT_BUDGET_BYTES;
    this.inputRefillMs = options.inputRefillMs ?? DEFAULT_INPUT_REFILL_MS;
    this.inputRefillBytes = options.inputRefillBytes ?? DEFAULT_INPUT_REFILL_BYTES;
    this.replay = new ReplayRing();
    this.batcher = new OutputBatcher((batch) => this.handleBatch(batch));
  }

  get pty(): PtyProcess {
    return this.options.pty;
  }

  get currentState(): SessionState {
    return this.state;
  }

  get isActive(): boolean {
    return this.state === 'Starting' || this.state === 'Running' || this.state === 'Killing';
  }

  get canAttach(): boolean {
    return this.state === 'Starting' || this.state === 'Running';
  }

  start(): void {
    this.dataDisposable = this.pty.onData((data) => this.handleData(data));
    this.exitDisposable = this.pty.onExit((event) => this.handlePtyExit(event));
    this.state = 'Running';
  }

  write(data: string): WriteResult {
    if (this.state !== 'Running') {
      throw new HostError(
        this.state === 'Exited' || this.state === 'Failed' ? 'SESSION_EXITED' : 'SESSION_NOT_RUNNING',
        `session is not writable: ${this.state}`,
      );
    }
    if (data.length === 0) {
      return { acceptedBytes: 0 };
    }
    const bytes = utf8Bytes(data);
    if (bytes > MAX_INPUT_BYTES) {
      throw new HostError('INPUT_TOO_LARGE', `input ${bytes} bytes exceeds ${MAX_INPUT_BYTES}`);
    }
    if (this.inputPendingBytes + bytes > this.inputBudgetBytes) {
      this.writeBackpressured = true;
      this.scheduleInputRefill();
      throw new HostError('WRITE_BACKPRESSURE', 'terminal input budget is exhausted', {
        retryable: true,
        details: {
          retryAfterMs: this.inputRefillMs,
          pendingBytes: this.inputPendingBytes,
          budgetBytes: this.inputBudgetBytes,
        },
      });
    }

    this.inputPendingBytes += bytes;
    try {
      this.pty.write(data);
    } catch (error) {
      this.inputPendingBytes = Math.max(0, this.inputPendingBytes - bytes);
      throw new HostError('WRITE_FAILED', 'failed to write to PTY', { cause: error });
    }
    this.batcher.noteInput();
    this.scheduleInputRefill();
    return { acceptedBytes: bytes };
  }

  resize(cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || cols > 1_000 || rows < 1 || rows > 1_000) {
      throw new HostError('INVALID_PARAMS', 'cols and rows must be integers between 1 and 1000');
    }
    if (this.state !== 'Running') {
      throw new HostError(
        this.state === 'Exited' || this.state === 'Failed' ? 'SESSION_EXITED' : 'SESSION_NOT_RUNNING',
        `session is not resizable: ${this.state}`,
      );
    }
    try {
      this.pty.resize(cols, rows);
      this.cols = cols;
      this.rows = rows;
    } catch (error) {
      throw new HostError('RESIZE_FAILED', 'failed to resize PTY', { cause: error });
    }
  }

  ack(streamEpoch: number, seq: number): void {
    if (streamEpoch !== this.streamEpoch) {
      throw new HostError('STREAM_EPOCH_MISMATCH', `streamEpoch ${streamEpoch} does not match ${this.streamEpoch}`);
    }
    if (!Number.isInteger(seq) || seq < 0) {
      throw new HostError('INVALID_PARAMS', 'seq must be a non-negative integer');
    }
    this.ackedSeq = Math.max(this.ackedSeq, Math.min(seq, this.lastSentSeq));

    while (this.unacked.length > 0) {
      const first = this.unacked[0];
      if (!first || first.seq > this.ackedSeq) {
        break;
      }
      this.unacked.shift();
      this.unackedBytes = Math.max(0, this.unackedBytes - first.bytes);
    }

    if (this.exited) {
      if (this.ackedSeq >= this.finalSeq) {
        this.scheduleTombstone(this.postAckGraceMs);
      }
      return;
    }

    if (this.paused && this.unackedBytes <= this.lowWaterBytes) {
      this.resumePty('ack');
    }
  }

  snapshot(afterSeq: number | null): SnapshotResult {
    if (afterSeq !== null && (!Number.isInteger(afterSeq) || afterSeq < 0)) {
      throw new HostError('INVALID_PARAMS', 'afterSeq must be null or a non-negative integer');
    }
    this.batcher.flush();
    const result = this.replay.snapshot(afterSeq);
    if (result.unavailable) {
      throw new HostError('SNAPSHOT_UNAVAILABLE', 'requested output sequence is no longer in the replay buffer', {
        details: { firstSeq: result.firstSeq },
      });
    }

    const chunks: string[] = [];
    for (const entry of result.entries) {
      chunks.push(...splitByUtf8Bytes(entry.data, MAX_OUTPUT_EVENT_BYTES));
    }
    const first = result.entries[0];
    const last = result.entries[result.entries.length - 1];
    const firstSeq = first ? first.seq : (afterSeq ?? 0) + 1;
    const endSeq = last ? last.seq : (afterSeq ?? 0);
    const totalBytes = result.entries.reduce((sum, entry) => sum + entry.bytes, 0);

    return {
      snapshotId: randomUUID(),
      sessionId: this.sessionId,
      streamEpoch: this.streamEpoch,
      firstSeq,
      endSeq,
      totalBytes,
      chunkCount: chunks.length,
      chunks,
      degraded: afterSeq === null && (first?.seq ?? 1) > 1,
    };
  }

  kill(reason: 'killed' | 'failed' = 'killed'): KillResult {
    if (this.exited) {
      return { state: 'alreadyExited' };
    }
    if (this.state === 'Killing') {
      return { state: 'killing' };
    }
    this.killReason = reason;
    this.state = 'Killing';
    this.resumePty('kill');
    this.batcher.flush();

    try {
      if (process.platform === 'win32') {
        this.pty.kill();
      } else {
        this.pty.kill('SIGTERM');
        this.killTimer = setTimeout(() => {
          this.killTimer = null;
          if (!this.exited) {
            this.options.logger?.warn('kill_escalated', { sessionId: this.sessionId });
            try {
              this.pty.kill('SIGKILL');
            } catch (error) {
              this.options.logger?.error('kill_failed', {
                sessionId: this.sessionId,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }, this.killTimeoutMs);
      }
    } catch (error) {
      this.options.logger?.error('kill_failed', {
        sessionId: this.sessionId,
        message: error instanceof Error ? error.message : String(error),
      });
      this.finishExit(1, null, 'failed', 'KILL_FAILED');
    }
    return { state: 'killing' };
  }

  forceKill(): void {
    if (this.exited) {
      return;
    }
    try {
      if (process.platform === 'win32') {
        this.pty.kill();
      } else {
        this.pty.kill('SIGKILL');
      }
    } catch {
      this.finishExit(1, null, 'failed', 'FORCE_KILL_FAILED');
    }
  }

  waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.exited) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const waiter: ExitWaiter = {
        resolve,
        timer: setTimeout(() => {
          this.exitWaiters.delete(waiter);
          resolve(false);
        }, timeoutMs),
      };
      this.exitWaiters.add(waiter);
    });
  }

  dispose(): void {
    this.clearRuntimeTimers();
    this.clearTombstoneTimer();
    this.batcher.dispose();
    this.dataDisposable?.dispose();
    this.exitDisposable?.dispose();
    this.dataDisposable = null;
    this.exitDisposable = null;
  }

  info(): SessionInfo {
    return {
      sessionId: this.sessionId,
      sessionKey: this.sessionKey,
      state: this.state,
      pid: this.pty.pid,
      cols: this.cols,
      rows: this.rows,
      createdAt: this.createdAt,
      exitedAt: this.exitedAt,
    };
  }

  private handleData(data: string): void {
    if (this.exited || (this.state !== 'Running' && this.state !== 'Killing')) {
      return;
    }
    for (const chunk of splitByUtf8Bytes(data, MAX_OUTPUT_EVENT_BYTES)) {
      const entry = this.replay.append(chunk);
      this.lastSeq = entry.seq;
      this.batcher.push(entry);
    }
  }

  private handleBatch(batch: {
    firstSeq: number;
    endSeq: number;
    data: string;
    bytes: number;
    entries: OutputEntry[];
  }): void {
    this.lastSentSeq = Math.max(this.lastSentSeq, batch.endSeq);
    this.options.onOutput({
      sessionId: this.sessionId,
      streamEpoch: this.streamEpoch,
      firstSeq: batch.firstSeq,
      endSeq: batch.endSeq,
      data: batch.data,
      bytes: batch.bytes,
    });

    for (const entry of batch.entries) {
      this.unacked.push(entry);
      this.unackedBytes += entry.bytes;
    }

    if (this.state === 'Running' && !this.finishing && !this.paused && this.unackedBytes > this.highWaterBytes) {
      this.pausePty();
    }
  }

  private handlePtyExit(event: PtyExit): void {
    const reason = this.state === 'Killing' ? this.killReason : 'exited';
    this.finishExit(event.exitCode, event.signal ?? null, reason, null);
  }

  private finishExit(
    exitCode: number,
    signal: number | null,
    reason: 'exited' | 'killed' | 'failed',
    message: string | null,
  ): void {
    if (this.exited) {
      return;
    }
    this.finishing = true;
    this.clearRuntimeTimers();
    this.batcher.flush();
    this.finalSeq = this.lastSeq;
    this.paused = false;
    this.exited = true;
    this.exitedAt = this.now();
    this.state = reason === 'failed' ? 'Failed' : 'Exited';
    this.dataDisposable?.dispose();
    this.exitDisposable?.dispose();
    this.dataDisposable = null;
    this.exitDisposable = null;

    this.options.onExit({
      sessionId: this.sessionId,
      streamEpoch: this.streamEpoch,
      finalSeq: this.finalSeq,
      exitCode,
      signal,
      reason,
      message,
    });
    this.scheduleTombstone(this.tombstoneTtlMs);

    for (const waiter of this.exitWaiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(true);
    }
    this.exitWaiters.clear();
  }

  private pausePty(): void {
    if (this.paused || this.exited) {
      return;
    }
    try {
      this.pty.pause();
      this.paused = true;
      this.options.logger?.debug('pty_paused', { sessionId: this.sessionId, unackedBytes: this.unackedBytes });
    } catch (error) {
      this.options.logger?.warn('pty_pause_failed', {
        sessionId: this.sessionId,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    this.failSafeTimer = setTimeout(() => {
      this.failSafeTimer = null;
      if (!this.paused || this.exited) {
        return;
      }
      this.paused = false;
      try {
        this.pty.resume();
      } catch {
        return;
      }
      this.options.logger?.warn('flow_control_failsafe', {
        sessionId: this.sessionId,
        unackedBytes: this.unackedBytes,
      });
    }, this.failSafeMs);
  }

  private resumePty(reason: string): void {
    if (!this.paused) {
      return;
    }
    this.paused = false;
    if (this.failSafeTimer) {
      clearTimeout(this.failSafeTimer);
      this.failSafeTimer = null;
    }
    if (this.exited) {
      return;
    }
    try {
      this.pty.resume();
      this.options.logger?.debug('pty_resumed', { sessionId: this.sessionId, reason });
    } catch (error) {
      this.options.logger?.warn('pty_resume_failed', {
        sessionId: this.sessionId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private scheduleInputRefill(): void {
    if (this.inputRefillTimer || this.inputPendingBytes === 0) {
      return;
    }
    this.inputRefillTimer = setTimeout(() => {
      this.inputRefillTimer = null;
      if (this.inputPendingBytes === 0) {
        return;
      }
      this.inputPendingBytes = Math.max(0, this.inputPendingBytes - this.inputRefillBytes);
      if (this.writeBackpressured && this.inputPendingBytes < this.inputBudgetBytes) {
        this.writeBackpressured = false;
        this.options.onWriteReady({
          sessionId: this.sessionId,
          streamEpoch: this.streamEpoch,
          retryAfterMs: 0,
        });
      }
      if (this.inputPendingBytes > 0) {
        this.scheduleInputRefill();
      }
    }, this.inputRefillMs);
  }

  private scheduleTombstone(delayMs: number): void {
    this.clearTombstoneTimer();
    this.tombstoneTimer = setTimeout(() => {
      this.tombstoneTimer = null;
      this.options.onExpire?.(this.sessionId);
      this.dispose();
    }, delayMs);
  }

  private clearTombstoneTimer(): void {
    if (this.tombstoneTimer) {
      clearTimeout(this.tombstoneTimer);
      this.tombstoneTimer = null;
    }
  }

  private clearRuntimeTimers(): void {
    if (this.failSafeTimer) {
      clearTimeout(this.failSafeTimer);
      this.failSafeTimer = null;
    }
    if (this.killTimer) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
    if (this.inputRefillTimer) {
      clearTimeout(this.inputRefillTimer);
      this.inputRefillTimer = null;
    }
  }
}
