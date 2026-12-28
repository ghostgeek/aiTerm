import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NODE_PTY_VERSION } from '../src/version.js';

const require = createRequire(import.meta.url);

describe('pinned versions', () => {
  it('matches the installed node-pty version', () => {
    const packageJson = require.resolve('node-pty/package.json');
    const installed = JSON.parse(readFileSync(packageJson, 'utf8')) as { version: string };
    expect(installed.version).toBe(NODE_PTY_VERSION);
  });

  it('ships the bundled ConPTY components on Windows', () => {
    if (process.platform !== 'win32') {
      return;
    }
    const packageJson = require.resolve('node-pty/package.json');
    const conptyDir = path.join(path.dirname(packageJson), 'prebuilds', `${process.platform}-${process.arch}`, 'conpty');
    expect(readFileSync(path.join(conptyDir, 'conpty.dll')).byteLength).toBeGreaterThan(0);
    expect(readFileSync(path.join(conptyDir, 'OpenConsole.exe')).byteLength).toBeGreaterThan(0);
  });
});
