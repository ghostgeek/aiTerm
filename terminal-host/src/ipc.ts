import { chmod, mkdir, unlink } from 'node:fs/promises';
import net from 'node:net';
import { dirname } from 'node:path';
import { FrameDecoder, FrameError, encodeFrame } from './framing.js';
import { Logger } from './logger.js';
import type { HostMessage } from './protocol.js';
import type { PtyFactory } from './pty/node-pty.js';
import { TerminalHostServer } from './server.js';

const DEFAULT_IDLE_GRACE_MS = 10_000;

export interface PersistentTerminalHostOptions {
  spawnPty: PtyFactory;
  logger: Logger;
  idleGraceMs?: number;
  onExit: () => void;
}

export class PersistentTerminalHost {
  private readonly logger: Logger;
  private readonly idleGraceMs: number;
  private readonly onExit: () => void;
  private readonly clients = new Set<net.Socket>();
  private server: TerminalHostServer | null = null;
  private netServer: net.Server | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private closing = false;

  constructor(
    private readonly endpoint: string,
    private readonly options: PersistentTerminalHostOptions,
  ) {
    this.logger = options.logger;
    this.idleGraceMs = options.idleGraceMs ?? DEFAULT_IDLE_GRACE_MS;
    this.onExit = options.onExit;
  }

  async listen(): Promise<"listening" | "alreadyRunning"> {
    if (await endpointIsReachable(this.endpoint)) {
      this.logger.info('host_already_running', { endpoint: this.endpoint });
      return 'alreadyRunning';
    }

    if (process.platform !== 'win32') {
      await mkdir(dirname(this.endpoint), { recursive: true, mode: 0o700 });
      try {
        await unlink(this.endpoint);
      } catch (error) {
        if (!isErrorCode(error, 'ENOENT')) {
          throw error;
        }
      }
    }

    const server = new TerminalHostServer((message) => this.broadcast(message), {
      spawnPty: this.options.spawnPty,
      logger: this.logger,
      onActivity: () => this.scheduleIdleShutdown(),
    });
    this.server = server;

    const netServer = net.createServer((socket) => this.handleConnection(socket));
    this.netServer = netServer;
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        netServer.off('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        netServer.off('error', onError);
        resolve();
      };
      netServer.once('error', onError);
      netServer.once('listening', onListening);
      netServer.listen(this.endpoint);
    });

    if (process.platform !== 'win32') {
      await chmod(this.endpoint, 0o600);
    }
    this.logger.info('ipc_host_listening', {
      endpoint: this.endpoint,
      pid: process.pid,
      idleGraceMs: this.idleGraceMs,
    });
    this.scheduleIdleShutdown();
    return 'listening';
  }

  async close(): Promise<void> {
    if (this.closing) {
      return;
    }
    this.closing = true;
    this.clearIdleTimer();
    for (const client of this.clients) {
      client.destroy();
    }
    this.clients.clear();
    if (this.netServer) {
      const netServer = this.netServer;
      await new Promise<void>((resolve) => {
        netServer.close(() => resolve());
      });
      this.netServer = null;
    }
    if (this.server) {
      const server = this.server;
      this.server = null;
      await server.shutdown();
    }
    if (process.platform !== 'win32') {
      try {
        await unlink(this.endpoint);
      } catch (error) {
        if (!isErrorCode(error, 'ENOENT')) {
          this.logger.warn('ipc_endpoint_cleanup_failed', {
            endpoint: this.endpoint,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  private handleConnection(socket: net.Socket): void {
    if (this.closing) {
      socket.destroy();
      return;
    }
    this.clients.add(socket);
    this.clearIdleTimer();
    socket.setNoDelay(true);
    const decoder = new FrameDecoder();

    socket.on('data', (chunk: Buffer) => {
      let messages: unknown[];
      try {
        messages = decoder.push(chunk);
      } catch (error) {
        this.logger.warn('ipc_frame_error', {
          code: error instanceof FrameError ? error.code : 'FRAME_ERROR',
          message: error instanceof Error ? error.message : String(error),
        });
        socket.destroy();
        return;
      }
      for (const message of messages) {
        void this.server?.handleMessage(message, (response) => {
          if (!socket.destroyed) {
            socket.write(encodeFrame(response));
          }
        }).then((result) => {
          if (result.shutdown) {
            setTimeout(() => {
              void this.close().finally(this.onExit);
            }, 20);
          }
        }).catch((error: unknown) => {
          this.logger.error('ipc_message_handler_failed', {
            message: error instanceof Error ? error.message : String(error),
          });
          socket.destroy();
        });
      }
    });

    const removeClient = (): void => {
      this.clients.delete(socket);
      this.scheduleIdleShutdown();
    };
    socket.once('close', removeClient);
    socket.once('error', removeClient);
  }

  private broadcast(message: HostMessage): void {
    const frame = encodeFrame(message);
    for (const client of this.clients) {
      if (!client.destroyed) {
        client.write(frame);
      }
    }
  }

  private scheduleIdleShutdown(): void {
    if (this.closing) {
      return;
    }
    if (this.clients.size > 0 || (this.server?.sessions.activeCount() ?? 0) > 0) {
      this.clearIdleTimer();
      return;
    }
    if (this.idleTimer) {
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.clients.size === 0 && (this.server?.sessions.activeCount() ?? 0) === 0) {
        this.logger.info('ipc_host_idle_exit');
        void this.close().finally(this.onExit);
      } else {
        this.scheduleIdleShutdown();
      }
    }, this.idleGraceMs);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}

async function endpointIsReachable(endpoint: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(endpoint);
    let settled = false;
    const finish = (reachable: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(250, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === code
  );
}
