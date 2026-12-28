import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, normalizeSettings } from './settings';

describe('settings normalization', () => {
  it('falls back to defaults for missing values', () => {
    expect(normalizeSettings(null).settings).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({}).settings).toEqual(DEFAULT_SETTINGS);
  });

  it('clamps numeric values and normalizes enums', () => {
    const { settings } = normalizeSettings({
      fontSize: 200,
      lineHeight: 0.1,
      scrollback: 999_999,
      rendererMode: 'webgl',
      theme: 'neon',
      defaultShell: '  cmd.exe  ',
    });
    expect(settings.fontSize).toBe(32);
    expect(settings.lineHeight).toBe(0.9);
    expect(settings.scrollback).toBe(100_000);
    expect(settings.rendererMode).toBe('auto');
    expect(settings.theme).toBe('dark');
    expect(settings.defaultShell).toBe('cmd.exe');
  });

  it('preserves the system notification preference', () => {
    expect(DEFAULT_SETTINGS.systemNotifications).toBe(true);
    expect(normalizeSettings({ systemNotifications: false }).settings.systemNotifications)
      .toBe(false);
  });
});
