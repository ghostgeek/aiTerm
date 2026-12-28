import { describe, expect, it } from 'vitest';
import type { CliAttentionEvent } from './cliAttention';
import {
  formatCliNotification,
  shouldSendCliNotification,
  type CliNotificationContext,
} from './cliNotificationService';

function context(overrides: Partial<CliNotificationContext> = {}): CliNotificationContext {
  return {
    sessionId: 'session-1',
    tabId: 'tab-1',
    tabTitle: 'Claude',
    profileName: 'Claude',
    tabForeground: true,
    enabled: true,
    ...overrides,
  };
}

function format(event: CliAttentionEvent, overrides: Partial<CliNotificationContext> = {}) {
  return formatCliNotification(event, context(overrides));
}

describe('formatCliNotification', () => {
  it('formats blocked CLI requests by kind', () => {
    expect(format({
      type: 'status',
      state: 'blocked',
      recordId: '',
      kind: 'permission',
      app: 'codex',
      message: 'Allow command execution?',
    })).toMatchObject({
      title: 'codex · 需要授权',
      body: 'Allow command execution?',
      priority: 'attention',
    });

    expect(format({
      type: 'status',
      state: 'blocked',
      recordId: '',
      kind: 'question',
    })).toMatchObject({
      title: 'Claude · 需要回答',
      body: '请返回 aiTerm 处理 CLI 请求',
    });
    expect(format({
      type: 'status',
      state: 'blocked',
      recordId: '',
      kind: 'custom',
    })).toMatchObject({ title: 'Claude · 需要处理' });
  });

  it('formats completion and error states', () => {
    expect(format({
      type: 'status',
      state: 'done',
      recordId: '',
      message: 'All tests passed',
    })).toMatchObject({
      title: 'Claude · 任务完成',
      body: 'All tests passed',
      priority: 'completion',
    });
    expect(format({
      type: 'status',
      state: 'error',
      recordId: '',
      message: 'Build failed',
    })).toMatchObject({
      title: 'Claude · 执行出错',
      body: 'Build failed',
      priority: 'attention',
    });
  });

  it('formats explicit notifications and bells', () => {
    expect(format({
      type: 'notification',
      title: 'Build',
      message: 'Finished',
    })).toMatchObject({ title: 'Build', body: 'Finished' });
    expect(format({
      type: 'notification',
      message: 'Finished',
    })).toMatchObject({ title: 'Claude', body: 'Finished' });
    expect(format({ type: 'bell' })).toMatchObject({
      title: 'Claude · 需要关注',
      body: '终端发出响铃提醒，请检查是否需要操作',
    });
  });

  it('sanitizes control characters and truncates long text', () => {
    const formatted = format({
      type: 'notification',
      title: 'Title\u0000',
      message: `line1\nline2 ${'x'.repeat(600)}`,
    });
    expect(formatted?.title).toBe('Title');
    expect(formatted?.body.startsWith('line1 line2 ')).toBe(true);
    expect(formatted?.body.endsWith('…')).toBe(true);
    expect(Array.from(formatted?.body ?? '')).toHaveLength(400);
  });
});

describe('shouldSendCliNotification', () => {
  it('respects the setting and foreground state', () => {
    expect(shouldSendCliNotification({
      enabled: false,
      priority: 'attention',
      tabForeground: false,
      windowForeground: false,
    })).toBe(false);

    expect(shouldSendCliNotification({
      enabled: true,
      priority: 'attention',
      tabForeground: true,
      windowForeground: true,
    })).toBe(false);

    expect(shouldSendCliNotification({
      enabled: true,
      priority: 'attention',
      tabForeground: false,
      windowForeground: true,
    })).toBe(true);

    expect(shouldSendCliNotification({
      enabled: true,
      priority: 'attention',
      tabForeground: true,
      windowForeground: false,
    })).toBe(true);

    expect(shouldSendCliNotification({
      enabled: true,
      priority: 'completion',
      tabForeground: false,
      windowForeground: true,
    })).toBe(false);

    expect(shouldSendCliNotification({
      enabled: true,
      priority: 'completion',
      tabForeground: true,
      windowForeground: false,
    })).toBe(true);
  });
});
