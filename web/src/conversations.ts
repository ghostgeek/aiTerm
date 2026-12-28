import {
  isCliConversationProvider,
  isSafeCliConversationId,
  profileDisplayName,
  type CliConversationProvider,
} from './cliTools';

export interface CliSessionSummary {
  provider: CliConversationProvider;
  externalId: string;
  title: string;
  cwd: string;
  updatedAtMs: number;
}

export interface ConversationPreference {
  provider: CliConversationProvider;
  externalId: string;
  alias: string;
  pinned: boolean;
  hidden: boolean;
  lastOpenedAt: string | null;
}

export interface ConversationsDocument {
  version: 1;
  conversations: ConversationPreference[];
}

export interface ManagedCliSession extends CliSessionSummary {
  key: string;
  displayTitle: string;
  alias: string;
  pinned: boolean;
  hidden: boolean;
  lastOpenedAt: string | null;
}

export type ConversationPreferencePatch = Partial<Pick<
  ConversationPreference,
  'alias' | 'pinned' | 'hidden' | 'lastOpenedAt'
>>;

export const MAX_CONVERSATION_PREFERENCES = 2_000;
export const MAX_CONVERSATION_ALIAS_LENGTH = 100;
export const CLI_CONVERSATION_DRAG_TYPE = 'application/x-aiterm-cli-conversation';

export interface CliConversationDragPayload {
  provider: CliConversationProvider;
  externalId: string;
}

export function createEmptyConversationsDocument(): ConversationsDocument {
  return {
    version: 1,
    conversations: [],
  };
}

export function conversationKey(
  provider: CliConversationProvider,
  externalId: string,
): string {
  return `${provider}:${externalId}`;
}

export function parseConversationsDocument(
  value: unknown,
): ConversationsDocument | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== 1 || !Array.isArray(candidate.conversations)) {
    return null;
  }
  if (candidate.conversations.length > MAX_CONVERSATION_PREFERENCES * 2) {
    return null;
  }
  const conversations = normalizeConversationPreferences(candidate.conversations);
  return {
    version: 1,
    conversations,
  };
}

export function serializeConversationsDocument(
  document: ConversationsDocument,
): ConversationsDocument {
  return {
    version: 1,
    conversations: normalizeConversationPreferences(document.conversations),
  };
}

export function updateConversationPreference(
  document: ConversationsDocument,
  provider: CliConversationProvider,
  externalId: string,
  patch: ConversationPreferencePatch,
): ConversationsDocument {
  if (!isCliConversationProvider(provider) || !isSafeCliConversationId(externalId)) {
    return document;
  }
  const key = conversationKey(provider, externalId);
  const existingIndex = document.conversations.findIndex(
    (item) => conversationKey(item.provider, item.externalId) === key,
  );
  const existing = existingIndex >= 0
    ? document.conversations[existingIndex]
    : undefined;
  const next: ConversationPreference = {
    provider,
    externalId,
    alias: patch.alias === undefined
      ? existing?.alias ?? ''
      : normalizeAlias(patch.alias),
    pinned: patch.pinned ?? existing?.pinned ?? false,
    hidden: patch.hidden ?? existing?.hidden ?? false,
    lastOpenedAt: patch.lastOpenedAt === undefined
      ? existing?.lastOpenedAt ?? null
      : normalizeTimestamp(patch.lastOpenedAt),
  };
  const conversations = [...document.conversations];
  if (existingIndex >= 0) {
    conversations[existingIndex] = next;
  } else {
    if (conversations.length >= MAX_CONVERSATION_PREFERENCES) {
      return document;
    }
    conversations.push(next);
  }
  return {
    version: 1,
    conversations,
  };
}

export function removeConversationPreference(
  document: ConversationsDocument,
  provider: CliConversationProvider,
  externalId: string,
): ConversationsDocument {
  const key = conversationKey(provider, externalId);
  return {
    version: 1,
    conversations: document.conversations.filter(
      (item) => conversationKey(item.provider, item.externalId) !== key,
    ),
  };
}

export function applyConversationPreferences(
  sessions: readonly CliSessionSummary[],
  document: ConversationsDocument,
): ManagedCliSession[] {
  const preferences = new Map(
    document.conversations.map((item) => [
      conversationKey(item.provider, item.externalId),
      item,
    ]),
  );
  const seen = new Set<string>();
  const managed: ManagedCliSession[] = [];
  for (const session of sessions) {
    if (
      !isCliConversationProvider(session.provider)
      || !isSafeCliConversationId(session.externalId)
    ) {
      continue;
    }
    const key = conversationKey(session.provider, session.externalId);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const preference = preferences.get(key);
    const fallbackTitle = session.title.trim()
      || `${profileDisplayName(session.provider)} 会话`;
    managed.push({
      ...session,
      key,
      title: fallbackTitle,
      displayTitle: preference?.alias || fallbackTitle,
      alias: preference?.alias ?? '',
      pinned: preference?.pinned ?? false,
      hidden: preference?.hidden ?? false,
      lastOpenedAt: preference?.lastOpenedAt ?? null,
    });
  }
  return managed.sort(compareConversations);
}

function normalizeConversationPreferences(
  input: unknown[],
): ConversationPreference[] {
  const byKey = new Map<string, ConversationPreference>();
  for (const raw of input) {
    if (byKey.size >= MAX_CONVERSATION_PREFERENCES) {
      break;
    }
    if (typeof raw !== 'object' || raw === null) {
      continue;
    }
    const candidate = raw as Record<string, unknown>;
    if (
      !isCliConversationProvider(candidate.provider)
      || !isSafeCliConversationId(candidate.externalId)
    ) {
      continue;
    }
    const key = conversationKey(candidate.provider, candidate.externalId);
    byKey.set(key, {
      provider: candidate.provider,
      externalId: candidate.externalId,
      alias: typeof candidate.alias === 'string'
        ? normalizeAlias(candidate.alias)
        : '',
      pinned: candidate.pinned === true,
      hidden: candidate.hidden === true,
      lastOpenedAt: typeof candidate.lastOpenedAt === 'string'
        ? normalizeTimestamp(candidate.lastOpenedAt)
        : null,
    });
  }
  return [...byKey.values()];
}

function normalizeAlias(value: string): string {
  return value.trim().slice(0, MAX_CONVERSATION_ALIAS_LENGTH);
}

function normalizeTimestamp(value: string | null): string | null {
  if (value === null || value.length > 64) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function compareConversations(left: ManagedCliSession, right: ManagedCliSession): number {
  if (left.pinned !== right.pinned) {
    return left.pinned ? -1 : 1;
  }
  if (left.updatedAtMs !== right.updatedAtMs) {
    return right.updatedAtMs - left.updatedAtMs;
  }
  return left.displayTitle.localeCompare(right.displayTitle, 'zh-CN');
}
