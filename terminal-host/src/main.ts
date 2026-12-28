import { FrameDecoder, FrameError, encodeFrame } from './framing.js';
import { PersistentTerminalHost } from './ipc.js';
import { Logger } from './logger.js';
import { TerminalHostServer } from './server.js';
import type { HostMessage } from './protocol.js';
import { spawnPty } from './pty/node-pty.js';

const logger = new Logger();
const ipcEndpoint = readIpcEndpoint(process.argv);

function writeMessage(message: HostMessage): void {
  process.stdout.write(encodeFrame(message));
}

function startStdioHost(): void {
  const decoder = new FrameDecoder();
  let shuttingDown = false;

  const server = new TerminalHostServer(writeMessage, {
    spawnPty,
    logger,
  });

  const finishAndExit = (code: number): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stdin.pause();
    process.stdout.write(Buffer.alloc(0), () => process.exit(code));
  };

  process.stdin.on('data', (chunk: Buffer | string) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let messages: unknown[];
    try {
      messages = decoder.push(buffer);
    } catch (error) {
      if (error instanceof FrameError) {
        logger.error('frame_error', { code: error.code, message: error.message });
        process.exit(2);
      }
      logger.error('frame_error', {
        message: error instanceof Error ? error.message : String(error),
      });
      process.exit(2);
    }

    for (const message of messages) {
      void server.handleMessage(message).then((result) => {
        if (result.shutdown) {
          finishAndExit(0);
        }
      }).catch((error: unknown) => {
        logger.error('message_handler_failed', {
          message: error instanceof Error ? error.message : String(error),
        });
        finishAndExit(1);
      });
    }
  });

  process.stdin.on('end', () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    void server.shutdown().finally(() => {
      process.stdout.write(Buffer.alloc(0), () => process.exit(0));
    });
  });
}

function startPersistentHost(endpoint: string): void {
  const host = new PersistentTerminalHost(endpoint, {
    spawnPty,
    logger,
    onExit: () => process.exit(0),
  });
  void host.listen().then((result) => {
    if (result === 'alreadyRunning') {
      process.exit(0);
    }
  }).catch((error: unknown) => {
    logger.error('ipc_host_start_failed', {
      endpoint,
      message: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  });
}

if (ipcEndpoint) {
  startPersistentHost(ipcEndpoint);
} else {
  startStdioHost();
}

process.on('uncaughtException', (error) => {
  logger.error('host_fatal', { message: error.message, stack: error.stack });
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logger.error('host_fatal', {
    message: reason instanceof Error ? reason.message : String(reason),
  });
  process.exit(1);
});

function readIpcEndpoint(argv: string[]): string | null {
  const index = argv.indexOf('--ipc');
  if (index >= 0) {
    const value = argv[index + 1];
    if (!value) {
      logger.error('ipc_endpoint_missing');
      process.exit(2);
    }
    return value;
  }
  const env = process.env.AITERM_TERMINAL_HOST_IPC?.trim();
  return env ? env : null;
}
