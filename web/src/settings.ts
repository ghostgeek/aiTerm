export type RendererMode = 'auto' | 'dom';
export type TerminalTheme = 'dark' | 'light';

export interface AppSettings {
  defaultShell: string;
  defaultCwd: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  scrollback: number;
  rendererMode: RendererMode;
  cursorBlink: boolean;
  screenReaderMode: boolean;
  theme: TerminalTheme;
  macOptionIsMeta: boolean;
  systemNotifications: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  defaultShell: '',
  defaultCwd: '',
  fontFamily: 'Consolas, "Cascadia Mono", "SF Mono", monospace',
  fontSize: 14,
  lineHeight: 1.2,
  letterSpacing: 0,
  scrollback: 5_000,
  rendererMode: 'auto',
  cursorBlink: true,
  screenReaderMode: false,
  theme: 'dark',
  macOptionIsMeta: true,
  systemNotifications: true,
};

export const TERMINAL_THEMES = {
  dark: {
    background: '#0e1217',
    foreground: '#d7dde5',
    cursor: '#72d5ff',
    cursorAccent: '#0e1217',
    selectionBackground: '#2d4c63',
    black: '#111418',
    red: '#ff7b72',
    green: '#7ee787',
    yellow: '#e3b341',
    blue: '#79c0ff',
    magenta: '#d2a8ff',
    cyan: '#76e4f7',
    white: '#d7dde5',
  },
  light: {
    background: '#f6f8fa',
    foreground: '#24292f',
    cursor: '#0969da',
    cursorAccent: '#f6f8fa',
    selectionBackground: '#b6e3ff',
    black: '#24292f',
    red: '#cf222e',
    green: '#116329',
    yellow: '#9a6700',
    blue: '#0969da',
    magenta: '#8250df',
    cyan: '#1b7c83',
    white: '#6e7781',
  },
} as const;

export function normalizeSettings(value: unknown): { settings: AppSettings; changed: boolean } {
  if (typeof value !== 'object' || value === null) {
    return { settings: DEFAULT_SETTINGS, changed: false };
  }
  const raw = value as Record<string, unknown>;
  const candidate = raw.version === 1 && typeof raw.settings === 'object' && raw.settings !== null
    ? raw.settings as Record<string, unknown>
    : raw;
  const pickString = (key: string, fallback: string, maxLength: number): string => {
    const input = candidate[key];
    return typeof input === 'string' ? input.slice(0, maxLength) : fallback;
  };
  const pickNumber = (key: string, fallback: number, min: number, max: number): number => {
    const input = candidate[key];
    return typeof input === 'number' && Number.isFinite(input)
      ? Math.min(max, Math.max(min, input))
      : fallback;
  };
  const pickBoolean = (key: string, fallback: boolean): boolean => {
    const input = candidate[key];
    return typeof input === 'boolean' ? input : fallback;
  };

  const settings: AppSettings = {
    defaultShell: pickString('defaultShell', DEFAULT_SETTINGS.defaultShell, 500).trim(),
    defaultCwd: pickString('defaultCwd', DEFAULT_SETTINGS.defaultCwd, 1_000).trim(),
    fontFamily: pickString('fontFamily', DEFAULT_SETTINGS.fontFamily, 200).trim()
      || DEFAULT_SETTINGS.fontFamily,
    fontSize: pickNumber('fontSize', DEFAULT_SETTINGS.fontSize, 8, 32),
    lineHeight: pickNumber('lineHeight', DEFAULT_SETTINGS.lineHeight, 0.9, 2),
    letterSpacing: pickNumber('letterSpacing', DEFAULT_SETTINGS.letterSpacing, -1, 2),
    scrollback: Math.round(pickNumber('scrollback', DEFAULT_SETTINGS.scrollback, 0, 100_000)),
    rendererMode: candidate.rendererMode === 'dom' ? 'dom' : 'auto',
    cursorBlink: pickBoolean('cursorBlink', DEFAULT_SETTINGS.cursorBlink),
    screenReaderMode: pickBoolean('screenReaderMode', DEFAULT_SETTINGS.screenReaderMode),
    theme: candidate.theme === 'light' ? 'light' : 'dark',
    macOptionIsMeta: pickBoolean('macOptionIsMeta', DEFAULT_SETTINGS.macOptionIsMeta),
    systemNotifications: pickBoolean(
      'systemNotifications',
      DEFAULT_SETTINGS.systemNotifications,
    ),
  };
  return {
    settings,
    changed: JSON.stringify(settings) !== JSON.stringify(DEFAULT_SETTINGS),
  };
}

export function serializeSettings(settings: AppSettings): {
  version: 1;
  settings: AppSettings;
} {
  return { version: 1, settings };
}
