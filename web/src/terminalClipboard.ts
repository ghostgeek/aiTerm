import { isMacPlatform } from './keyboardShortcuts';

export interface TerminalClipboardKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export type TerminalClipboardAction = 'copy' | 'paste';

export function terminalClipboardAction(
  event: TerminalClipboardKeyEvent,
  platform: string | null | undefined,
  hasSelection: boolean,
): TerminalClipboardAction | null {
  const key = event.key.toLowerCase();
  if (event.altKey) {
    return null;
  }

  if (isMacPlatform(platform)) {
    if (!event.metaKey || event.ctrlKey) {
      return null;
    }
    if (key === 'c') {
      return 'copy';
    }
    return key === 'v' ? 'paste' : null;
  }

  if (!event.ctrlKey || event.metaKey) {
    return null;
  }
  if (key === 'c' && (event.shiftKey || hasSelection)) {
    return 'copy';
  }
  return key === 'v' && event.shiftKey ? 'paste' : null;
}

export interface SelectionAutoCopy {
  updateSelection: (selection: string) => void;
  copyPendingSelection: () => void;
}

export function createSelectionAutoCopy(
  writeText: (text: string) => Promise<void>,
  onError: (error: unknown) => void,
): SelectionAutoCopy {
  let pendingSelection: string | null = null;

  return {
    updateSelection(selection) {
      pendingSelection = selection || null;
    },
    copyPendingSelection() {
      const selection = pendingSelection;
      pendingSelection = null;
      if (!selection) {
        return;
      }
      try {
        void writeText(selection).catch(onError);
      } catch (error) {
        onError(error);
      }
    },
  };
}
