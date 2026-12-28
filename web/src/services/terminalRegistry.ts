import type {
  CreateResult,
  ExitPayload,
  OutputPayload,
  SnapshotResult,
} from '../types';
import { terminalService, toApiError } from './terminalService';

const WRITE_QUEUE_MAX_BYTES = 512 * 1024;
const WRITE_QUEUE_MAX_ENTRIES = 64;
const PRE_ATTACH_MAX_BYTES = 256 * 1024;
const PRE_ATTACH_MAX_ENTRIES = 32;
const ACK_DELAY_MS = 50;
const ACK_BYTES_THRESHOLD = 32 * 1024;
const MAX_RECOVERY_ATTEMPTS = 3;
const TOMBSTONE_TTL_MS = 30_000;

export interface TerminalSink {
  reset(): void;
  write(data: string, callback?: () => void): void;
  writeln(data: string): void;
}

export interface RegistryIpc {
  ackOutput(sessionId: string, endSeq: number): void;
  getSnapshot(sessionId: string, afterSeq: number | null): Promise<SnapshotResult>;
}

export interface SessionCallbacks {
  onExit: (payload: ExitPayload) => void;
  onLiveOutput?: (data: string) => void;
  onDegraded?: (message: string) => void;
  onSnapshotStart?: () => void;
  onSnapshotEnd?: () => void;
}

interface QueueEntry {
  firstSeq: number;
  endSeq: number;
  data: string;
  bytes: number;
}

interface PendingSession {
  streamEpoch: number;
  outputs: OutputPayload[];
  bytes: number;
  overflowed: boolean;
  exit: ExitPayload | null;
}

interface Tombstone {
  exit: ExitPayload;
  expiresAt: number;
}

export interface SessionRuntimeSnapshot {
  sessionId: string;
  streamEpoch: number;
  state: 'streaming' | 'recovering' | 'exited' | 'disposed';
  lastQueuedSeq: number;
  lastAckedSeq: number;
  pendingBytes: number;
  queuedEntries: number;
  recoveryBufferedEntries: number;
  degraded: boolean;
}

export class SessionStream {
  private state: 'streaming' | 'recovering' | 'exited' | 'disposed' = 'streaming';
  private lastQueuedSeq = 0;
  private lastAckedSeq = 0;
  private pendingBytes = 0;
  private queue: QueueEntry[] = [];
  private recoveryBuffer: OutputPayload[] = [];
  private writeInFlight = false;
  private exitPayload: ExitPayload | null = null;
  private exitNotified = false;
  private recoveryRequested = false;
  private recovering = false;
  private recoveryAttempts = 0;
  private degraded = false;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingAckSeq = 0;
  private sentAckSeq = 0;
  private pendingAckBytes = 0;

  constructor(
    readonly sessionId: string,
    readonly streamEpoch: number,
    private readonly ipc: RegistryIpc,
    private readonly sink: TerminalSink,
    private readonly callbacks: SessionCallbacks,
  ) {}

  acceptOutput(payload: OutputPayload): void {
    if (this.state === 'exited' || this.state === 'disposed') {
      return;
    }
    if (this.state === 'recovering') {
      this.bufferRecovery(payload);
      return;
    }
    if (payload.endSeq <= this.lastQueuedSeq) {
      return;
    }
    if (this.isGap(payload)) {
      if (this.degraded) {
        this.notifyDegraded('输出序号不连续，已跳过不可恢复片段');
        this.lastQueuedSeq = payload.firstSeq - 1;
      } else {
        this.requestRecovery();
        this.bufferRecovery(payload);
        return;
      }
    }
    if (this.wouldOverflow(payload)) {
      this.requestRecovery();
      this.bufferRecovery(payload);
      return;
    }
    this.queue.push(payload);
    this.pendingBytes += payload.bytes;
    this.lastQueuedSeq = payload.endSeq;
    this.drain();
  }

  acceptExit(payload: ExitPayload): void {
    if (this.state === 'exited' || this.state === 'disposed' || this.exitPayload) {
      return;
    }
    this.exitPayload = payload;
    if (
      !this.degraded &&
      (payload.streamEpoch !== this.streamEpoch || payload.finalSeq > this.lastQueuedSeq)
    ) {
      this.requestRecovery();
    } else {
      this.maybeFinishExit();
    }
  }

  flushAckNow(): void {
    if (this.ackTimer !== null) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
    if (this.pendingAckSeq > this.sentAckSeq) {
      const endSeq = this.pendingAckSeq;
      this.sentAckSeq = endSeq;
      this.pendingAckBytes = 0;
      this.ipc.ackOutput(this.sessionId, endSeq);
      this.maybeFinishExit();
    }
  }

  primeWithSnapshot(snapshot: SnapshotResult): void {
    if (snapshot.sessionId !== this.sessionId || snapshot.streamEpoch !== this.streamEpoch) {
      this.callbacks.onSnapshotEnd?.();
      return;
    }
    this.callbacks.onSnapshotStart?.();
    this.sink.reset();
    let remaining = snapshot.chunks.length;
    let stateReady = false;
    let finished = false;
    const finish = (): void => {
      if (!stateReady || remaining > 0 || finished) {
        return;
      }
      finished = true;
      this.callbacks.onSnapshotEnd?.();
    };
    for (const chunk of snapshot.chunks) {
      this.sink.write(chunk, () => {
        remaining -= 1;
        finish();
      });
    }
    this.lastQueuedSeq = snapshot.endSeq;
    this.lastAckedSeq = snapshot.endSeq;
    this.pendingBytes = 0;
    this.pendingAckSeq = Math.max(this.pendingAckSeq, snapshot.endSeq);
    this.recoveryBuffer = [];
    this.recoveryAttempts = 0;
    stateReady = true;
    this.flushAckNow();
    if (snapshot.degraded) {
      this.sink.writeln('\r\n[输出已恢复，部分历史不可用]');
      this.callbacks.onDegraded?.('snapshot degraded');
    }
    finish();
  }

  dispose(): void {
    if (this.state === 'disposed') {
      return;
    }
    this.state = 'disposed';
    if (this.ackTimer !== null) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
    this.queue = [];
    this.recoveryBuffer = [];
  }

  snapshot(): SessionRuntimeSnapshot {
    return {
      sessionId: this.sessionId,
      streamEpoch: this.streamEpoch,
      state: this.state,
      lastQueuedSeq: this.lastQueuedSeq,
      lastAckedSeq: this.lastAckedSeq,
      pendingBytes: this.pendingBytes,
      queuedEntries: this.queue.length,
      recoveryBufferedEntries: this.recoveryBuffer.length,
      degraded: this.degraded,
    };
  }

  private isGap(payload: OutputPayload): boolean {
    return payload.streamEpoch !== this.streamEpoch || payload.firstSeq !== this.lastQueuedSeq + 1;
  }

  private wouldOverflow(payload: OutputPayload): boolean {
    return (
      this.queue.length + 1 > WRITE_QUEUE_MAX_ENTRIES ||
      this.pendingBytes + payload.bytes > WRITE_QUEUE_MAX_BYTES
    );
  }

  private drain(): void {
    if (
      this.state !== 'streaming' ||
      this.writeInFlight ||
      this.queue.length === 0 ||
      this.recoveryRequested
    ) {
      return;
    }
    const entry = this.queue.shift();
    if (!entry) {
      return;
    }
    this.writeInFlight = true;
    this.callbacks.onLiveOutput?.(entry.data);
    this.sink.write(entry.data, () => {
      this.writeInFlight = false;
      if (this.state === 'disposed' || this.state === 'exited') {
        return;
      }
      this.lastAckedSeq = Math.max(this.lastAckedSeq, entry.endSeq);
      this.pendingBytes = Math.max(0, this.pendingBytes - entry.bytes);
      if (this.recoveryRequested) {
        void this.performRecovery();
        return;
      }
      this.queueAck(entry.endSeq, entry.bytes);
      this.drain();
      this.maybeFinishExit();
    });
  }

  private queueAck(endSeq: number, bytes: number): void {
    this.pendingAckSeq = Math.max(this.pendingAckSeq, endSeq);
    this.pendingAckBytes += bytes;
    if (this.pendingAckBytes >= ACK_BYTES_THRESHOLD) {
      this.flushAckNow();
      return;
    }
    if (this.ackTimer === null) {
      this.ackTimer = setTimeout(() => {
        this.ackTimer = null;
        this.flushAckNow();
      }, ACK_DELAY_MS);
    }
  }

  private requestRecovery(): void {
    if (this.state !== 'streaming') {
      return;
    }
    this.recoveryRequested = true;
    this.queue = [];
    this.pendingBytes = 0;
    if (!this.writeInFlight) {
      void this.performRecovery();
    }
  }

  private async performRecovery(): Promise<void> {
    if (this.recovering || this.state !== 'streaming' || !this.recoveryRequested) {
      return;
    }
    this.recovering = true;
    this.recoveryRequested = false;
    this.state = 'recovering';
    this.recoveryAttempts += 1;
    if (this.recoveryAttempts > MAX_RECOVERY_ATTEMPTS) {
      this.degrade();
      return;
    }

    try {
      const snapshot = await this.fetchSnapshot();
      await this.applySnapshot(snapshot);
      this.state = 'streaming';
      this.recovering = false;
      this.replayRecoveryBuffer();
    } catch (error) {
      const apiError = toApiError(error);
      if (apiError.code === 'SESSION_EXITED' && this.exitPayload) {
        this.state = 'streaming';
        this.recovering = false;
        this.degrade('会话已退出，尾部输出不可恢复');
        return;
      }
      this.recovering = false;
      if (this.recoveryAttempts >= MAX_RECOVERY_ATTEMPTS) {
        this.state = 'streaming';
        this.degrade(`输出恢复失败：${apiError.code}`);
      } else {
        this.state = 'streaming';
        this.requestRecovery();
      }
    }
  }

  private async fetchSnapshot(): Promise<SnapshotResult> {
    const afterSeq = this.lastAckedSeq;
    try {
      return await this.ipc.getSnapshot(this.sessionId, afterSeq);
    } catch (error) {
      if (afterSeq !== null && toApiError(error).code === 'SNAPSHOT_UNAVAILABLE') {
        return this.ipc.getSnapshot(this.sessionId, null);
      }
      throw error;
    }
  }

  private async applySnapshot(snapshot: SnapshotResult): Promise<void> {
    this.callbacks.onSnapshotStart?.();
    try {
      this.sink.reset();
      for (const chunk of snapshot.chunks) {
        await writeAndWait(this.sink, chunk);
      }
      this.lastQueuedSeq = snapshot.endSeq;
      this.lastAckedSeq = snapshot.endSeq;
      this.pendingBytes = 0;
      this.pendingAckSeq = Math.max(this.pendingAckSeq, snapshot.endSeq);
      this.flushAckNow();
      if (snapshot.degraded) {
        this.sink.writeln('\r\n[输出已恢复，部分历史不可用]');
        this.callbacks.onDegraded?.('snapshot degraded');
      }
    } finally {
      this.callbacks.onSnapshotEnd?.();
    }
  }

  private replayRecoveryBuffer(): void {
    const buffered = this.recoveryBuffer;
    this.recoveryBuffer = [];
    for (let index = 0; index < buffered.length; index += 1) {
      const payload = buffered[index];
      if (!payload || payload.endSeq <= this.lastQueuedSeq) {
        continue;
      }
      if (this.isGap(payload)) {
        if (this.degraded) {
          this.lastQueuedSeq = payload.firstSeq - 1;
        } else {
          this.recoveryBuffer = buffered.slice(index);
          this.requestRecovery();
          return;
        }
      }
      if (this.wouldOverflow(payload)) {
        this.recoveryBuffer = buffered.slice(index);
        this.requestRecovery();
        return;
      }
      this.queue.push(payload);
      this.pendingBytes += payload.bytes;
      this.lastQueuedSeq = payload.endSeq;
    }
    this.recoveryAttempts = 0;
    this.drain();
    this.maybeFinishExit();
  }

  private bufferRecovery(payload: OutputPayload): void {
    this.recoveryBuffer.push(payload);
    let bytes = this.recoveryBuffer.reduce((total, item) => total + item.bytes, 0);
    while (
      this.recoveryBuffer.length > WRITE_QUEUE_MAX_ENTRIES ||
      bytes > WRITE_QUEUE_MAX_BYTES
    ) {
      const removed = this.recoveryBuffer.shift();
      if (!removed) {
        break;
      }
      bytes -= removed.bytes;
    }
  }

  private degrade(message = '输出恢复失败，已进入降级模式'): void {
    this.recovering = false;
    this.recoveryRequested = false;
    this.state = 'streaming';
    this.degraded = true;
    this.recoveryAttempts = 0;
    this.recoveryBuffer = [];
    this.sink.writeln(`\r\n[${message}]`);
    this.notifyDegraded(message);
    if (this.exitPayload) {
      const finalSeq = Math.max(this.exitPayload.finalSeq, this.lastQueuedSeq);
      this.lastQueuedSeq = finalSeq;
      this.lastAckedSeq = Math.max(this.lastAckedSeq, finalSeq);
      this.pendingAckSeq = Math.max(this.pendingAckSeq, finalSeq);
      this.flushAckNow();
      this.maybeFinishExit();
    } else {
      this.drain();
    }
  }

  private notifyDegraded(message: string): void {
    this.callbacks.onDegraded?.(message);
  }

  private maybeFinishExit(): void {
    const payload = this.exitPayload;
    if (!payload || this.exitNotified || this.state !== 'streaming') {
      return;
    }
    if (this.queue.length > 0 || this.writeInFlight || this.recoveryRequested) {
      return;
    }
    if (this.lastAckedSeq < payload.finalSeq && !this.degraded) {
      return;
    }
    this.flushAckNow();
    this.exitNotified = true;
    this.state = 'exited';
    this.callbacks.onExit(payload);
  }
}

function writeAndWait(sink: TerminalSink, data: string): Promise<void> {
  return new Promise((resolve) => {
    sink.write(data, resolve);
  });
}

class TerminalRegistry {
  private startPromise: Promise<void> | null = null;
  private readonly streams = new Map<string, SessionStream>();
  private readonly pending = new Map<string, PendingSession>();
  private readonly tombstones = new Map<string, Tombstone>();
  private readonly unsubscribers: Array<() => void> = [];
  private lifecycleInstalled = false;

  async ensureStarted(): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = (async () => {
        this.unsubscribers.push(
          terminalService.onOutput((payload) => this.handleOutput(payload)),
          terminalService.onExit((payload) => this.handleExit(payload)),
        );
        this.installLifecycleListeners();
        await terminalService.init();
      })();
    }
    return this.startPromise;
  }

  async register(created: CreateResult): Promise<void> {
    await this.ensureStarted();
    const existing = this.pending.get(created.sessionId);
    if (existing) {
      existing.streamEpoch = created.streamEpoch;
      return;
    }
    this.pending.set(created.sessionId, {
      streamEpoch: created.streamEpoch,
      outputs: [],
      bytes: 0,
      overflowed: false,
      exit: null,
    });
    this.prunePending();
  }

  attach(
    sessionId: string,
    sink: TerminalSink,
    callbacks: SessionCallbacks,
    initialSnapshot: SnapshotResult | null = null,
  ): () => void {
    const pending = this.pending.get(sessionId);
    this.pending.delete(sessionId);
    const streamEpoch = initialSnapshot?.streamEpoch ?? pending?.streamEpoch ?? 1;
    const stream = new SessionStream(
      sessionId,
      streamEpoch,
      {
        ackOutput: (id, endSeq) => terminalService.ackOutput(id, endSeq),
        getSnapshot: (id, afterSeq) => terminalService.getSnapshot(id, afterSeq),
      },
      sink,
      {
        onExit: (payload) => {
          this.recordTombstone(payload);
          callbacks.onExit(payload);
        },
        onLiveOutput: callbacks.onLiveOutput,
        onDegraded: callbacks.onDegraded,
        onSnapshotStart: callbacks.onSnapshotStart,
        onSnapshotEnd: callbacks.onSnapshotEnd,
      },
    );
    if (initialSnapshot) {
      stream.primeWithSnapshot(initialSnapshot);
    }
    this.streams.set(sessionId, stream);

    if (pending) {
      for (const output of pending.outputs) {
        stream.acceptOutput(output);
      }
      if (pending.exit) {
        stream.acceptExit(pending.exit);
      }
    }

    return () => {
      if (this.streams.get(sessionId) === stream) {
        this.streams.delete(sessionId);
      }
      stream.dispose();
    };
  }

  flushAllAcks(): void {
    for (const stream of this.streams.values()) {
      stream.flushAckNow();
    }
  }

  runtimeSnapshot(): SessionRuntimeSnapshot[] {
    this.pruneTombstones();
    return [...this.streams.values()].map((stream) => stream.snapshot());
  }

  tombstoneSnapshot(): ExitPayload[] {
    this.pruneTombstones();
    return [...this.tombstones.values()].map((item) => item.exit);
  }

  private handleOutput(payload: OutputPayload): void {
    const stream = this.streams.get(payload.sessionId);
    if (stream) {
      stream.acceptOutput(payload);
      return;
    }
    const pending = this.getOrCreatePending(payload.sessionId, payload.streamEpoch);
    pending.outputs.push(payload);
    pending.bytes += payload.bytes;
    while (
      pending.outputs.length > PRE_ATTACH_MAX_ENTRIES ||
      pending.bytes > PRE_ATTACH_MAX_BYTES
    ) {
      const removed = pending.outputs.shift();
      if (!removed) {
        break;
      }
      pending.bytes -= removed.bytes;
      pending.overflowed = true;
    }
  }

  private handleExit(payload: ExitPayload): void {
    const stream = this.streams.get(payload.sessionId);
    if (stream) {
      stream.acceptExit(payload);
      return;
    }
    this.recordTombstone(payload);
    const pending = this.getOrCreatePending(payload.sessionId, payload.streamEpoch);
    pending.exit = payload;
  }

  private getOrCreatePending(sessionId: string, streamEpoch: number): PendingSession {
    let pending = this.pending.get(sessionId);
    if (!pending) {
      pending = {
        streamEpoch,
        outputs: [],
        bytes: 0,
        overflowed: false,
        exit: null,
      };
      this.pending.set(sessionId, pending);
      this.prunePending();
    }
    return pending;
  }

  private prunePending(): void {
    while (this.pending.size > 64) {
      const oldest = this.pending.keys().next().value as string | undefined;
      if (oldest === undefined) {
        break;
      }
      this.pending.delete(oldest);
    }
  }

  private recordTombstone(exit: ExitPayload): void {
    this.tombstones.set(exit.sessionId, {
      exit,
      expiresAt: Date.now() + TOMBSTONE_TTL_MS,
    });
    this.pruneTombstones();
  }

  private pruneTombstones(): void {
    const now = Date.now();
    for (const [sessionId, tombstone] of this.tombstones) {
      if (tombstone.expiresAt <= now) {
        this.tombstones.delete(sessionId);
      }
    }
  }

  private installLifecycleListeners(): void {
    if (this.lifecycleInstalled || typeof document === 'undefined') {
      return;
    }
    this.lifecycleInstalled = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.flushAllAcks();
      }
    });
    window.addEventListener('pagehide', () => {
      this.flushAllAcks();
    });
  }
}

export const terminalRegistry = new TerminalRegistry();
