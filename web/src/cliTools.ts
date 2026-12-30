import type { TerminalProfile } from './layout/types';

export interface CliToolDefinition {
  id: string;
  name: string;
  command: string;
  glyph: string;
  description: string;
  background: string;
  foreground: string;
  alwaysOffer?: boolean;
}

export interface CliToolStatus extends CliToolDefinition {
  available: boolean;
  path: string | null;
}

export const CLI_CONVERSATION_PROVIDERS = ['claude', 'codex', 'qoder', 'codebuddy', 'opencode'] as const;
export type CliConversationProvider = (typeof CLI_CONVERSATION_PROVIDERS)[number];

export const CLI_TOOL_DEFINITIONS: readonly CliToolDefinition[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    glyph: 'C',
    description: 'Claude Code',
    background: '#3b2b4a',
    foreground: '#e3c2ff',
    alwaysOffer: true,
  },
  {
    id: 'codex',
    name: 'Codex',
    command: 'codex',
    glyph: 'X',
    description: 'Codex CLI',
    background: '#1f3a33',
    foreground: '#91e6c4',
    alwaysOffer: true,
  },
  {
    id: 'qoder',
    name: 'Qoder',
    command: 'qodercn',
    glyph: 'Q',
    description: 'Qoder CLI',
    background: '#183b28',
    foreground: '#7fe6a1',
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy CLI',
    command: 'codebuddy',
    glyph: 'B',
    description: 'CodeBuddy CLI',
    background: '#3b3021',
    foreground: '#ffcf83',
  },
  {
    id: 'trae',
    name: 'Trae CLI',
    command: 'trae',
    glyph: 'T',
    description: 'Trae CLI',
    background: '#183c40',
    foreground: '#8de8df',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    glyph: 'O',
    description: 'OpenCode CLI',
    background: '#35304f',
    foreground: '#b9c6ff',
  },
  {
    id: 'pi',
    name: 'Pi',
    command: 'pi',
    glyph: 'P',
    description: 'Pi coding agent CLI',
    background: '#23364a',
    foreground: '#9ed3ff',
  },
];

const CLI_TOOL_BY_ID = new Map(
  CLI_TOOL_DEFINITIONS.map((tool) => [tool.id, tool]),
);
const CLI_CONVERSATION_PROVIDER_SET = new Set<string>(CLI_CONVERSATION_PROVIDERS);

export function isSupportedProfile(value: unknown): value is TerminalProfile {
  return value === 'shell' || (typeof value === 'string' && CLI_TOOL_BY_ID.has(value));
}

export function isCliConversationProvider(
  value: unknown,
): value is CliConversationProvider {
  return typeof value === 'string' && CLI_CONVERSATION_PROVIDER_SET.has(value);
}

export function isSafeCliConversationId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= 128
    && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

export function cliToolForProfile(profile: TerminalProfile): CliToolDefinition | null {
  return CLI_TOOL_BY_ID.get(profile) ?? null;
}

export function profileDisplayName(profile: TerminalProfile): string {
  if (profile === 'shell') {
    return '普通终端';
  }
  return cliToolForProfile(profile)?.name ?? 'CLI 终端';
}

export function profileGlyph(profile: TerminalProfile): string {
  if (profile === 'shell') {
    return '$';
  }
  return cliToolForProfile(profile)?.glyph ?? '>';
}

export function launchCommandForProfile(profile: TerminalProfile): string | null {
  const tool = cliToolForProfile(profile);
  return tool ? `${tool.command}\r` : null;
}

export function resumeCommandForProfile(
  profile: TerminalProfile,
  conversationId: string | null | undefined,
): string | null {
  if (!isCliConversationProvider(profile) || !isSafeCliConversationId(conversationId)) {
    return null;
  }
  switch (profile) {
    case 'claude':
      return `claude --resume ${conversationId}\r`;
    case 'codex':
      return `codex resume ${conversationId}\r`;
    case 'qoder':
      return `qodercn --resume ${conversationId}\r`;
    case 'codebuddy':
      return `codebuddy --resume ${conversationId}\r`;
    case 'opencode':
      return `opencode --session ${conversationId}\r`;
  }
}

export function providerSupportsNativeDelete(profile: TerminalProfile): boolean {
  return profile === 'codex' || profile === 'opencode';
}

export function visibleCliTools(tools: readonly CliToolStatus[]): CliToolStatus[] {
  return tools.filter((tool) => tool.alwaysOffer || tool.available);
}
