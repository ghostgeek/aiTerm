import { describe, expect, it } from 'vitest';
import { Logger } from '../src/logger.js';
import { SessionManager } from '../src/manager.js';
import type { ExitEventPayload, OutputEventPayload } from '../src/protocol.js';
import { spawnPty } from '../src/pty/node-pty.js';

const silentLogger = new Logger('error', () => {});

describe('node-pty integration', () => {
  it('spawns a real PTY, streams output and exits cleanly', async () => {
    const outputs: string[] = [];
    let resolveExit: ((payload: ExitEventPayload) => void) | null = null;
    const exitPromise = new Promise<ExitEventPayload>((resolve) => {
      resolveExit = resolve;
    });

    const manager = new SessionManager({
      emitEvent: (event, payload) => {
        if (event === 'output') {
          outputs.push((payload as OutputEventPayload).data);
        }
        if (event === 'exit') {
          resolveExit?.(payload as ExitEventPayload);
        }
      },
      spawnPty,
      logger: silentLogger,
    });

    const created = await manager.create({
      requestId: 'integration-1',
      shell: process.execPath,
      args: ['-e', 'process.stdout.write("AITERM_INTEGRATION\\n")'],
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
    });
    expect(created.sessionId).toBeTruthy();

    const exit = await Promise.race([
      exitPromise,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('PTY exit timeout')), 10_000)),
    ]);
    expect(exit.exitCode).toBe(0);
    expect(exit.finalSeq).toBeGreaterThanOrEqual(1);
    expect(outputs.join('')).toContain('AITERM_INTEGRATION');

    manager.ackOutput({ sessionId: created.sessionId, streamEpoch: created.streamEpoch, seq: exit.finalSeq });
    await manager.shutdown(1_000);
  });
});
