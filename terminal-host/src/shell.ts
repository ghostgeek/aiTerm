import { constants as fsConstants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import { HostError } from './errors.js';

export function defaultShell(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === 'win32') {
    return env.ComSpec || 'cmd.exe';
  }
  if (env.SHELL) {
    return env.SHELL;
  }
  return platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
}

export function shellCandidates(preferred: string | undefined, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  const candidates: string[] = [];
  if (preferred) {
    candidates.push(preferred);
  }
  if (platform === 'win32') {
    candidates.push('cmd.exe', 'powershell.exe', 'pwsh.exe');
  } else if (platform === 'darwin') {
    if (env.SHELL) {
      candidates.push(env.SHELL);
    }
    candidates.push('/bin/zsh', '/bin/bash');
  } else {
    if (env.SHELL) {
      candidates.push(env.SHELL);
    }
    candidates.push('/bin/bash', '/bin/sh');
  }
  return [...new Set(candidates)];
}

export function shellLaunchArgs(shell: string, args: string[], platform: NodeJS.Platform = process.platform): string[] {
  if (
    platform !== 'darwin'
    || path.posix.basename(shell) !== 'zsh'
    || args.includes('-l')
    || args.includes('--login')
  ) {
    return args;
  }
  return ['-l', ...args];
}

export async function validateCwd(cwd: string): Promise<string> {
  const resolved = path.resolve(cwd);
  try {
    const info = await stat(resolved);
    if (!info.isDirectory()) {
      throw new HostError('CWD_NOT_FOUND', `cwd is not a directory: ${resolved}`);
    }
    return resolved;
  } catch (error) {
    if (error instanceof HostError) {
      throw error;
    }
    throw new HostError('CWD_NOT_FOUND', `cwd does not exist: ${resolved}`, { cause: error });
  }
}

export async function resolveExecutable(command: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  if (command.length === 0) {
    throw new HostError('SHELL_NOT_FOUND', 'shell path is empty');
  }

  const hasPathSeparator = command.includes('/') || command.includes('\\') || path.isAbsolute(command);
  if (hasPathSeparator) {
    if (await isExecutableFile(command, platform)) {
      return command;
    }
    throw new HostError('SHELL_NOT_FOUND', `shell not found: ${command}`);
  }

  if (platform === 'win32' && command.toLowerCase() === 'cmd.exe' && env.ComSpec) {
    if (await isExecutableFile(env.ComSpec, platform)) {
      return env.ComSpec;
    }
  }

  const pathValue = env.PATH ?? env.Path ?? '';
  const directories = pathValue.split(path.delimiter).filter((entry) => entry.length > 0);
  const extensions = platform === 'win32'
    ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter((entry) => entry.length > 0)
    : [''];
  const commandHasExtension = platform === 'win32' && path.extname(command).length > 0;

  for (const directory of directories) {
    if (commandHasExtension) {
      const candidate = path.join(directory, command);
      if (await isExecutableFile(candidate, platform)) {
        return candidate;
      }
      continue;
    }
    for (const extension of extensions) {
      const candidate = path.join(directory, `${command}${extension}`);
      if (await isExecutableFile(candidate, platform)) {
        return candidate;
      }
    }
  }

  throw new HostError('SHELL_NOT_FOUND', `shell not found: ${command}`);
}

async function isExecutableFile(file: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(file);
    if (!info.isFile()) {
      return false;
    }
    if (platform !== 'win32') {
      await access(file, fsConstants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}
