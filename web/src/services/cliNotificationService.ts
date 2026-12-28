import type { CliAttentionEvent } from './cliAttention';
import { diagnosticsService } from './diagnostics';
import { sanitizeNotificationText, truncateText } from './notificationText';

const DEDUPE_WINDOW_MS = 5_000;
const SESSION_BURST_WINDOW_MS = 1_500;
const MAX_DEDUPE_ENTRIES = 128;
const MAX_TITLE_CHARACTERS = 120;
const MAX_BODY_CHARACTERS = 400;

const BLOCKED_LABELS: Record<string, string> = {
  permission: '需要授权',
  question: '需要回答',
  auth: '需要登录',
};

export type CliNotificationPriority = 'attention' | 'completion';

export interface CliNotificationContext {
  sessionId: string;
  tabId: string;
  tabTitle: string;
  profileName: string;
  tabForeground: boolean;
  enabled: boolean;
}

export interface FormattedCliNotification {
  title: string;
  body: string;
  priority: CliNotificationPriority;
  dedupeKey: string;
}

export function isWindowForeground(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  return document.visibilityState === 'visible' && document.hasFocus();
}

export function shouldSendCliNotification(params: {
  enabled: boolean;
  priority: CliNotificationPriority;
  tabForeground: boolean;
  windowForeground: boolean;
}): boolean {
  if (!params.enabled) {
    return false;
  }
  if (params.priority === 'completion') {
    return !params.windowForeground;
  }
  return !params.windowForeground || !params.tabForeground;
}

export function formatCliNotification(
  event: CliAttentionEvent,
  context: CliNotificationContext,
): FormattedCliNotification | null {
  const tabTitle = sanitizeNotificationText(context.tabTitle);
  const profileName = sanitizeNotificationText(context.profileName);
  const defaultSubject = tabTitle || profileName || 'CLI';
  let priority: CliNotificationPriority = 'attention';
  let title: string;
  let body: string;

  switch (event.type) {
    case 'status': {
      const app = sanitizeNotificationText(event.app ?? '');
      const subject = truncateText(app || defaultSubject, 80);
      if (event.state === 'blocked') {
        const label = BLOCKED_LABELS[event.kind ?? ''] ?? '需要处理';
        title = `${subject} · ${label}`;
        body = event.message || event.title || '请返回 aiTerm 处理 CLI 请求';
      } else if (event.state === 'done') {
        priority = 'completion';
        title = `${subject} · 任务完成`;
        body = event.message || event.title || 'CLI 已完成当前任务';
      } else {
        title = `${subject} · 执行出错`;
        body = event.message || event.title || 'CLI 执行过程中发生错误';
      }
      break;
    }
    case 'notification':
      title = event.title || defaultSubject;
      body = event.message || 'CLI 发来提醒';
      break;
    case 'bell':
      title = `${defaultSubject} · 需要关注`;
      body = '终端发出响铃提醒，请检查是否需要操作';
      break;
  }

  const normalizedTitle = truncateText(
    sanitizeNotificationText(title),
    MAX_TITLE_CHARACTERS,
  );
  const normalizedBody = truncateText(
    sanitizeNotificationText(body),
    MAX_BODY_CHARACTERS,
  );
  if (!normalizedTitle || !normalizedBody) {
    return null;
  }
  return {
    title: normalizedTitle,
    body: normalizedBody,
    priority,
    dedupeKey: [
      context.sessionId,
      context.tabId,
      priority,
      normalizedTitle,
      normalizedBody,
    ].join('\u0000'),
  };
}

class CliNotificationService {
  private readonly recent = new Map<string, number>();
  private readonly recentBySession = new Map<string, number>();
  private permissionRequested = false;
  private permissionPromise: Promise<boolean> | null = null;

  async notify(
    event: CliAttentionEvent,
    context: CliNotificationContext,
  ): Promise<boolean> {
    const formatted = formatCliNotification(event, context);
    if (!formatted) {
      return false;
    }
    if (!shouldSendCliNotification({
      enabled: context.enabled,
      priority: formatted.priority,
      tabForeground: context.tabForeground,
      windowForeground: isWindowForeground(),
    })) {
      return false;
    }

    const now = Date.now();
    this.prune(now);
    const lastSame = this.recent.get(formatted.dedupeKey);
    if (lastSame !== undefined && now - lastSame < DEDUPE_WINDOW_MS) {
      return false;
    }
    const lastSession = this.recentBySession.get(context.sessionId);
    if (
      lastSession !== undefined
      && now - lastSession < SESSION_BURST_WINDOW_MS
    ) {
      return false;
    }
    this.recent.set(formatted.dedupeKey, now);
    this.recentBySession.set(context.sessionId, now);

    if (!await this.ensurePermission()) {
      return false;
    }
    try {
      const plugin = await import('@tauri-apps/plugin-notification');
      plugin.sendNotification({
        title: formatted.title,
        body: formatted.body,
      });
      return true;
    } catch (error) {
      diagnosticsService.record(
        'warn',
        'NOTIFICATION_FAILED',
        `failed to send system notification: ${errorMessage(error)}`,
      );
      return false;
    }
  }

  private async ensurePermission(): Promise<boolean> {
    if (this.permissionPromise) {
      return this.permissionPromise;
    }
    this.permissionPromise = (async () => {
      try {
        const plugin = await import('@tauri-apps/plugin-notification');
        if (await plugin.isPermissionGranted()) {
          return true;
        }
        if (this.permissionRequested) {
          return false;
        }
        this.permissionRequested = true;
        return (await plugin.requestPermission()) === 'granted';
      } catch (error) {
        diagnosticsService.record(
          'warn',
          'NOTIFICATION_PERMISSION_FAILED',
          `notification permission check failed: ${errorMessage(error)}`,
        );
        return false;
      } finally {
        this.permissionPromise = null;
      }
    })();
    return this.permissionPromise;
  }

  private prune(now: number): void {
    for (const [key, timestamp] of this.recent) {
      if (now - timestamp > DEDUPE_WINDOW_MS * 2) {
        this.recent.delete(key);
      }
    }
    for (const [sessionId, timestamp] of this.recentBySession) {
      if (now - timestamp > SESSION_BURST_WINDOW_MS * 2) {
        this.recentBySession.delete(sessionId);
      }
    }
    while (this.recent.size > MAX_DEDUPE_ENTRIES) {
      const oldest = this.recent.keys().next().value as string | undefined;
      if (oldest === undefined) {
        break;
      }
      this.recent.delete(oldest);
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const cliNotificationService = new CliNotificationService();
