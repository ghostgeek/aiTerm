import * as nodePty from 'node-pty';

export interface PtyDisposable {
  dispose(): void;
}

export interface PtyExit {
  exitCode: number;
  signal?: number;
}

export interface PtyProcess {
  readonly pid: number;
  readonly cols: number;
  readonly rows: number;
  readonly process: string;
  readonly onData: (listener: (data: string) => void) => PtyDisposable;
  readonly onExit: (listener: (event: PtyExit) => void) => PtyDisposable;
  resize(cols: number, rows: number): void;
  write(data: string | Buffer): void;
  kill(signal?: string): void;
  pause(): void;
  resume(): void;
}

export interface SpawnPtyOptions {
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string>;
}

export type PtyFactory = (shell: string, args: string[], options: SpawnPtyOptions) => PtyProcess;

export const spawnPty: PtyFactory = (shell, args, options) => {
  const baseOptions = {
    name: 'xterm-256color',
    cols: options.cols,
    rows: options.rows,
    cwd: options.cwd,
    env: options.env,
    encoding: 'utf8',
    handleFlowControl: false,
  };

  if (process.platform === 'win32') {
    return nodePty.spawn(shell, args, {
      ...baseOptions,
      useConpty: true,
      useConptyDll: true,
      conptyInheritCursor: false,
    });
  }

  return nodePty.spawn(shell, args, baseOptions);
};
