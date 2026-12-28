import { describe, expect, it } from 'vitest';
import { shellLaunchArgs } from '../src/shell.js';

describe('shellLaunchArgs', () => {
  it('starts macOS zsh as a login shell', () => {
    expect(shellLaunchArgs('/bin/zsh', [], 'darwin')).toEqual(['-l']);
    expect(shellLaunchArgs('/opt/homebrew/bin/zsh', ['-i'], 'darwin')).toEqual(['-l', '-i']);
  });

  it('does not duplicate login mode', () => {
    expect(shellLaunchArgs('/bin/zsh', ['-l'], 'darwin')).toEqual(['-l']);
    expect(shellLaunchArgs('/bin/zsh', ['--login'], 'darwin')).toEqual(['--login']);
  });

  it('leaves other shells and platforms unchanged', () => {
    expect(shellLaunchArgs('/bin/bash', [], 'darwin')).toEqual([]);
    expect(shellLaunchArgs('/bin/zsh', [], 'linux')).toEqual([]);
    expect(shellLaunchArgs('C:\\Windows\\System32\\cmd.exe', [], 'win32')).toEqual([]);
  });
});
