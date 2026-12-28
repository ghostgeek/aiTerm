import { HostError, isHostError } from './errors.js';
import { Logger, parseLogLevel } from './logger.js';
import { SessionManager } from './manager.js';
import type { PtyFactory } from './pty/node-pty.js';
import {
  MAX_SESSIONS,
  PROTOCOL_VERSION,
  type AckOutputParams,
  type CreateParams,
  type HostMessage,
  type InitParams,
  type RpcRequest,
  type RpcResponse,
  type SnapshotParams,
  type WriteParams,
} from './protocol.js';
import { HOST_VERSION, NODE_PTY_VERSION, readConptyVersion } from './version.js';

export interface TerminalHostServerOptions {
  spawnPty: PtyFactory;
  logger?: Logger;
  maxSessions?: number;
  hostVersion?: string;
  now?: (() => number) | undefined;
  killTimeoutMs?: number | undefined;
  tombstoneTtlMs?: number | undefined;
  postAckGraceMs?: number | undefined;
  failSafeMs?: number | undefined;
  onActivity?: (() => void) | undefined;
}

export interface HandleResult {
  shutdown: boolean;
}

export class TerminalHostServer {
  private readonly logger: Logger;
  private readonly manager: SessionManager;
  private readonly hostVersion: string;
  private initialized = false;

  constructor(
    private readonly emitMessage: (message: HostMessage) => void,
    options: TerminalHostServerOptions,
  ) {
    this.logger = options.logger ?? new Logger();
    this.hostVersion = options.hostVersion ?? HOST_VERSION;
    this.manager = new SessionManager({
      emitEvent: (event, payload) => this.emitMessage({ event, payload }),
      spawnPty: options.spawnPty,
      logger: this.logger,
      maxSessions: options.maxSessions ?? MAX_SESSIONS,
      now: options.now,
      killTimeoutMs: options.killTimeoutMs,
      tombstoneTtlMs: options.tombstoneTtlMs,
      postAckGraceMs: options.postAckGraceMs,
      failSafeMs: options.failSafeMs,
      onActivity: options.onActivity,
    });
  }

  get sessions(): SessionManager {
    return this.manager;
  }

  async handleMessage(
    message: unknown,
    respond?: (message: HostMessage) => void,
  ): Promise<HandleResult> {
    const sendResponse = respond ?? ((response: HostMessage) => {
      this.emitMessage(response);
    });
    if (!isRecord(message) || typeof message.id !== 'number' || typeof message.method !== 'string') {
      this.logger.warn('invalid_request_envelope');
      return { shutdown: false };
    }
    const request = message as unknown as RpcRequest;

    try {
      const result = await this.dispatch(request);
      sendResponse({ id: request.id, ok: true, result } satisfies RpcResponse);
      return { shutdown: request.method === 'shutdown' };
    } catch (error) {
      const hostError = isHostError(error)
        ? error
        : new HostError('INTERNAL_ERROR', error instanceof Error ? error.message : String(error));
      this.logger.warn('request_failed', {
        method: request.method,
        code: hostError.code,
      });
      sendResponse({
        id: request.id,
        ok: false,
        error: {
          code: hostError.code,
          message: hostError.message,
          ...(hostError.details ? { details: hostError.details } : {}),
          retryable: hostError.retryable,
        },
      } satisfies RpcResponse);
      return { shutdown: false };
    }
  }

  async shutdown(): Promise<void> {
    await this.manager.shutdown();
  }

  private async dispatch(request: RpcRequest): Promise<unknown> {
    if (request.method === 'init') {
      return this.handleInit(request.params);
    }
    if (!this.initialized) {
      throw new HostError('HANDSHAKE_REQUIRED', 'init must be completed before other requests');
    }

    const params = asRecord(request.params ?? {}, `${request.method} params`);
    switch (request.method) {
      case 'create': {
        const createParams: CreateParams = {
          requestId: requiredString(params, 'requestId'),
          cols: requiredNumber(params, 'cols'),
          rows: requiredNumber(params, 'rows'),
        };
        const shell = optionalString(params, 'shell');
        const sessionKey = optionalString(params, 'sessionKey');
        const cwd = optionalString(params, 'cwd');
        if (sessionKey !== undefined) {
          createParams.sessionKey = sessionKey;
        }
        if (shell !== undefined) {
          createParams.shell = shell;
        }
        if (cwd !== undefined) {
          createParams.cwd = cwd;
        }
        const args = optionalStringArray(params, 'args');
        if (args !== undefined) {
          createParams.args = args;
        }
        const env = optionalStringRecord(params, 'env');
        if (env !== undefined) {
          createParams.env = env;
        }
        return this.manager.create(createParams);
      }
      case 'attach': {
        return this.manager.attach(requiredString(params, 'sessionKey'));
      }
      case 'write': {
        const writeParams: WriteParams = {
          sessionId: requiredString(params, 'sessionId'),
          data: requiredString(params, 'data'),
        };
        return this.manager.write(writeParams);
      }
      case 'resize': {
        return this.manager.resize({
          sessionId: requiredString(params, 'sessionId'),
          cols: requiredNumber(params, 'cols'),
          rows: requiredNumber(params, 'rows'),
        });
      }
      case 'ackOutput': {
        const ackParams: AckOutputParams = {
          sessionId: requiredString(params, 'sessionId'),
          streamEpoch: requiredNumber(params, 'streamEpoch'),
          seq: requiredNumber(params, 'seq'),
        };
        this.manager.ackOutput(ackParams);
        return {};
      }
      case 'snapshot': {
        const snapshotParams: SnapshotParams = {
          sessionId: requiredString(params, 'sessionId'),
          afterSeq: optionalNullableNumber(params, 'afterSeq'),
        };
        return this.manager.snapshot(snapshotParams);
      }
      case 'kill': {
        return this.manager.kill(requiredString(params, 'sessionId'));
      }
      case 'list': {
        return this.manager.list();
      }
      case 'shutdown': {
        await this.manager.shutdown();
        return {};
      }
      default:
        throw new HostError('UNKNOWN_METHOD', `unknown method: ${request.method}`);
    }
  }

  private async handleInit(rawParams: unknown): Promise<unknown> {
    const params = asRecord(rawParams, 'init params');
    const init = params as unknown as InitParams;
    if (init.protocolVersion !== PROTOCOL_VERSION) {
      throw new HostError('PROTOCOL_VERSION_MISMATCH', `expected protocolVersion ${PROTOCOL_VERSION}`, {
        details: { expected: PROTOCOL_VERSION, received: init.protocolVersion },
      });
    }
    if (typeof init.maxSessions !== 'number') {
      throw new HostError('INVALID_PARAMS', 'maxSessions must be a number');
    }
    this.manager.setMaxSessions(init.maxSessions);
    if (typeof init.logLevel === 'string') {
      this.logger.setLevel(parseLogLevel(init.logLevel));
    }
    this.initialized = true;
    const conptyVersion = await readConptyVersion();
    return {
      protocolVersion: PROTOCOL_VERSION,
      hostVersion: this.hostVersion,
      nodeVersion: process.version,
      nodePtyVersion: NODE_PTY_VERSION,
      conptyVersion,
      platform: process.platform,
      maxSessions: this.manager.capacity,
      pid: process.pid,
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new HostError('INVALID_PARAMS', `${label} must be an object`);
  }
  return value;
}

function requiredString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== 'string') {
    throw new HostError('INVALID_PARAMS', `${key} must be a string`);
  }
  return value;
}

function requiredNumber(obj: Record<string, unknown>, key: string): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HostError('INVALID_PARAMS', `${key} must be a number`);
  }
  return value;
}

function optionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new HostError('INVALID_PARAMS', `${key} must be a string`);
  }
  return value;
}

function optionalNullableNumber(obj: Record<string, unknown>, key: string): number | null {
  const value = obj[key];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new HostError('INVALID_PARAMS', `${key} must be a number or null`);
  }
  return value;
}

function optionalStringArray(obj: Record<string, unknown>, key: string): string[] | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new HostError('INVALID_PARAMS', `${key} must be an array of strings`);
  }
  return value as string[];
}

function optionalStringRecord(obj: Record<string, unknown>, key: string): Record<string, string> | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value) || Object.values(value).some((item) => typeof item !== 'string')) {
    throw new HostError('INVALID_PARAMS', `${key} must be an object with string values`);
  }
  return value as Record<string, string>;
}
