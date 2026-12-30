import { describe, expect, it, vi } from 'vitest';
import {
  createSelectionAutoCopy,
  terminalClipboardAction,
} from './terminalClipboard';

const keyEvent = (overrides: Partial<{
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}> = {}) => ({
  key: 'v',
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...overrides,
});

describe('terminal clipboard shortcuts', () => {
  it('uses Command+C and native Command+V on macOS', () => {
    expect(terminalClipboardAction(
      keyEvent({ key: 'c', metaKey: true }),
      'MacIntel',
      true,
    )).toBe('copy');
    expect(terminalClipboardAction(
      keyEvent({ key: 'c', metaKey: true }),
      'MacIntel',
      false,
    )).toBe('copy');
    expect(terminalClipboardAction(
      keyEvent({ key: 'v', metaKey: true }),
      'MacIntel',
      false,
    )).toBe('paste');
    expect(terminalClipboardAction(
      keyEvent({ key: 'c', ctrlKey: true }),
      'MacIntel',
      false,
    )).toBeNull();
  });

  it('preserves Ctrl+C interrupt and pastes with Ctrl+V or Ctrl+Shift+V elsewhere', () => {
    expect(terminalClipboardAction(
      keyEvent({ key: 'c', ctrlKey: true }),
      'Win32',
      false,
    )).toBeNull();
    expect(terminalClipboardAction(
      keyEvent({ key: 'c', ctrlKey: true }),
      'Win32',
      true,
    )).toBe('copy');
    expect(terminalClipboardAction(
      keyEvent({ key: 'c', ctrlKey: true, shiftKey: true }),
      'Win32',
      true,
    )).toBe('copy');
    expect(terminalClipboardAction(
      keyEvent({ key: 'v', ctrlKey: true }),
      'Win32',
      false,
    )).toBe('paste');
    expect(terminalClipboardAction(
      keyEvent({ key: 'v', ctrlKey: true }),
      'Linux x86_64',
      false,
    )).toBe('paste');
    expect(terminalClipboardAction(
      keyEvent({ key: 'v', ctrlKey: true, shiftKey: true }),
      'Win32',
      false,
    )).toBe('paste');
    expect(terminalClipboardAction(
      keyEvent({ key: 'v', ctrlKey: true, altKey: true }),
      'Win32',
      false,
    )).toBeNull();
  });
});

describe('selection auto-copy', () => {
  it('copies the completed non-empty selection and leaves the clipboard on deselection', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    const autoCopy = createSelectionAutoCopy(writeText, onError);

    autoCopy.updateSelection('selected terminal text');
    autoCopy.copyPendingSelection();
    autoCopy.updateSelection('');
    autoCopy.copyPendingSelection();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('selected terminal text');
    expect(onError).not.toHaveBeenCalled();
  });

  it('reports clipboard write failures', async () => {
    const error = new Error('clipboard denied');
    const writeText = vi.fn().mockRejectedValue(error);
    const onError = vi.fn();
    const autoCopy = createSelectionAutoCopy(writeText, onError);

    autoCopy.updateSelection('selected text');
    autoCopy.copyPendingSelection();
    await Promise.resolve();

    expect(onError).toHaveBeenCalledWith(error);
  });
});
