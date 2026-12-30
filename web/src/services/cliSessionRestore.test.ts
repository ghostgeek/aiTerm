import { describe, expect, it } from 'vitest';
import type { CliSessionSummary } from '../conversations';
import {
  pickRestorableConversation,
  shouldAttemptRestoreDiscovery,
  SESSION_RESTORE_FRESH_TAB_MS,
  supportsSessionAutoRestore,
} from './cliSessionRestore';

function session(
  provider: CliSessionSummary['provider'],
  externalId: string,
  updatedAtMs: number,
): CliSessionSummary {
  return {
    provider,
    externalId,
    title: externalId,
    cwd: 'C:\\repo',
    updatedAtMs,
  };
}

describe('CLI session auto restore', () => {
  it('limits automatic session restore to Qoder and OpenCode', () => {
    expect(supportsSessionAutoRestore('qoder')).toBe(true);
    expect(supportsSessionAutoRestore('opencode')).toBe(true);
    expect(supportsSessionAutoRestore('claude')).toBe(false);
    expect(supportsSessionAutoRestore('codex')).toBe(false);
    expect(supportsSessionAutoRestore('codebuddy')).toBe(false);
    expect(supportsSessionAutoRestore('shell')).toBe(false);
  });

  it('treats new tabs as fresh launches and old or legacy tabs as restorable', () => {
    const now = 1_000_000;
    expect(shouldAttemptRestoreDiscovery(now - 1_000, now)).toBe(false);
    expect(shouldAttemptRestoreDiscovery(now - SESSION_RESTORE_FRESH_TAB_MS, now)).toBe(false);
    expect(shouldAttemptRestoreDiscovery(now - SESSION_RESTORE_FRESH_TAB_MS - 1, now)).toBe(true);
    expect(shouldAttemptRestoreDiscovery(null, now)).toBe(true);
  });

  it('picks the newest matching provider session and skips bound or stale ones', () => {
    const sessions = [
      session('qoder', 'qoder-old', 900_000),
      session('qoder', 'qoder-bound', 1_100_000),
      session('qoder', 'qoder-newest', 1_050_000),
      session('opencode', 'ses_other', 1_200_000),
      session('qoder', '../unsafe', 1_300_000),
    ];

    expect(pickRestorableConversation(
      sessions,
      'qoder',
      1_000_000,
      (id) => id === 'qoder-bound',
    )).toBe('qoder-newest');

    expect(pickRestorableConversation(
      sessions,
      'qoder',
      null,
      (id) => id === 'qoder-bound',
    )).toBe('qoder-newest');
  });

  it('prefers the earliest session after a fresh launch to avoid stealing newer tabs', () => {
    const sessions = [
      session('opencode', 'ses_later', 1_020_000),
      session('opencode', 'ses_first', 1_005_000),
    ];

    expect(pickRestorableConversation(
      sessions,
      'opencode',
      1_000_000,
      () => false,
      'earliest',
    )).toBe('ses_first');
  });

  it('tolerates small clock skew and returns null when nothing matches', () => {
    const sessions = [session('qoder', 'qoder-near', 998_000)];

    expect(pickRestorableConversation(
      sessions,
      'qoder',
      1_000_000,
      () => false,
    )).toBe('qoder-near');
    expect(pickRestorableConversation(
      sessions,
      'qoder',
      1_000_000,
      () => true,
    )).toBeNull();
    expect(pickRestorableConversation(
      [session('codex', 'codex-1', 1_500_000)],
      'qoder',
      1_000_000,
      () => false,
    )).toBeNull();
  });
});
