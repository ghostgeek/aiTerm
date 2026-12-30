import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  ApiError,
  CreateResult,
  ExitPayload,
  HostStatus,
  OutputPayload,
  SnapshotResult,
  WriteReadyPayload,
} from '../types';

const INPUT_CHUNK_CODE_UNITS = 64 * 1024;

export function toApiError(error: unknown): ApiError {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const candidate = error as Partial<ApiError>;
    if (typeof candidate.code === 'string') {
      return {
        code: candidate.code,
        message: typeof candidate.message === 'string' ? candidate.message : 'request failed',
        details: candidate.details,
        retryable: candidate.retryable ?? false,
      };
    }
  }
  return {
    code: 'UNKNOWN',
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
  };
}

class TerminalService {
  private initPromise: Promise<void> | null = null;
  private readonly unlisteners: UnlistenFn[] = [];
  private readonly outputListeners = new Set<(payload: OutputPayload) => void>();
  private readonly exitListeners = new Set<(payload: ExitPayload) => void>();
  private readonly inputQueues = new Map<string, Promise<void>>();
  private readonly writeReadyWaiters = new Map<string, Set<() => void>>();
  private readonly hostStatusListeners = new Set<(status: HostStatus) => void>();
  private lastHostStatus: HostStatus | null = null;

  async init(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const unlisteners = await Promise.all([
          listen<OutputPayload>('terminal://output', ({ payload }) => {
            for (const listener of [...this.outputListeners]) {
              listener(payload);
            }
          }),
          listen<ExitPayload>('terminal://exit', ({ payload }) => {
            for (const listener of [...this.exitListeners]) {
              listener(payload);
            }
          }),
          listen<WriteReadyPayload>('terminal://write-ready', ({ payload }) => {
            this.handleWriteReady(payload);
          }),
          listen<HostStatus>('terminal://host-status', ({ payload }) => {
            this.handleHostStatus(payload);
          }),
        ]);
        this.unlisteners.push(...unlisteners);
      })();
    }
    return this.initPromise;
  }

  onOutput(listener: (payload: OutputPayload) => void): () => void {
    this.outputListeners.add(listener);
    return () => {
      this.outputListeners.delete(listener);
    };
  }

  onExit(listener: (payload: ExitPayload) => void): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  async create(input: {
    cols: number;
    rows: number;
    shell?: string;
    cwd?: string;
    sessionKey?: string;
  }): Promise<CreateResult> {
    await this.init();
    const params: Record<string, unknown> = {
      requestId: crypto.randomUUID(),
      sessionKey: input.sessionKey ?? null,
      cols: input.cols,
      rows: input.rows,
      shell: input.shell ?? null,
      cwd: input.cwd ?? null,
    };
    return invoke<CreateResult>('terminal_create', params);
  }

  async attach(sessionKey: string): Promise<CreateResult | null> {
    await this.init();
    return invoke<CreateResult | null>('terminal_attach', { sessionKey });
  }

  write(sessionId: string, data: string): Promise<void> {
    const previous = this.inputQueues.get(sessionId) ?? Promise.resolve();
    const next = previous
      .then(() => this.writeChunked(sessionId, data))
      .catch((error: unknown) => {
        console.error('terminal write failed', toApiError(error));
      });
    this.inputQueues.set(sessionId, next);
    void next.finally(() => {
      if (this.inputQueues.get(sessionId) === next) {
        this.inputQueues.delete(sessionId);
      }
    });
    return next;
  }

  async resize(sessionId: string, cols: number, rows: number): Promise<void> {
    await this.init();
    await invoke('terminal_resize', { sessionId, cols, rows });
  }

  async kill(sessionId: string): Promise<void> {
    await this.init();
    await invoke('terminal_kill', { sessionId });
  }

  ackOutput(sessionId: string, endSeq: number): void {
    void invoke('terminal_ack_output', { sessionId, endSeq }).catch(() => {});
  }

  async getSnapshot(sessionId: string, afterSeq: number | null): Promise<SnapshotResult> {
    await this.init();
    return invoke<SnapshotResult>('terminal_get_snapshot', { sessionId, afterSeq });
  }

  async list(): Promise<unknown> {
    await this.init();
    return invoke('terminal_list');
  }

  async hostStatus(): Promise<HostStatus> {
    await this.init();
    return invoke<HostStatus>('terminal_host_status');
  }

  async retryHost(): Promise<HostStatus> {
    await this.init();
    return invoke<HostStatus>('terminal_retry_host');
  }

  async saveClipboardImage(mimeType: string, imageData: string): Promise<string> {
    return invoke<string>('save_clipboard_image', { mimeType, imageData });
  }

  onHostStatus(listener: (status: HostStatus) => void): () => void {
    this.hostStatusListeners.add(listener);
    if (this.lastHostStatus) {
      listener(this.lastHostStatus);
    }
    return () => {
      this.hostStatusListeners.delete(listener);
    };
  }

  private handleWriteReady(payload: WriteReadyPayload): void {
    const waiters = this.writeReadyWaiters.get(payload.sessionId);
    if (!waiters) {
      return;
    }
    this.writeReadyWaiters.delete(payload.sessionId);
    for (const resolve of [...waiters]) {
      resolve();
    }
  }

  private handleHostStatus(status: HostStatus): void {
    this.lastHostStatus = status;
    for (const listener of [...this.hostStatusListeners]) {
      listener(status);
    }
  }

  private async writeChunked(sessionId: string, data: string): Promise<void> {
    for (const chunk of splitInput(data, INPUT_CHUNK_CODE_UNITS)) {
      await this.writeWithRetry(sessionId, chunk);
    }
  }

  private async writeWithRetry(sessionId: string, data: string): Promise<void> {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      try {
        await invoke('terminal_write', { sessionId, data });
        return;
      } catch (error) {
        const apiError = toApiError(error);
        if (apiError.code !== 'WRITE_BACKPRESSURE') {
          throw apiError;
        }
        const retryAfter = typeof apiError.details?.retryAfterMs === 'number'
          ? apiError.details.retryAfterMs
          : 4;
        await this.waitForWriteReady(sessionId, retryAfter);
      }
    }
    throw new Error('terminal input backpressure retry limit exceeded');
  }

  private waitForWriteReady(sessionId: string, delayMs: number): Promise<void> {
    return new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timer);
        this.writeReadyWaiters.get(sessionId)?.delete(finish);
        resolve();
      };
      const waiters = this.writeReadyWaiters.get(sessionId) ?? new Set<() => void>();
      waiters.add(finish);
      this.writeReadyWaiters.set(sessionId, waiters);
      const timer = setTimeout(finish, Math.max(delayMs, 8));
    });
  }
}

function splitInput(data: string, maxCodeUnits: number): string[] {
  if (data.length <= maxCodeUnits) {
    return data.length === 0 ? [] : [data];
  }
  const chunks: string[] = [];
  let current = '';
  for (const character of data) {
    if (current.length + character.length > maxCodeUnits && current.length > 0) {
      chunks.push(current);
      current = '';
    }
    current += character;
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

export const terminalService = new TerminalService();
