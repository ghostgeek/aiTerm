import { describe, expect, it } from 'vitest';
import {
  BEL_TERMINATOR,
  ST_TERMINATOR,
  TerminalSignalParser,
} from './terminalSignals';

describe('TerminalSignalParser', () => {
  it('parses OSC sequences split across output chunks', () => {
    const parser = new TerminalSignalParser();
    expect(parser.feed('prefix\u001b]7501;?')).toEqual([]);
    expect(parser.feed(BEL_TERMINATOR)).toEqual([
      {
        kind: 'osc',
        code: 7501,
        payload: '?',
        terminator: BEL_TERMINATOR,
      },
    ]);

    expect(parser.feed('\u001b]777;notify;Build;Done\u001b')).toEqual([]);
    expect(parser.feed('\\')).toEqual([
      {
        kind: 'osc',
        code: 777,
        payload: 'notify;Build;Done',
        terminator: ST_TERMINATOR,
      },
    ]);
  });

  it('distinguishes terminal bells from OSC terminators', () => {
    const parser = new TerminalSignalParser();
    expect(parser.feed('a\u0007b')).toEqual([{ kind: 'bell' }]);
    expect(parser.feed('\u001b]9;attention\u0007')).toEqual([
      {
        kind: 'osc',
        code: 9,
        payload: 'attention',
        terminator: BEL_TERMINATOR,
      },
    ]);
  });

  it('ignores escape sequences that are not OSC', () => {
    const parser = new TerminalSignalParser();
    expect(parser.feed('\u001b[31mred\u0007')).toEqual([{ kind: 'bell' }]);
  });

  it('drops oversized OSC payloads without leaking a bell', () => {
    const parser = new TerminalSignalParser();
    expect(parser.feed(`\u001b]7501;${'x'.repeat(9_000)}\u0007`)).toEqual([]);
    expect(parser.feed('next\u0007')).toEqual([{ kind: 'bell' }]);
  });

  it('resets partial OSC state', () => {
    const parser = new TerminalSignalParser();
    expect(parser.feed('\u001b]7501;state=blocked')).toEqual([]);
    parser.reset();
    expect(parser.feed('\u0007')).toEqual([{ kind: 'bell' }]);
  });
});
