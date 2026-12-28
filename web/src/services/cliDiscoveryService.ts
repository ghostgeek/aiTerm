import { invoke } from '@tauri-apps/api/core';
import {
  CLI_TOOL_DEFINITIONS,
  type CliToolStatus,
} from '../cliTools';

interface DiscoveredCliCommand {
  command: string;
  path: string | null;
}

export async function discoverCliTools(): Promise<CliToolStatus[]> {
  const matches = await invoke<DiscoveredCliCommand[]>('discover_cli_tools', {
    commands: CLI_TOOL_DEFINITIONS.map((tool) => tool.command),
  });
  const pathByCommand = new Map(
    matches.map((match) => [match.command, match.path]),
  );
  return CLI_TOOL_DEFINITIONS.map((tool) => {
    const path = pathByCommand.get(tool.command) ?? null;
    return {
      ...tool,
      available: path !== null,
      path,
    };
  });
}
