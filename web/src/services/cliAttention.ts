import {
  decodeBase64Utf8,
  sanitizeNotificationText,
  truncateText,
} from './notificationText';
import {
  TerminalSignalParser,
  type OscSignal,
} from './terminalSignals';

const MAX_RECORDS = 64;
const MAX_ID_LENGTH = 128;
const MAX_ID_SEGMENTS = 8;
const MAX_TITLE_BYTES = 192;
const MAX_MESSAGE_BYTES = 2_048;
const MAX_APP_CHARACTERS = 64;

export type CliAttentionState = 'idle' | 'working' | 'done' | 'blocked' | 'error';
export type CliReportState = CliAttentionState | 'clear';

export interface CliStatusRecord {
  id: string;
  state: CliAttentionState;
  kind?: string;
  progress?: number;
  app?: string;
  title?: string;
  msg?: string;
}

export type CliStatusEvent =
  | { type: 'probe' }
  | {
      type: 'report';
      id: string;
      state: CliReportState;
      kind?: string;
      progress?: number;
      app?: string;
      title?: string;
      msg?: string;
    };

export interface CliAttentionNotice {
  state: 'blocked' | 'done' | 'error';
  recordId: string;
  kind?: string;
  app?: string;
  title?: string;
  msg?: string;
}

export type CliAttentionEvent =
  | {
      type: 'status';
      state: 'blocked' | 'done' | 'error';
      recordId: string;
      kind?: string;
      app?: string;
      title?: string;
      message?: string;
    }
  | {
      type: 'notification';
      title?: string;
      message: string;
    }
  | { type: 'bell' };

export interface CliAttentionMonitorOptions {
  sessionId: () => string | null;
  isRunning: () => boolean;
  write: (sessionId: string, data: string) => void;
  onAttention: (event: CliAttentionEvent) => void;
}

const REPORT_STATES = new Set<string>(['idle', 'working', 'done', 'blocked', 'error', 'clear']);

export function parseOsc7501(payload: string): CliStatusEvent | null {
  if (payload === '?') {
    return { type: 'probe' };
  }
  if (payload.length === 0) {
    return null;
  }

  let state: CliReportState | null = null;
  let id = '';
  let kind: string | undefined;
  let progress: number | undefined;
  let app: string | undefined;
  let title: string | undefined;
  let msg: string | undefined;

  for (const pair of payload.split(':')) {
    if (pair.length === 0) {
      continue;
    }
    const separator = pair.indexOf('=');
    if (separator <= 0) {
      return null;
    }
    const key = pair.slice(0, separator).toLowerCase();
    const rawValue = pair.slice(separator + 1);
    switch (key) {
      case 'state':
        if (!REPORT_STATES.has(rawValue)) {
          return null;
        }
        state = rawValue as CliReportState;
        break;
      case 'id':
        if (!isValidRecordId(rawValue)) {
          return null;
        }
        id = rawValue;
        break;
      case 'kind':
        if (rawValue.length === 0) {
          break;
        }
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(rawValue)) {
          return null;
        }
        kind = rawValue;
        break;
      case 'progress': {
        if (!/^\d{1,3}$/.test(rawValue)) {
          return null;
        }
        const parsed = Number(rawValue);
        if (parsed > 100) {
          return null;
        }
        progress = parsed;
        break;
      }
      case 'app': {
        const cleaned = truncateText(
          sanitizeNotificationText(rawValue),
          MAX_APP_CHARACTERS,
        );
        if (cleaned) {
          app = cleaned;
        }
        break;
      }
      case 'title': {
        const decoded = decodeBase64Utf8(rawValue);
        if (!decoded || decoded.bytes > MAX_TITLE_BYTES) {
          return null;
        }
        title = sanitizeNotificationText(decoded.text);
        break;
      }
      case 'msg': {
        const decoded = decodeBase64Utf8(rawValue);
        if (!decoded || decoded.bytes > MAX_MESSAGE_BYTES) {
          return null;
        }
        msg = sanitizeNotificationText(decoded.text);
        break;
      }
      default:
        break;
    }
  }

  if (!state) {
    return null;
  }
  return {
    type: 'report',
    id,
    state,
    ...(state === 'blocked' && kind ? { kind } : {}),
    ...(progress !== undefined ? { progress } : {}),
    ...(app ? { app } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(msg !== undefined ? { msg } : {}),
  };
}

export function parseOsc777(payload: string): { title?: string; message: string } | null {
  const parts = payload.split(';');
  if ((parts[0] ?? '').toLowerCase() === 'notify') {
    parts.shift();
  }
  const first = sanitizeNotificationText(parts.shift() ?? '');
  const rest = sanitizeNotificationText(parts.join(';'));
  if (rest) {
    return {
      ...(first ? { title: first } : {}),
      message: rest,
    };
  }
  return first ? { message: first } : null;
}

export class CliAttentionTracker {
  private readonly records = new Map<string, CliStatusRecord>();

  apply(event: CliStatusEvent): CliAttentionNotice | null {
    if (event.type === 'probe') {
      return null;
    }
    if (event.state === 'clear') {
      this.removeSubtree(event.id);
      return null;
    }

    const previous = this.records.get(event.id);
    const record: CliStatusRecord = {
      id: event.id,
      state: event.state,
      ...(event.state === 'blocked' && event.kind ? { kind: event.kind } : {}),
      ...(event.progress !== undefined ? { progress: event.progress } : {}),
      ...(event.app ? { app: event.app } : {}),
      ...(event.title !== undefined ? { title: event.title } : {}),
      ...(event.msg !== undefined ? { msg: event.msg } : {}),
    };
    this.records.delete(event.id);
    this.records.set(event.id, record);
    while (this.records.size > MAX_RECORDS) {
      const oldest = this.records.keys().next().value as string | undefined;
      if (oldest === undefined) {
        break;
      }
      this.records.delete(oldest);
    }

    if (record.state === 'blocked') {
      const changed = !previous
        || previous.state !== 'blocked'
        || previous.kind !== record.kind
        || previous.title !== record.title
        || previous.msg !== record.msg;
      if (!changed) {
        return null;
      }
      return {
        state: 'blocked',
        recordId: record.id,
        ...(record.kind ? { kind: record.kind } : {}),
        ...(this.resolveApp(record) ? { app: this.resolveApp(record) } : {}),
        ...(record.title !== undefined ? { title: record.title } : {}),
        ...(record.msg !== undefined ? { msg: record.msg } : {}),
      };
    }
    if (record.state === 'done') {
      if (previous?.state === 'done') {
        return null;
      }
      return {
        state: 'done',
        recordId: record.id,
        ...(this.resolveApp(record) ? { app: this.resolveApp(record) } : {}),
        ...(record.title !== undefined ? { title: record.title } : {}),
        ...(record.msg !== undefined ? { msg: record.msg } : {}),
      };
    }
    if (record.state === 'error') {
      if (previous?.state === 'error' && previous.msg === record.msg) {
        return null;
      }
      return {
        state: 'error',
        recordId: record.id,
        ...(this.resolveApp(record) ? { app: this.resolveApp(record) } : {}),
        ...(record.title !== undefined ? { title: record.title } : {}),
        ...(record.msg !== undefined ? { msg: record.msg } : {}),
      };
    }
    return null;
  }

  clearAttention(): void {
    for (const [id, record] of this.records) {
      if (
        record.state === 'blocked'
        || record.state === 'done'
        || record.state === 'error'
      ) {
        this.records.delete(id);
      }
    }
  }

  reset(): void {
    this.records.clear();
  }

  snapshot(): CliStatusRecord[] {
    return [...this.records.values()];
  }

  private removeSubtree(id: string): void {
    if (id === '') {
      this.records.clear();
      return;
    }
    this.records.delete(id);
    const prefix = `${id}.`;
    for (const recordId of this.records.keys()) {
      if (recordId.startsWith(prefix)) {
        this.records.delete(recordId);
      }
    }
  }

  private resolveApp(record: CliStatusRecord): string | undefined {
    if (record.app) {
      return record.app;
    }
    let id = record.id;
    while (id.includes('.')) {
      id = id.slice(0, id.lastIndexOf('.'));
      const parent = this.records.get(id);
      if (parent?.app) {
        return parent.app;
      }
    }
    return this.records.get('')?.app;
  }
}

export class CliAttentionMonitor {
  private readonly parser = new TerminalSignalParser();
  private readonly tracker = new CliAttentionTracker();

  constructor(private readonly options: CliAttentionMonitorOptions) {}

  feed(data: string): void {
    if (!data) {
      return;
    }
    for (const signal of this.parser.feed(data)) {
      if (signal.kind === 'bell') {
        this.options.onAttention({ type: 'bell' });
        continue;
      }
      this.handleOsc(signal);
    }
  }

  resetParser(): void {
    this.parser.reset();
  }

  noteUserInput(): void {
    this.tracker.clearAttention();
  }

  reset(): void {
    this.parser.reset();
    this.tracker.reset();
  }

  private handleOsc(signal: OscSignal): void {
    switch (signal.code) {
      case 7501: {
        const event = parseOsc7501(signal.payload);
        if (!event) {
          return;
        }
        if (event.type === 'probe') {
          const sessionId = this.options.sessionId();
          if (sessionId && this.options.isRunning()) {
            this.options.write(
              sessionId,
              `\u001b]7501;?${signal.terminator}`,
            );
          }
          return;
        }
        const notice = this.tracker.apply(event);
        if (notice) {
          this.options.onAttention({
            type: 'status',
            state: notice.state,
            recordId: notice.recordId,
            ...(notice.kind ? { kind: notice.kind } : {}),
            ...(notice.app ? { app: notice.app } : {}),
            ...(notice.title !== undefined ? { title: notice.title } : {}),
            ...(notice.msg !== undefined ? { message: notice.msg } : {}),
          });
        }
        return;
      }
      case 9: {
        if (signal.payload.startsWith('4;')) {
          return;
        }
        const message = sanitizeNotificationText(signal.payload);
        if (message) {
          this.options.onAttention({ type: 'notification', message });
        }
        return;
      }
      case 777: {
        const notification = parseOsc777(signal.payload);
        if (notification) {
          this.options.onAttention({
            type: 'notification',
            ...(notification.title ? { title: notification.title } : {}),
            message: notification.message,
          });
        }
        return;
      }
      default:
        return;
    }
  }
}

function isValidRecordId(value: string): boolean {
  if (value.length === 0 || value.length > MAX_ID_LENGTH) {
    return false;
  }
  const segments = value.split('.');
  return segments.length <= MAX_ID_SEGMENTS
    && segments.every((segment) => /^[A-Za-z0-9_-]+$/.test(segment));
}
