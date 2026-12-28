import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/logger.js';
import { SessionManager } from '../src/manager.js';
import { FakePtyFactory } from './helpers.js';

const silentLogger = new Logger('error', () => {});

describe('SessionManager', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup() {
    const factory = new FakePtyFactory();
    const events: Array<{ event: string; payload: unknown }> = [];
    const manager = new SessionManager({
      emitEvent: (event, payload) => events.push({ event, payload }),
      spawnPty: factory.spawn,
      logger: silentLogger,
      maxSessions: 2,
      killTimeoutMs: 20,
      tombstoneTtlMs: 100,
      postAckGraceMs: 10,
    });
    return { manager, factory, events };
  }

  it('creates sessions, deduplicates requests, and injects terminal env', async () => {
    const { manager, factory } = setup();
    const params = {
      requestId: 'req-1',
      shell: process.execPath,
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
      env: { AITERM_TEST: '1' },
    };
    const first = await manager.create(params);
    const second = await manager.create(params);
    expect(second).toEqual(first);
    expect(factory.spawned).toHaveLength(1);
    expect(factory.latest.options.env.TERM).toBe('xterm-256color');
    expect(factory.latest.options.env.COLORTERM).toBe('truecolor');
    expect(factory.latest.options.env.AITERM_TEST).toBe('1');
    expect(factory.latest.options.cwd).toBe(process.cwd());

    expect(manager.write({ sessionId: first.sessionId, data: 'echo hi' })).toEqual({ acceptedBytes: 7 });
    manager.resize({ sessionId: first.sessionId, cols: 100, rows: 30 });
    expect(factory.latest.pty.writes).toEqual(['echo hi']);
    expect(factory.latest.pty.resizes).toEqual([[100, 30]]);
  });

  it('rejects invalid cwd and enforces max sessions', async () => {
    const { manager } = setup();
    await expect(manager.create({
      requestId: 'bad-cwd',
      shell: process.execPath,
      cwd: `${process.cwd()}-missing-directory`,
      cols: 80,
      rows: 24,
    })).rejects.toMatchObject({ code: 'CWD_NOT_FOUND' });

    await manager.create({ requestId: 'r1', shell: process.execPath, cwd: process.cwd(), cols: 80, rows: 24 });
    await manager.create({ requestId: 'r2', shell: process.execPath, cwd: process.cwd(), cols: 80, rows: 24 });
    await expect(manager.create({
      requestId: 'r3',
      shell: process.execPath,
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
    })).rejects.toMatchObject({ code: 'MAX_SESSIONS' });
  });

  it('keeps exited sessions as tombstones until ack grace or TTL', async () => {
    const { manager, factory } = setup();
    const created = await manager.create({
      requestId: 'r1',
      shell: process.execPath,
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
    });
    factory.latest.pty.emitData('bye');
    factory.latest.pty.emitExit(0);
    expect(manager.snapshot({ sessionId: created.sessionId, afterSeq: null }).chunks).toEqual(['bye']);
    expect(manager.list().sessions[0]?.state).toBe('Exited');

    manager.ackOutput({ sessionId: created.sessionId, streamEpoch: 1, seq: 1 });
    vi.advanceTimersByTime(10);
    expect(manager.list().sessions).toHaveLength(0);
  });

  it('maps session keys, deduplicates concurrent creates, and releases keys on kill', async () => {
    const { manager, factory } = setup();
    const base = {
      shell: process.execPath,
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
      sessionKey: 'tab-persistent',
    };

    const [first, second] = await Promise.all([
      manager.create({ ...base, requestId: 'key-create-1' }),
      manager.create({ ...base, requestId: 'key-create-2' }),
    ]);
    expect(factory.spawned).toHaveLength(1);
    expect(first.sessionId).toBe(second.sessionId);
    expect([first.reused, second.reused].filter(Boolean)).toHaveLength(1);

    const attached = manager.attach('tab-persistent');
    expect(attached.sessionId).toBe(first.sessionId);
    expect(attached.reused).toBe(true);

    manager.kill(first.sessionId);
    expect(() => manager.attach('tab-persistent')).toThrow();
    const replacement = await manager.create({
      ...base,
      requestId: 'key-create-3',
    });
    expect(replacement.sessionId).not.toBe(first.sessionId);
    expect(replacement.reused).toBe(false);
    expect(factory.spawned).toHaveLength(2);
  });

  it('treats kill as idempotent including unknown sessions', async () => {
    const { manager, factory } = setup();
    const created = await manager.create({
      requestId: 'r1',
      shell: process.execPath,
      cwd: process.cwd(),
      cols: 80,
      rows: 24,
    });
    expect(manager.kill('missing')).toEqual({ state: 'alreadyExited' });
    expect(manager.kill(created.sessionId)).toEqual({ state: 'killing' });
    expect(manager.kill(created.sessionId)).toEqual({ state: 'killing' });
    factory.latest.pty.emitExit(0);
    expect(manager.kill(created.sessionId)).toEqual({ state: 'alreadyExited' });
  });

  it('shuts down all sessions and resolves when they exit', async () => {
    const factory = new FakePtyFactory();
    factory.autoExitOnKill = true;
    const manager = new SessionManager({
      emitEvent: () => {},
      spawnPty: factory.spawn,
      logger: silentLogger,
    });
    await manager.create({ requestId: 'r1', shell: process.execPath, cwd: process.cwd(), cols: 80, rows: 24 });
    await manager.create({ requestId: 'r2', shell: process.execPath, cwd: process.cwd(), cols: 80, rows: 24 });
    await manager.shutdown(100);
    expect(factory.spawned.every((record) => record.pty.killed)).toBe(true);
    expect(manager.list().sessions).toHaveLength(0);
  });

});
