import { describe, expect, it } from 'vitest';
import {
  CLI_TOOL_DEFINITIONS,
  isCliConversationProvider,
  isSafeCliConversationId,
  isSupportedProfile,
  launchCommandForProfile,
  profileDisplayName,
  providerSupportsNativeDelete,
  resumeCommandForProfile,
  visibleCliTools,
  type CliToolStatus,
} from './cliTools';
import { listTabs, parseLayoutDocument } from './layout/tree';

describe('CLI terminal profiles', () => {
  it('accepts discovered catalog profiles and rejects arbitrary commands', () => {
    expect(isSupportedProfile('opencode')).toBe(true);
    expect(isSupportedProfile('qoder')).toBe(true);
    expect(isSupportedProfile('codebuddy')).toBe(true);
    expect(isSupportedProfile('trae')).toBe(true);
    expect(isSupportedProfile('pi')).toBe(true);
    expect(isSupportedProfile('aider')).toBe(false);
    expect(isSupportedProfile('goose')).toBe(false);
    expect(isSupportedProfile('amp')).toBe(false);
    expect(isSupportedProfile('cursor-agent')).toBe(false);
    expect(isSupportedProfile('crush')).toBe(false);
    expect(isSupportedProfile('qwen')).toBe(false);
    expect(isSupportedProfile('gemini')).toBe(false);
    expect(isSupportedProfile('not-a-cli')).toBe(false);
    expect(isSupportedProfile('opencode /c whoami')).toBe(false);
    expect(launchCommandForProfile('opencode')).toBe('opencode\r');
    expect(launchCommandForProfile('qoder')).toBe('qodercn\r');
    expect(launchCommandForProfile('codebuddy')).toBe('codebuddy\r');
    expect(launchCommandForProfile('trae')).toBe('trae\r');
    expect(launchCommandForProfile('pi')).toBe('pi\r');
    expect(launchCommandForProfile('shell')).toBeNull();
    expect(profileDisplayName('opencode')).toBe('OpenCode');
    expect(profileDisplayName('qoder')).toBe('Qoder');
    expect(profileDisplayName('claude')).toBe('Claude Code');
    expect(profileDisplayName('codebuddy')).toBe('CodeBuddy CLI');
    expect(profileDisplayName('trae')).toBe('Trae CLI');
    expect(profileDisplayName('pi')).toBe('Pi');
  });

  it('builds resume commands only from safe provider ids', () => {
    expect(isCliConversationProvider('claude')).toBe(true);
    expect(isCliConversationProvider('qoder')).toBe(true);
    expect(isCliConversationProvider('codebuddy')).toBe(true);
    expect(isCliConversationProvider('gemini')).toBe(false);
    expect(isSafeCliConversationId('01a2abfa-f51a-7b40-ba83-8fcb7f3da486')).toBe(true);
    expect(isSafeCliConversationId('ses_abc123')).toBe(true);
    expect(isSafeCliConversationId('../session')).toBe(false);
    expect(resumeCommandForProfile('claude', 'session-1')).toBe('claude --resume session-1\r');
    expect(resumeCommandForProfile('codex', 'session-1')).toBe('codex resume session-1\r');
    expect(resumeCommandForProfile('qoder', '177823e3-be5e-4a4e-b0ad-ceef6f3dabc2'))
      .toBe('qodercn --resume 177823e3-be5e-4a4e-b0ad-ceef6f3dabc2\r');
    expect(resumeCommandForProfile('codebuddy', 'session-1')).toBe('codebuddy --resume session-1\r');
    expect(resumeCommandForProfile('opencode', 'ses_abc123')).toBe('opencode --session ses_abc123\r');
    expect(resumeCommandForProfile('claude', 'session 1')).toBeNull();
    expect(resumeCommandForProfile('gemini', 'session-1')).toBeNull();
    expect(providerSupportsNativeDelete('codex')).toBe(true);
    expect(providerSupportsNativeDelete('opencode')).toBe(true);
    expect(providerSupportsNativeDelete('claude')).toBe(false);
    expect(providerSupportsNativeDelete('qoder')).toBe(false);
    expect(providerSupportsNativeDelete('codebuddy')).toBe(false);
  });

  it('shows always-offered and detected CLI tools only', () => {
    const tools: CliToolStatus[] = CLI_TOOL_DEFINITIONS.map((tool) => ({
      ...tool,
      available: tool.id === 'opencode',
      path: tool.id === 'opencode' ? 'C:\\Tools\\opencode.cmd' : null,
    }));

    expect(visibleCliTools(tools).map((tool) => tool.id)).toEqual([
      'claude',
      'codex',
      'opencode',
    ]);
  });

  it('offers Qoder only after qodercn is discovered', () => {
    const unavailable = CLI_TOOL_DEFINITIONS.map((tool) => ({
      ...tool,
      available: false,
      path: null,
    }));
    expect(visibleCliTools(unavailable).some((tool) => tool.id === 'qoder')).toBe(false);

    const available = unavailable.map((tool) => (
      tool.id === 'qoder'
        ? {
            ...tool,
            available: true,
            path: 'C:\\Users\\tester\\AppData\\Roaming\\npm\\qodercn.cmd',
          }
        : tool
    ));
    expect(visibleCliTools(available).find((tool) => tool.id === 'qoder')).toMatchObject({
      name: 'Qoder',
      command: 'qodercn',
      available: true,
    });
  });

  it('restores a detected CLI tab and falls back for unknown profiles', () => {
    const restored = parseLayoutDocument({
      version: 2,
      activePaneId: 'pane-1',
      root: {
        type: 'leaf',
        id: 'pane-1',
        activeTabId: 'tab-1',
        tabs: [
          {
            id: 'tab-1',
            title: 'OpenCode',
            sessionId: null,
            cwd: null,
            shell: null,
            profile: 'opencode',
            workspaceId: 'workspace-1',
          },
          {
            id: 'tab-2',
            title: 'Untrusted',
            sessionId: null,
            cwd: null,
            shell: null,
            profile: 'powershell -c whoami',
            workspaceId: 'workspace-1',
          },
        ],
      },
    });

    expect(restored).not.toBeNull();
    const tabs = listTabs(restored!.root).map(({ tab }) => tab);
    expect(tabs.map((tab) => tab.profile)).toEqual(['opencode', 'shell']);
  });
});
