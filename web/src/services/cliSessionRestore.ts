import {
  isSafeCliConversationId,
  type CliConversationProvider,
} from '../cliTools';
import type { CliSessionSummary } from '../conversations';

export const SESSION_DISCOVERY_RETRY_DELAYS_MS = [
  1_500,
  2_500,
  4_000,
  6_000,
  10_000,
  15_000,
  20_000,
] as const;

export const SESSION_RESTORE_FRESH_TAB_MS = 10_000;
const CREATED_AT_TOLERANCE_MS = 2_000;

export type ConversationPickPreference = 'earliest' | 'latest';

export function supportsSessionAutoRestore(
  profile: string,
): profile is CliConversationProvider {
  return profile === 'qoder' || profile === 'opencode';
}

export function shouldAttemptRestoreDiscovery(
  createdAtMs: number | null,
  nowMs: number,
): boolean {
  if (createdAtMs === null) {
    return true;
  }
  return nowMs - createdAtMs > SESSION_RESTORE_FRESH_TAB_MS;
}

export function pickRestorableConversation(
  sessions: readonly CliSessionSummary[],
  provider: CliConversationProvider,
  notBeforeMs: number | null,
  isExcluded: (externalId: string) => boolean,
  prefer: ConversationPickPreference = 'latest',
): string | null {
  let selected: CliSessionSummary | null = null;
  for (const session of sessions) {
    if (session.provider !== provider) {
      continue;
    }
    if (!isSafeCliConversationId(session.externalId)) {
      continue;
    }
    if (isExcluded(session.externalId)) {
      continue;
    }
    if (
      notBeforeMs !== null
      && session.updatedAtMs < notBeforeMs - CREATED_AT_TOLERANCE_MS
    ) {
      continue;
    }
    if (
      !selected
      || (prefer === 'latest'
        ? session.updatedAtMs > selected.updatedAtMs
        : session.updatedAtMs < selected.updatedAtMs)
    ) {
      selected = session;
    }
  }
  return selected?.externalId ?? null;
}
