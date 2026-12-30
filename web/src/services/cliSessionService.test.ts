import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteCliSession,
  listCliSessions,
} from './cliSessionService';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

describe('CLI session service', () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it('lists sessions for a workspace and filters malformed rows', async () => {
    invokeMock.mockResolvedValue([
      {
        provider: 'codex',
        externalId: 'codex-session-2',
        title: '修复拖拽',
        cwd: 'C:\\repo',
        updatedAtMs: 1_000,
      },
      {
        provider: 'qoder',
        externalId: '177823e3-be5e-4a4e-b0ad-ceef6f3dabc2',
        title: '读取 opencode 历史会话',
        cwd: 'C:\\repo',
        updatedAtMs: 1_500,
      },
      {
        provider: 'codebuddy',
        externalId: '01a2c176-ef15-794c-8352-fc8667c9d725',
        title: 'Greeting in Chinese',
        cwd: 'C:\\repo',
        updatedAtMs: 2_000,
      },
      {
        provider: 'gemini',
        externalId: 'unsupported',
        title: '不应显示',
        cwd: 'C:\\repo',
        updatedAtMs: 2_000,
      },
      {
        provider: 'claude',
        externalId: '../unsafe',
        title: '不应显示',
        cwd: 'C:\\repo',
        updatedAtMs: 2_000,
      },
    ]);

    const sessions = await listCliSessions('C:\\repo');

    expect(invokeMock).toHaveBeenCalledWith('list_cli_sessions', {
      workspaceDirectory: 'C:\\repo',
    });
    expect(sessions).toEqual([
      {
        provider: 'codex',
        externalId: 'codex-session-2',
        title: '修复拖拽',
        cwd: 'C:\\repo',
        updatedAtMs: 1_000,
      },
      {
        provider: 'qoder',
        externalId: '177823e3-be5e-4a4e-b0ad-ceef6f3dabc2',
        title: '读取 opencode 历史会话',
        cwd: 'C:\\repo',
        updatedAtMs: 1_500,
      },
      {
        provider: 'codebuddy',
        externalId: '01a2c176-ef15-794c-8352-fc8667c9d725',
        title: 'Greeting in Chinese',
        cwd: 'C:\\repo',
        updatedAtMs: 2_000,
      },
    ]);
  });

  it('passes an optional provider filter for targeted restore discovery', async () => {
    invokeMock.mockResolvedValue([]);

    await listCliSessions('C:\\repo', ['qoder']);

    expect(invokeMock).toHaveBeenCalledWith('list_cli_sessions', {
      workspaceDirectory: 'C:\\repo',
      providers: ['qoder'],
    });
  });

  it('deletes only validated provider and session ids', async () => {
    invokeMock.mockResolvedValue(undefined);

    await deleteCliSession('opencode', 'ses_abc123');
    expect(invokeMock).toHaveBeenCalledWith('delete_cli_session', {
      provider: 'opencode',
      externalId: 'ses_abc123',
    });

    await expect(deleteCliSession('claude', 'session-1')).resolves.toBeUndefined();
    await expect(deleteCliSession('codex', '../escape')).rejects.toThrow('无效的 CLI 会话标识');
  });
});
