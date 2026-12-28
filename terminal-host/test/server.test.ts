import { describe, expect, it } from 'vitest';
import { Logger } from '../src/logger.js';
import type { HostMessage, OutputEventPayload, RpcResponse } from '../src/protocol.js';
import { TerminalHostServer } from '../src/server.js';
import { FakePtyFactory } from './helpers.js';

const silentLogger = new Logger('error', () => {});

function setup() {
  const messages: HostMessage[] = [];
  const factory = new FakePtyFactory();
  const server = new TerminalHostServer((message) => messages.push(message), {
    spawnPty: factory.spawn,
    logger: silentLogger,
  });
  return { server, messages, factory };
}

function response(messages: HostMessage[], id: number): RpcResponse {
  const found = messages.find((message): message is RpcResponse => 'id' in message && message.id === id);
  if (!found) {
    throw new Error(`response ${id} not found`);
  }
  return found;
}

describe('TerminalHostServer', () => {
  it('requires a matching init handshake', async () => {
    const { server, messages } = setup();
    await server.handleMessage({ id: 1, method: 'create', params: {} });
    expect(response(messages, 1)).toMatchObject({ ok: false, error: { code: 'HANDSHAKE_REQUIRED' } });

    await server.handleMessage({ id: 2, method: 'init', params: { protocolVersion: 99, maxSessions: 4 } });
    expect(response(messages, 2)).toMatchObject({ ok: false, error: { code: 'PROTOCOL_VERSION_MISMATCH' } });

    await server.handleMessage({ id: 3, method: 'init', params: { protocolVersion: 1, maxSessions: 4, logLevel: 'error' } });
    const ready = response(messages, 3);
    expect(ready.ok).toBe(true);
    if (ready.ok) {
      expect(ready.result).toMatchObject({
        protocolVersion: 1,
        nodePtyVersion: '1.1.0',
        platform: process.platform,
        maxSessions: 4,
      });
    }
  });

  it('handles create, output, ack, snapshot, kill and shutdown', async () => {
    const { server, messages, factory } = setup();
    await server.handleMessage({ id: 1, method: 'init', params: { protocolVersion: 1, maxSessions: 4 } });
    await server.handleMessage({
      id: 2,
      method: 'create',
      params: { requestId: 'r1', shell: process.execPath, cwd: process.cwd(), cols: 80, rows: 24 },
    });
    const created = response(messages, 2);
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const sessionId = (created.result as { sessionId: string }).sessionId;
    factory.latest.pty.emitData('hello');
    factory.latest.pty.emitExit(0);

    const output = messages.find(
      (message): message is HostMessage & { event: 'output'; payload: OutputEventPayload } =>
        'event' in message && message.event === 'output',
    );
    expect(output?.payload.data).toBe('hello');

    await server.handleMessage({ id: 3, method: 'snapshot', params: { sessionId, afterSeq: null } });
    expect(response(messages, 3)).toMatchObject({ ok: true, result: { chunks: ['hello'] } });

    await server.handleMessage({ id: 4, method: 'ackOutput', params: { sessionId, streamEpoch: 1, seq: 1 } });
    expect(response(messages, 4)).toMatchObject({ ok: true });

    await server.handleMessage({ id: 5, method: 'kill', params: { sessionId } });
    expect(response(messages, 5)).toMatchObject({ ok: true, result: { state: 'alreadyExited' } });

    const result = await server.handleMessage({ id: 6, method: 'shutdown', params: {} });
    expect(result.shutdown).toBe(true);
    expect(response(messages, 6)).toMatchObject({ ok: true });
  });

  it('returns structured errors for invalid params and unknown methods', async () => {
    const { server, messages } = setup();
    await server.handleMessage({ id: 1, method: 'init', params: { protocolVersion: 1, maxSessions: 4 } });
    await server.handleMessage({ id: 2, method: 'nope', params: {} });
    expect(response(messages, 2)).toMatchObject({ ok: false, error: { code: 'UNKNOWN_METHOD' } });
    await server.handleMessage({ id: 3, method: 'resize', params: { sessionId: 'x', cols: '80', rows: 24 } });
    expect(response(messages, 3)).toMatchObject({ ok: false, error: { code: 'INVALID_PARAMS' } });
  });
});
