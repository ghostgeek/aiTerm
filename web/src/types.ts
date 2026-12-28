export interface CreateResult {
  sessionId: string;
  streamEpoch: number;
  cols: number;
  rows: number;
  shell: string;
  cwd: string;
  reused: boolean;
}

export interface OutputPayload {
  sessionId: string;
  streamEpoch: number;
  firstSeq: number;
  endSeq: number;
  data: string;
  bytes: number;
}

export interface ExitPayload {
  sessionId: string;
  streamEpoch: number;
  finalSeq: number;
  exitCode: number;
  signal: number | null;
  reason: 'exited' | 'killed' | 'failed';
  message: string | null;
}

export interface WriteReadyPayload {
  sessionId: string;
  streamEpoch: number;
  retryAfterMs: number;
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

export type HostState = 'stopped' | 'starting' | 'ready' | 'restarting' | 'unavailable';

export interface HostStatus {
  running: boolean;
  state: HostState;
  pid: number | null;
  restartCount: number;
  consecutiveFailures: number;
  manualRetryRequired: boolean;
  protocolVersion: number | null;
  hostVersion: string | null;
  nodeVersion: string | null;
  nodePtyVersion: string | null;
  conptyVersion: string | null;
  platform: string | null;
  maxSessions: number | null;
  lastError: string | null;
}

export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  retryable: boolean;
}
