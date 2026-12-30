import { invoke } from '@tauri-apps/api/core';
import {
  isCliConversationProvider,
  isSafeCliConversationId,
  type CliConversationProvider,
} from '../cliTools';
import type { CliSessionSummary } from '../conversations';

export async function listCliSessions(
  workspaceDirectory: string,
  providers?: readonly CliConversationProvider[],
): Promise<CliSessionSummary[]> {
  const params: Record<string, unknown> = { workspaceDirectory };
  if (providers && providers.length > 0) {
    params.providers = providers;
  }
  const raw = await invoke<unknown[]>('list_cli_sessions', params);
  if (!Array.isArray(raw)) {
    return [];
  }
  const sessions: CliSessionSummary[] = [];
  for (const item of raw) {
    const session = parseCliSessionSummary(item);
    if (session) {
      sessions.push(session);
    }
  }
  return sessions;
}

export async function deleteCliSession(
  provider: CliConversationProvider,
  externalId: string,
): Promise<void> {
  if (!isCliConversationProvider(provider) || !isSafeCliConversationId(externalId)) {
    throw new Error('无效的 CLI 会话标识');
  }
  await invoke('delete_cli_session', {
    provider,
    externalId,
  });
}

function parseCliSessionSummary(value: unknown): CliSessionSummary | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (
    !isCliConversationProvider(candidate.provider)
    || !isSafeCliConversationId(candidate.externalId)
    || typeof candidate.cwd !== 'string'
    || candidate.cwd.length === 0
    || candidate.cwd.length > 4_096
  ) {
    return null;
  }
  const title = typeof candidate.title === 'string' && candidate.title.trim().length > 0
    ? candidate.title.trim().slice(0, 200)
    : `${candidate.provider} 会话`;
  const updatedAtMs = typeof candidate.updatedAtMs === 'number'
    && Number.isFinite(candidate.updatedAtMs)
    && candidate.updatedAtMs > 0
    ? Math.trunc(candidate.updatedAtMs)
    : 0;
  return {
    provider: candidate.provider,
    externalId: candidate.externalId,
    title,
    cwd: candidate.cwd,
    updatedAtMs,
  };
}
