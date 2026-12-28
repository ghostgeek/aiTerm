import type { ExitPayload, HostStatus } from '../types';
import { terminalService, toApiError } from './terminalService';
import {
  terminalRegistry,
  type SessionRuntimeSnapshot,
} from './terminalRegistry';

export type DiagnosticLevel = 'info' | 'warn' | 'error';

export interface DiagnosticEvent {
  timestamp: string;
  level: DiagnosticLevel;
  code: string;
  message: string;
  sessionId: string | null;
}

export interface HostSessionList {
  sessions: Array<{
    sessionId: string;
    state: string;
    pid: number;
    cols: number;
    rows: number;
    createdAt: number;
    exitedAt: number | null;
  }>;
}

export interface DiagnosticsReport {
  generatedAt: string;
  appVersion: string;
  host: HostStatus | null;
  hostSessions: HostSessionList | null;
  hostError: string | null;
  registry: SessionRuntimeSnapshot[];
  tombstones: ExitPayload[];
  events: DiagnosticEvent[];
}

const MAX_EVENTS = 100;

class DiagnosticsService {
  private readonly events: DiagnosticEvent[] = [];

  record(
    level: DiagnosticLevel,
    code: string,
    message: string,
    sessionId: string | null = null,
  ): void {
    this.events.push({
      timestamp: new Date().toISOString(),
      level,
      code,
      message,
      sessionId,
    });
    if (this.events.length > MAX_EVENTS) {
      this.events.splice(0, this.events.length - MAX_EVENTS);
    }
  }

  snapshot(): DiagnosticEvent[] {
    return [...this.events];
  }

  clear(): void {
    this.events.length = 0;
  }
}

export const diagnosticsService = new DiagnosticsService();

export async function collectDiagnostics(host: HostStatus | null): Promise<DiagnosticsReport> {
  let appVersion = 'unknown';
  try {
    const { getVersion } = await import('@tauri-apps/api/app');
    appVersion = await getVersion();
  } catch {
    // Browser-only development does not have the Tauri app API.
  }

  let hostSessions: HostSessionList | null = null;
  let hostError: string | null = null;
  try {
    const response = await terminalService.list();
    if (isHostSessionList(response)) {
      hostSessions = response;
    }
  } catch (error) {
    const apiError = toApiError(error);
    hostError = `${apiError.code}: ${apiError.message}`;
  }

  return {
    generatedAt: new Date().toISOString(),
    appVersion,
    host,
    hostSessions,
    hostError,
    registry: terminalRegistry.runtimeSnapshot(),
    tombstones: terminalRegistry.tombstoneSnapshot(),
    events: diagnosticsService.snapshot(),
  };
}

function isHostSessionList(value: unknown): value is HostSessionList {
  return (
    typeof value === 'object' &&
    value !== null &&
    'sessions' in value &&
    Array.isArray((value as { sessions?: unknown }).sessions)
  );
}
