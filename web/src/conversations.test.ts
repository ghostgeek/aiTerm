import { describe, expect, it } from 'vitest';
import {
  applyConversationPreferences,
  conversationKey,
  createEmptyConversationsDocument,
  parseConversationsDocument,
  removeConversationPreference,
  serializeConversationsDocument,
  updateConversationPreference,
  type CliSessionSummary,
} from './conversations';

const sessions: CliSessionSummary[] = [
  {
    provider: 'claude',
    externalId: 'claude-session-1',
    title: 'Claude 原题',
    cwd: 'C:\\repo',
    updatedAtMs: 100,
  },
  {
    provider: 'codex',
    externalId: 'codex-session-2',
    title: 'Codex 原题',
    cwd: 'C:\\repo',
    updatedAtMs: 300,
  },
  {
    provider: 'opencode',
    externalId: 'ses_abc123',
    title: 'OpenCode 原题',
    cwd: 'C:\\repo',
    updatedAtMs: 200,
  },
];

describe('conversation preferences', () => {
  it('parses valid preferences and drops malformed entries', () => {
    const parsed = parseConversationsDocument({
      version: 1,
      conversations: [
        {
          provider: 'codex',
          externalId: 'codex-session-2',
          alias: '  发布排查  ',
          pinned: true,
          hidden: false,
          lastOpenedAt: '2026-12-25T08:00:00Z',
        },
        {
          provider: 'gemini',
          externalId: 'bad-provider',
        },
        {
          provider: 'claude',
          externalId: '../unsafe',
        },
      ],
    });

    expect(parsed?.conversations).toEqual([
      {
        provider: 'codex',
        externalId: 'codex-session-2',
        alias: '发布排查',
        pinned: true,
        hidden: false,
        lastOpenedAt: '2026-12-25T08:00:00.000Z',
      },
    ]);
    expect(parseConversationsDocument({ version: 2, conversations: [] })).toBeNull();
  });

  it('updates, serializes, and removes preferences without storing message content', () => {
    let document = createEmptyConversationsDocument();
    document = updateConversationPreference(
      document,
      'claude',
      'claude-session-1',
      {
        alias: '  窗口关闭修复  ',
        pinned: true,
        lastOpenedAt: '2026-12-25T09:00:00Z',
      },
    );
    document = updateConversationPreference(
      document,
      'claude',
      'claude-session-1',
      { hidden: true },
    );

    expect(serializeConversationsDocument(document)).toEqual({
      version: 1,
      conversations: [{
        provider: 'claude',
        externalId: 'claude-session-1',
        alias: '窗口关闭修复',
        pinned: true,
        hidden: true,
        lastOpenedAt: '2026-12-25T09:00:00.000Z',
      }],
    });
    expect(removeConversationPreference(
      document,
      'claude',
      'claude-session-1',
    ).conversations).toEqual([]);
  });

  it('merges preferences and sorts pinned sessions before recent sessions', () => {
    const document = updateConversationPreference(
      createEmptyConversationsDocument(),
      'claude',
      'claude-session-1',
      { alias: '置顶会话', pinned: true },
    );
    const managed = applyConversationPreferences(sessions, document);

    expect(managed.map((session) => session.key)).toEqual([
      conversationKey('claude', 'claude-session-1'),
      conversationKey('codex', 'codex-session-2'),
      conversationKey('opencode', 'ses_abc123'),
    ]);
    expect(managed[0]?.displayTitle).toBe('置顶会话');
    expect(managed[1]?.displayTitle).toBe('Codex 原题');
  });
});
