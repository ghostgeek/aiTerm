export const BEL_TERMINATOR = '\u0007';
export const ST_TERMINATOR = '\u001b\\';

export type OscTerminator = typeof BEL_TERMINATOR | typeof ST_TERMINATOR;

export interface OscSignal {
  kind: 'osc';
  code: number;
  payload: string;
  terminator: OscTerminator;
}

export interface BellSignal {
  kind: 'bell';
}

export type TerminalSignal = OscSignal | BellSignal;

const MAX_OSC_LENGTH = 8_192;

export class TerminalSignalParser {
  private inOsc = false;
  private oscBuffer = '';
  private oscOverflow = false;
  private oscEscPending = false;
  private escPending = false;

  reset(): void {
    this.inOsc = false;
    this.oscBuffer = '';
    this.oscOverflow = false;
    this.oscEscPending = false;
    this.escPending = false;
  }

  feed(data: string): TerminalSignal[] {
    const signals: TerminalSignal[] = [];
    for (let index = 0; index < data.length; index += 1) {
      const character = data[index]!;
      if (this.inOsc) {
        if (this.oscEscPending) {
          this.oscEscPending = false;
          if (character === '\\') {
            this.finishOsc(signals, ST_TERMINATOR);
            continue;
          }
          if (character === '\u001b') {
            this.oscEscPending = true;
            continue;
          }
          if (character === BEL_TERMINATOR) {
            this.finishOsc(signals, BEL_TERMINATOR);
            continue;
          }
          this.appendOscCharacter(character);
          continue;
        }
        if (character === BEL_TERMINATOR) {
          this.finishOsc(signals, BEL_TERMINATOR);
          continue;
        }
        if (character === '\u001b') {
          this.oscEscPending = true;
          continue;
        }
        this.appendOscCharacter(character);
        continue;
      }

      if (this.escPending) {
        this.escPending = false;
        if (character === ']') {
          this.inOsc = true;
          this.oscBuffer = '';
          this.oscOverflow = false;
          this.oscEscPending = false;
          continue;
        }
        if (character === '\u001b') {
          this.escPending = true;
        }
        continue;
      }

      if (character === '\u001b') {
        this.escPending = true;
        continue;
      }
      if (character === BEL_TERMINATOR) {
        signals.push({ kind: 'bell' });
      }
    }
    return signals;
  }

  private appendOscCharacter(character: string): void {
    if (this.oscOverflow) {
      return;
    }
    if (this.oscBuffer.length >= MAX_OSC_LENGTH) {
      this.oscOverflow = true;
      this.oscBuffer = '';
      return;
    }
    this.oscBuffer += character;
  }

  private finishOsc(signals: TerminalSignal[], terminator: OscTerminator): void {
    const raw = this.oscBuffer;
    const overflow = this.oscOverflow;
    this.inOsc = false;
    this.oscBuffer = '';
    this.oscOverflow = false;
    this.oscEscPending = false;
    if (overflow) {
      return;
    }
    const separator = raw.indexOf(';');
    const codeText = separator >= 0 ? raw.slice(0, separator) : raw;
    if (!/^\d{1,4}$/.test(codeText)) {
      return;
    }
    signals.push({
      kind: 'osc',
      code: Number(codeText),
      payload: separator >= 0 ? raw.slice(separator + 1) : '',
      terminator,
    });
  }
}
