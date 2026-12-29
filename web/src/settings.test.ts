import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  serializeSettings,
  TERMINAL_DEFAULTS,
} from './settings';

describe('settings normalization', () => {
  it('falls back to defaults for missing values', () => {
    expect(normalizeSettings(null).settings).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({}).settings).toEqual(DEFAULT_SETTINGS);
  });

  it('ignores retired terminal preferences and preserves notifications', () => {
    const result = normalizeSettings({
      version: 1,
      settings: {
        defaultShell: 'pwsh.exe',
        defaultCwd: 'C:\\work',
        fontSize: 200,
        theme: 'light',
        systemNotifications: false,
      },
    });
    expect(result.settings).toEqual({ systemNotifications: false });
    expect(result.changed).toBe(true);
  });

  it('preserves the system notification preference', () => {
    expect(DEFAULT_SETTINGS.systemNotifications).toBe(true);
    expect(normalizeSettings({ systemNotifications: false }).settings.systemNotifications)
      .toBe(false);
    expect(normalizeSettings(serializeSettings({ systemNotifications: false })).changed)
      .toBe(false);
  });

  it('keeps terminal behavior at fixed application defaults', () => {
    expect(TERMINAL_DEFAULTS).toMatchObject({
      fontSize: 14,
      lineHeight: 1.2,
      scrollback: 5_000,
      rendererMode: 'auto',
      theme: 'dark',
      cursorBlink: true,
      screenReaderMode: false,
      macOptionIsMeta: true,
    });
  });
});
