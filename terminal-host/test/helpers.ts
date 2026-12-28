import type { PtyDisposable, PtyExit, PtyProcess, PtyFactory } from '../src/pty/node-pty.js';

export interface FakePtyOptions {
  autoExitOnKill?: boolean;
  exitCode?: number;
}

export class FakePty implements PtyProcess {
  readonly pid = 4242;
  cols: number;
  rows: number;
  readonly process = 'fake-shell';
  readonly writes: string[] = [];
  readonly resizes: Array<[number, number]> = [];
  readonly killSignals: Array<string | undefined> = [];
  pauseCount = 0;
  resumeCount = 0;
  killed = false;

  private readonly dataListeners = new Set<(data: string) => void>();
  private readonly exitListeners = new Set<(event: PtyExit) => void>();

  constructor(
    cols: number,
    rows: number,
    private readonly options: FakePtyOptions = {},
  ) {
    this.cols = cols;
    this.rows = rows;
  }

  readonly onData = (listener: (data: string) => void): PtyDisposable => {
    this.dataListeners.add(listener);
    return {
      dispose: () => {
        this.dataListeners.delete(listener);
      },
    };
  };

  readonly onExit = (listener: (event: PtyExit) => void): PtyDisposable => {
    this.exitListeners.add(listener);
    return {
      dispose: () => {
        this.exitListeners.delete(listener);
      },
    };
  };

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.resizes.push([cols, rows]);
  }

  write(data: string | Buffer): void {
    this.writes.push(data.toString());
  }

  kill(signal?: string): void {
    this.killSignals.push(signal);
    this.killed = true;
    if (this.options.autoExitOnKill) {
      this.emitExit(this.options.exitCode ?? 0);
    }
  }

  pause(): void {
    this.pauseCount += 1;
  }

  resume(): void {
    this.resumeCount += 1;
  }

  emitData(data: string): void {
    for (const listener of [...this.dataListeners]) {
      listener(data);
    }
  }

  emitExit(exitCode = 0, signal?: number): void {
    const event: PtyExit = signal === undefined ? { exitCode } : { exitCode, signal };
    for (const listener of [...this.exitListeners]) {
      listener(event);
    }
  }
}

export interface SpawnedRecord {
  shell: string;
  args: string[];
  options: {
    cols: number;
    rows: number;
    cwd: string;
    env: Record<string, string>;
  };
  pty: FakePty;
}

export class FakePtyFactory {
  readonly spawned: SpawnedRecord[] = [];
  autoExitOnKill = false;

  readonly spawn: PtyFactory = (shell, args, options) => {
    const pty = new FakePty(options.cols, options.rows, { autoExitOnKill: this.autoExitOnKill });
    this.spawned.push({ shell, args, options, pty });
    return pty;
  };

  get latest(): SpawnedRecord {
    const record = this.spawned[this.spawned.length - 1];
    if (!record) {
      throw new Error('no PTY spawned');
    }
    return record;
  }
}
