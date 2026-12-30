import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CLI_TOOL_DEFINITIONS } from '../cliTools';
import { discoverCliTools } from './cliDiscoveryService';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

describe('CLI discovery service', () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it('maps detected paths onto the fixed catalog', async () => {
    invokeMock.mockResolvedValue([
      { command: 'opencode', path: 'C:\\Tools\\opencode.cmd' },
      { command: 'qodercn', path: 'C:\\Tools\\qodercn.exe' },
      { command: 'codebuddy', path: 'C:\\Tools\\codebuddy.cmd' },
      { command: 'trae', path: null },
      { command: 'pi', path: 'C:\\Tools\\pi.exe' },
      { command: 'claude', path: null },
    ]);

    const tools = await discoverCliTools();

    expect(invokeMock).toHaveBeenCalledWith('discover_cli_tools', {
      commands: CLI_TOOL_DEFINITIONS.map((tool) => tool.command),
    });
    expect(tools.find((tool) => tool.id === 'opencode')).toMatchObject({
      available: true,
      path: 'C:\\Tools\\opencode.cmd',
    });
    expect(tools.find((tool) => tool.id === 'qoder')).toMatchObject({
      available: true,
      command: 'qodercn',
      path: 'C:\\Tools\\qodercn.exe',
    });
    expect(tools.find((tool) => tool.id === 'codebuddy')).toMatchObject({
      available: true,
      command: 'codebuddy',
      path: 'C:\\Tools\\codebuddy.cmd',
    });
    expect(tools.find((tool) => tool.id === 'trae')).toMatchObject({
      available: false,
      command: 'trae',
      path: null,
    });
    expect(tools.find((tool) => tool.id === 'pi')).toMatchObject({
      available: true,
      command: 'pi',
      path: 'C:\\Tools\\pi.exe',
    });
    expect(tools.find((tool) => tool.id === 'claude')).toMatchObject({
      available: false,
      path: null,
    });
  });
});
