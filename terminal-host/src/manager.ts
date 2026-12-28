import { randomUUID } from 'node:crypto';
import { HostError } from './errors.js';
import type { Logger } from './logger.js';
import {
  MAX_SESSIONS,
  type AckOutputParams,
  type CreateParams,
  type CreateResult,
  type KillResult,
  type ListResult,
  type ResizeParams,
  type SnapshotParams,
  type SnapshotResult,
  type WriteParams,
  type WriteResult,
} from './protocol.js';
import { defaultShell, resolveExecutable, shellCandidates, shellLaunchArgs, validateCwd } from './shell.js';
import { Session } from './session.js';
import type { PtyFactory } from './pty/node-pty.js';

export interface SessionManagerOptions {
  emitEvent: (event: string, payload: unknown) => void;
  onActivity?: (() => void) | undefined;
  spawnPty: PtyFactory;
  logger: Logger;
  maxSessions?: number;
  now?: (() => number) | undefined;
  killTimeoutMs?: number | undefined;
  tombstoneTtlMs?: number | undefined;
  postAckGraceMs?: number | undefined;
  failSafeMs?: number | undefined;
}

export class SessionManager {
  private readonly sessions = new Map<string, Session>();
  private readonly sessionKeys = new Map<string, string>();
  private readonly pendingSessionKeys = new Map<string, Promise<CreateResult>>();
  private readonly requestDedupe = new Map<string, CreateResult>();
  private maxSessions: number;
  private readonly now: () => number;

  constructor(private readonly options: SessionManagerOptions) {
    this.maxSessions = options.maxSessions ?? MAX_SESSIONS;
    this.now = options.now ?? Date.now;
  }

  get capacity(): number {
    return this.maxSessions;
  }

  setMaxSessions(value: number): void {
    if (!Number.isInteger(value) || value < 1 || value > 64) {
      throw new HostError('INVALID_PARAMS', 'maxSessions must be an integer between 1 and 64');
    }
    this.maxSessions = value;
  }

  activeCount(): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (session.isActive) {
        count += 1;
      }
    }
    return count;
  }

  async create(params: CreateParams): Promise<CreateResult> {
    const cached = this.requestDedupe.get(params.requestId);
    if (cached) {
      return cached;
    }
    if (!params.requestId || params.requestId.length > 128) {
      throw new HostError('INVALID_PARAMS', 'requestId must be a non-empty string of at most 128 characters');
    }
    if (!Number.isInteger(params.cols) || !Number.isInteger(params.rows) || params.cols < 1 || params.cols > 1_000 || params.rows < 1 || params.rows > 1_000) {
      throw new HostError('INVALID_PARAMS', 'cols and rows must be integers between 1 and 1000');
    }
    const sessionKey = params.sessionKey;
    if (sessionKey === undefined) {
      return this.createNew(params);
    }

    validateSessionKey(sessionKey);
    const existingId = this.sessionKeys.get(sessionKey);
    const existing = existingId ? this.sessions.get(existingId) : undefined;
    if (existing?.canAttach) {
      const reused = this.resultFor(existing, true);
      this.requestDedupe.set(params.requestId, reused);
      return reused;
    }
    this.sessionKeys.delete(sessionKey);

    const pending = this.pendingSessionKeys.get(sessionKey);
    if (pending) {
      const reused = { ...(await pending), reused: true };
      this.requestDedupe.set(params.requestId, reused);
      return reused;
    }

    const creation = this.createNew(params);
    this.pendingSessionKeys.set(sessionKey, creation);
    try {
      return await creation;
    } finally {
      if (this.pendingSessionKeys.get(sessionKey) === creation) {
        this.pendingSessionKeys.delete(sessionKey);
      }
    }
  }

  private async createNew(params: CreateParams): Promise<CreateResult> {
    if (this.activeCount() >= this.maxSessions) {
      throw new HostError('MAX_SESSIONS', `maximum ${this.maxSessions} active sessions reached`);
    }

    const shell = await this.resolveShell(params.shell);
    const cwd = await validateCwd(params.cwd ?? process.cwd());
    const requestedArgs = params.args ?? [];
    if (!Array.isArray(requestedArgs) || requestedArgs.some((arg) => typeof arg !== 'string')) {
      throw new HostError('INVALID_PARAMS', 'args must be an array of strings');
    }
    const args = shellLaunchArgs(shell, requestedArgs);

    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        env[key] = value;
      }
    }
    if (params.env) {
      for (const [key, value] of Object.entries(params.env)) {
        if (typeof value !== 'string') {
          throw new HostError('INVALID_PARAMS', 'env values must be strings');
        }
        env[key] = value;
      }
    }
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';

    let pty;
    try {
      pty = this.options.spawnPty(shell, args, {
        cols: params.cols,
        rows: params.rows,
        cwd,
        env,
      });
    } catch (error) {
      throw new HostError('PTY_CREATE_FAILED', 'failed to create PTY', { cause: error });
    }

    const sessionId = randomUUID();
    const session = new Session({
      sessionId,
      sessionKey: params.sessionKey ?? null,
      streamEpoch: 1,
      shell,
      args,
      cwd,
      cols: params.cols,
      rows: params.rows,
      pty,
      onOutput: (payload) => this.options.emitEvent('output', payload),
      onExit: (payload) => {
        this.unbindSession(sessionId);
        this.options.emitEvent('exit', payload);
        this.options.onActivity?.();
      },
      onWriteReady: (payload) => this.options.emitEvent('writeReady', payload),
      onExpire: (expiredId) => {
        this.unbindSession(expiredId);
        this.sessions.delete(expiredId);
        this.options.onActivity?.();
      },
      logger: this.options.logger,
      now: this.now,
      killTimeoutMs: this.options.killTimeoutMs,
      tombstoneTtlMs: this.options.tombstoneTtlMs,
      postAckGraceMs: this.options.postAckGraceMs,
      failSafeMs: this.options.failSafeMs,
    });
    this.sessions.set(sessionId, session);

    try {
      session.start();
    } catch (error) {
      this.sessions.delete(sessionId);
      this.unbindSession(sessionId);
      session.dispose();
      try {
        pty.kill();
      } catch {
        // ignored
      }
      throw new HostError('PTY_CREATE_FAILED', 'failed to start PTY session', { cause: error });
    }

    if (params.sessionKey) {
      this.sessionKeys.set(params.sessionKey, sessionId);
    }
    const result: CreateResult = {
      sessionId,
      streamEpoch: session.streamEpoch,
      cols: params.cols,
      rows: params.rows,
      shell,
      cwd,
      reused: false,
    };
    this.requestDedupe.set(params.requestId, result);
    this.options.logger.info('session_created', {
      sessionId,
      pid: pty.pid,
      cols: params.cols,
      rows: params.rows,
    });
    this.options.onActivity?.();
    return result;
  }

  attach(sessionKey: string): CreateResult {
    validateSessionKey(sessionKey);
    const sessionId = this.sessionKeys.get(sessionKey);
    const session = sessionId ? this.sessions.get(sessionId) : undefined;
    if (!session?.canAttach) {
      this.sessionKeys.delete(sessionKey);
      throw new HostError('SESSION_NOT_FOUND', `no active session for sessionKey: ${sessionKey}`);
    }
    return this.resultFor(session, true);
  }

  write(params: WriteParams): WriteResult {
    return this.requireSession(params.sessionId).write(params.data);
  }

  resize(params: ResizeParams): void {
    this.requireSession(params.sessionId).resize(params.cols, params.rows);
  }

  ackOutput(params: AckOutputParams): void {
    this.requireSession(params.sessionId).ack(params.streamEpoch, params.seq);
  }

  snapshot(params: SnapshotParams): SnapshotResult {
    return this.requireSession(params.sessionId).snapshot(params.afterSeq);
  }

  kill(sessionId: string): KillResult {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return { state: 'alreadyExited' };
    }
    this.unbindSession(sessionId);
    return session.kill('killed');
  }

  list(): ListResult {
    return {
      sessions: [...this.sessions.values()].map((session) => session.info()),
    };
  }

  async shutdown(timeoutMs = 1_800): Promise<void> {
    const active = [...this.sessions.values()].filter((session) => session.isActive);
    const waits = active.map((session) => session.waitForExit(timeoutMs));
    for (const session of active) {
      session.kill('killed');
    }
    const results = await Promise.all(waits);
    results.forEach((exited, index) => {
      if (!exited) {
        const session = active[index];
        if (session) {
          this.options.logger.warn('shutdown_timeout', { sessionId: session.sessionId });
          session.forceKill();
        }
      }
    });
    for (const session of this.sessions.values()) {
      session.dispose();
    }
    this.sessions.clear();
    this.sessionKeys.clear();
    this.pendingSessionKeys.clear();
  }

  private resultFor(session: Session, reused: boolean): CreateResult {
    const info = session.info();
    return {
      sessionId: session.sessionId,
      streamEpoch: session.streamEpoch,
      cols: info.cols,
      rows: info.rows,
      shell: session.shell,
      cwd: session.cwd,
      reused,
    };
  }

  private unbindSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session?.sessionKey) {
      return;
    }
    if (this.sessionKeys.get(session.sessionKey) === sessionId) {
      this.sessionKeys.delete(session.sessionKey);
    }
  }

  private requireSession(sessionId: string): Session {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new HostError('SESSION_NOT_FOUND', `session not found: ${sessionId}`);
    }
    return session;
  }

  private async resolveShell(preferred: string | undefined): Promise<string> {
    for (const candidate of shellCandidates(preferred)) {
      try {
        return await resolveExecutable(candidate);
      } catch (error) {
        if (!(error instanceof HostError) || error.code !== 'SHELL_NOT_FOUND') {
          throw error;
        }
      }
    }
    throw new HostError(
      'SHELL_NOT_FOUND',
      `no usable shell found${preferred ? `: ${preferred}` : ''}`,
      { details: { shell: preferred ?? defaultShell() } },
    );
  }
}

function validateSessionKey(sessionKey: string): void {
  if (
    sessionKey.length === 0
    || sessionKey.length > 128
    || /[\u0000-\u001f\u007f]/.test(sessionKey)
  ) {
    throw new HostError(
      'INVALID_PARAMS',
      'sessionKey must be a non-empty string of at most 128 characters without control characters',
    );
  }
}
