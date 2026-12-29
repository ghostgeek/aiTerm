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

export const CLI_CONVERSATION_PROVIDERS = ['claude', 'codex', 'opencode'] as const;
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
    id: 'gemini',
    name: 'Gemini CLI',
    command: 'gemini',
    glyph: 'G',
    description: 'Google Gemini CLI',
    background: '#2b3b52',
    foreground: '#a8d1ff',
  },
  {
    id: 'aider',
    name: 'Aider',
    command: 'aider',
    glyph: 'A',
    description: 'Aider',
    background: '#463425',
    foreground: '#ffd39a',
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    command: 'qwen',
    glyph: 'Q',
    description: 'Qwen Code CLI',
    background: '#3c2c45',
    foreground: '#ffb8ec',
  },
  {
    id: 'goose',
    name: 'Goose',
    command: 'goose',
    glyph: 'S',
    description: 'Block Goose',
    background: '#2f3e2c',
    foreground: '#b8ecae',
  },
  {
    id: 'crush',
    name: 'Crush',
    command: 'crush',
    glyph: 'R',
    description: 'Charm Crush',
    background: '#3d2f2f',
    foreground: '#ffb3b3',
  },
  {
    id: 'amp',
    name: 'Amp',
    command: 'amp',
    glyph: 'M',
    description: 'Sourcegraph Amp',
    background: '#4b3a24',
    foreground: '#ffd18a',
  },
  {
    id: 'cursor-agent',
    name: 'Cursor Agent',
    command: 'cursor-agent',
    glyph: 'U',
    description: 'Cursor Agent CLI',
    background: '#2d3748',
    foreground: '#cbd5ff',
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
