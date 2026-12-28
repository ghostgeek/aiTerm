import { describe, expect, it } from 'vitest';
import {
  isMacPlatform,
  matchesGlobalShortcut,
  splitModifierLabel,
} from './keyboardShortcuts';

const keyEvent = (overrides: Partial<{
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}> = {}) => ({
  key: 't',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...overrides,
});

describe('platform keyboard shortcuts', () => {
  it('uses Command shortcuts on macOS', () => {
    expect(matchesGlobalShortcut(
      keyEvent({ metaKey: true }),
      't',
      'MacIntel',
    )).toBe(true);
    expect(matchesGlobalShortcut(
      keyEvent({ ctrlKey: true, shiftKey: true }),
      't',
      'MacIntel',
    )).toBe(false);
    expect(matchesGlobalShortcut(
      keyEvent({ metaKey: true, shiftKey: true }),
      't',
      'MacIntel',
    )).toBe(false);
  });

  it('preserves Ctrl+Shift shortcuts on other platforms', () => {
    expect(matchesGlobalShortcut(
      keyEvent({ ctrlKey: true, shiftKey: true }),
      't',
      'Win32',
    )).toBe(true);
    expect(matchesGlobalShortcut(
      keyEvent({ ctrlKey: true }),
      't',
      'Win32',
    )).toBe(false);
    expect(matchesGlobalShortcut(
      keyEvent({ metaKey: true, shiftKey: true }),
      't',
      'Win32',
    )).toBe(false);
  });

  it('recognizes Apple platforms and labels the split modifier correctly', () => {
    expect(isMacPlatform('MacIntel')).toBe(true);
    expect(isMacPlatform('iPad')).toBe(true);
    expect(isMacPlatform('Linux x86_64')).toBe(false);
    expect(splitModifierLabel('MacIntel')).toBe('Option');
    expect(splitModifierLabel('Win32')).toBe('Alt');
  });
});
