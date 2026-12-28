export interface ShortcutKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export function isMacPlatform(platform: string | null | undefined): boolean {
  return /Mac|iPhone|iPad|iPod/i.test(platform ?? '');
}

export function matchesGlobalShortcut(
  event: ShortcutKeyEvent,
  key: string,
  platform: string | null | undefined,
): boolean {
  if (event.key.toLowerCase() !== key.toLowerCase() || event.altKey) {
    return false;
  }
  if (isMacPlatform(platform)) {
    return event.metaKey && !event.ctrlKey && !event.shiftKey;
  }
  return event.ctrlKey && !event.metaKey && event.shiftKey;
}

export function splitModifierLabel(platform: string | null | undefined): string {
  return isMacPlatform(platform) ? 'Option' : 'Alt';
}
