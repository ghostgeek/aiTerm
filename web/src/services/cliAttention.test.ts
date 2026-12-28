import { describe, expect, it } from 'vitest';
import {
  CliAttentionMonitor,
  CliAttentionTracker,
  parseOsc7501,
  parseOsc777,
  type CliAttentionEvent,
  type CliStatusEvent,
} from './cliAttention';
import { BEL_TERMINATOR, ST_TERMINATOR } from './terminalSignals';

function base64(value: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(value)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function report(
  overrides: Partial<Extract<CliStatusEvent, { type: 'report' }>> = {},
): Extract<CliStatusEvent, { type: 'report' }> {
  return {
    type: 'report',
    id: '',
    state: 'blocked',
    ...overrides,
  };
}

describe('OSC 7501 parsing', () => {
  it('recognizes the capability probe', () => {
    expect(parseOsc7501('?')).toEqual({ type: 'probe' });
  });

  it('decodes state, kind, app, title and message fields', () => {
    const event = parseOsc7501(
      [
        'state=blocked',
        'id=task.1',
        'kind=permission',
        'progress=50',
        'app=claude',
        `title=${base64('Claude Code')}`,
        `msg=${base64('Approve file edit')}`,
        'unknown=ignored',
      ].join(':'),
    );
    expect(event).toEqual({
      type: 'report',
      id: 'task.1',
      state: 'blocked',
      kind: 'permission',
      progress: 50,
      app: 'claude',
      title: 'Claude Code',
      msg: 'Approve file edit',
    });
  });

  it('rejects malformed and out-of-range reports', () => {
    expect(parseOsc7501('state=unknown')).toBeNull();
    expect(parseOsc7501('state=blocked:broken')).toBeNull();
    expect(parseOsc7501('state=blocked:progress=101')).toBeNull();
    expect(parseOsc7501('state=blocked:progress=abc')).toBeNull();
    expect(parseOsc7501('state=blocked:id=one.two.three.four.five.six.seven.eight.nine'))
      .toBeNull();
    expect(parseOsc7501('state=blocked:title=not-base64!')).toBeNull();
    expect(parseOsc7501(`state=blocked:title=${base64('x'.repeat(193))}`)).toBeNull();
  });

  it('accepts clear and omitted optional fields', () => {
    expect(parseOsc7501('state=clear')).toEqual({
      type: 'report',
      id: '',
      state: 'clear',
    });
    expect(parseOsc7501('state=working:id=build')).toEqual({
      type: 'report',
      id: 'build',
      state: 'working',
    });
  });
});

describe('CliAttentionTracker', () => {
  it('emits blocked once and again when the request changes', () => {
    const tracker = new CliAttentionTracker();
    const first = report({ id: 'task', kind: 'permission', msg: 'Allow edit?' });
    expect(tracker.apply(first)).toMatchObject({
      state: 'blocked',
      recordId: 'task',
      kind: 'permission',
      msg: 'Allow edit?',
    });
    expect(tracker.apply(first)).toBeNull();
    expect(tracker.apply(report({
      id: 'task',
      kind: 'permission',
      msg: 'Allow command?',
    }))).toMatchObject({ state: 'blocked', msg: 'Allow command?' });
  });

  it('emits completion only on transitions to done', () => {
    const tracker = new CliAttentionTracker();
    expect(tracker.apply(report({ state: 'working' }))).toBeNull();
    expect(tracker.apply(report({ state: 'done', msg: 'Ready' }))).toMatchObject({
      state: 'done',
      msg: 'Ready',
    });
    expect(tracker.apply(report({ state: 'done', msg: 'Ready' }))).toBeNull();
    expect(tracker.apply(report({ state: 'working' }))).toBeNull();
    expect(tracker.apply(report({ state: 'done' }))).toMatchObject({ state: 'done' });
  });

  it('emits errors when the message changes', () => {
    const tracker = new CliAttentionTracker();
    expect(tracker.apply(report({ state: 'error', msg: 'first' }))).toMatchObject({
      state: 'error',
      msg: 'first',
    });
    expect(tracker.apply(report({ state: 'error', msg: 'first' }))).toBeNull();
    expect(tracker.apply(report({ state: 'error', msg: 'second' }))).toMatchObject({
      state: 'error',
      msg: 'second',
    });
  });

  it('inherits app names from ancestor records', () => {
    const tracker = new CliAttentionTracker();
    tracker.apply(report({ state: 'working', app: 'codex' }));
    expect(tracker.apply(report({
      id: 'build',
      state: 'blocked',
      kind: 'question',
    }))).toMatchObject({ app: 'codex' });
  });

  it('clears a record subtree and enforces the record cap', () => {
    const tracker = new CliAttentionTracker();
    tracker.apply(report({ id: 'build', state: 'working' }));
    tracker.apply(report({ id: 'build.test', state: 'working' }));
    tracker.apply(report({ state: 'clear', id: 'build' }));
    expect(tracker.snapshot()).toEqual([]);

    for (let index = 0; index < 65; index += 1) {
      tracker.apply(report({ id: `item-${index}`, state: 'working' }));
    }
    expect(tracker.snapshot()).toHaveLength(64);
    expect(tracker.snapshot()[0]?.id).toBe('item-1');
  });
});

describe('CliAttentionMonitor', () => {
  it('answers OSC 7501 probes with the same terminator only while running', () => {
    let sessionId: string | null = 'session-1';
    let running = true;
    const writes: string[] = [];
    const monitor = new CliAttentionMonitor({
      sessionId: () => sessionId,
      isRunning: () => running,
      write: (_session, data) => writes.push(data),
      onAttention: () => {},
    });

    monitor.feed(`\u001b]7501;?${BEL_TERMINATOR}`);
    monitor.feed(`\u001b]7501;?${ST_TERMINATOR}`);
    expect(writes).toEqual([
      `\u001b]7501;?${BEL_TERMINATOR}`,
      `\u001b]7501;?${ST_TERMINATOR}`,
    ]);

    running = false;
    monitor.feed(`\u001b]7501;?${BEL_TERMINATOR}`);
    sessionId = null;
    running = true;
    monitor.feed(`\u001b]7501;?${BEL_TERMINATOR}`);
    expect(writes).toHaveLength(2);
  });

  it('maps blocked reports and clears them after user input', () => {
    const events: CliAttentionEvent[] = [];
    const monitor = new CliAttentionMonitor({
      sessionId: () => 'session-1',
      isRunning: () => true,
      write: () => {},
      onAttention: (event) => events.push(event),
    });
    const frame = `\u001b]7501;state=blocked:kind=permission:app=claude:msg=${base64('Allow?')}${BEL_TERMINATOR}`;

    monitor.feed(frame);
    expect(events).toEqual([
      {
        type: 'status',
        state: 'blocked',
        recordId: '',
        kind: 'permission',
        app: 'claude',
        message: 'Allow?',
      },
    ]);

    monitor.noteUserInput();
    monitor.feed(frame);
    expect(events).toHaveLength(2);
  });

  it('handles OSC 9, OSC 777 and bells while ignoring OSC 9 progress', () => {
    const events: CliAttentionEvent[] = [];
    const monitor = new CliAttentionMonitor({
      sessionId: () => 'session-1',
      isRunning: () => true,
      write: () => {},
      onAttention: (event) => events.push(event),
    });

    monitor.feed(`\u001b]9;Build finished${BEL_TERMINATOR}`);
    monitor.feed(`\u001b]9;4;1;50${BEL_TERMINATOR}`);
    monitor.feed(`\u001b]777;notify;Build;All checks passed${ST_TERMINATOR}`);
    monitor.feed(BEL_TERMINATOR);
    expect(events).toEqual([
      { type: 'notification', message: 'Build finished' },
      { type: 'notification', title: 'Build', message: 'All checks passed' },
      { type: 'bell' },
    ]);
  });

  it('discards partial OSC state on snapshot boundaries', () => {
    const events: CliAttentionEvent[] = [];
    const monitor = new CliAttentionMonitor({
      sessionId: () => 'session-1',
      isRunning: () => true,
      write: () => {},
      onAttention: (event) => events.push(event),
    });
    monitor.feed('\u001b]7501;state=blocked');
    monitor.resetParser();
    monitor.feed(BEL_TERMINATOR);
    expect(events).toEqual([{ type: 'bell' }]);
  });
});

describe('OSC 777 parsing', () => {
  it('supports notify prefix and optional title', () => {
    expect(parseOsc777('notify;Build;Done')).toEqual({
      title: 'Build',
      message: 'Done',
    });
    expect(parseOsc777('Done')).toEqual({ message: 'Done' });
    expect(parseOsc777('')).toBeNull();
  });
});
