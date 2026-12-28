export const PROTOCOL_VERSION = 1;
export const MAX_FRAME_BYTES = 2 * 1024 * 1024;
export const MAX_INPUT_BYTES = 1024 * 1024;
export const MAX_OUTPUT_EVENT_BYTES = 64 * 1024;
export const MAX_SESSIONS = 16;

export interface RpcRequest {
  id: number;
  method: string;
  params?: unknown;
}

export interface RpcSuccess {
  id: number;
  ok: true;
  result: unknown;
}

export interface RpcFailure {
  id: number;
  ok: false;
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    retryable: boolean;
  };
}

export type RpcResponse = RpcSuccess | RpcFailure;

export interface HostEvent {
  event: string;
  payload: unknown;
}

export type HostMessage = RpcResponse | HostEvent;

export interface InitParams {
  protocolVersion: number;
  maxSessions: number;
  logLevel?: string;
}

export interface ReadyResult {
  protocolVersion: number;
  hostVersion: string;
  nodeVersion: string;
  nodePtyVersion: string;
  conptyVersion: string | null;
  platform: NodeJS.Platform;
  maxSessions: number;
  pid: number;
}

export interface CreateParams {
  requestId: string;
  sessionKey?: string;
  shell?: string;
  args?: string[];
  cwd?: string;
  cols: number;
  rows: number;
  env?: Record<string, string>;
}

export interface CreateResult {
  sessionId: string;
  streamEpoch: number;
  cols: number;
  rows: number;
  shell: string;
  cwd: string;
  reused: boolean;
}

export interface AttachParams {
  sessionKey: string;
}

export interface WriteParams {
  sessionId: string;
  data: string;
}

export interface WriteResult {
  acceptedBytes: number;
}

export interface ResizeParams {
  sessionId: string;
  cols: number;
  rows: number;
}

export interface AckOutputParams {
  sessionId: string;
  streamEpoch: number;
  seq: number;
}

export interface SnapshotParams {
  sessionId: string;
  afterSeq: number | null;
}

export interface SnapshotResult {
  snapshotId: string;
  sessionId: string;
  streamEpoch: number;
  firstSeq: number;
  endSeq: number;
  totalBytes: number;
  chunkCount: number;
  chunks: string[];
  degraded: boolean;
}

export interface KillParams {
  sessionId: string;
}

export interface KillResult {
  state: 'killing' | 'alreadyExited';
}

export interface ListResult {
  sessions: Array<{
    sessionId: string;
    sessionKey: string | null;
    state: string;
    pid: number;
    cols: number;
    rows: number;
    createdAt: number;
    exitedAt: number | null;
  }>;
}

export interface OutputEventPayload {
  sessionId: string;
  streamEpoch: number;
  firstSeq: number;
  endSeq: number;
  data: string;
  bytes: number;
}

export interface ExitEventPayload {
  sessionId: string;
  streamEpoch: number;
  finalSeq: number;
  exitCode: number;
  signal: number | null;
  reason: 'exited' | 'killed' | 'failed';
  message: string | null;
}

export interface WriteReadyEventPayload {
  sessionId: string;
  streamEpoch: number;
  retryAfterMs: number;
}
