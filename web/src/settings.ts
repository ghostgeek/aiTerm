export type RendererMode = 'auto' | 'dom';
export type TerminalTheme = 'dark' | 'light';

export interface AppSettings {
  systemNotifications: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  systemNotifications: true,
};

export const TERMINAL_DEFAULTS = {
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
} as const satisfies {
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
  const settings: AppSettings = {
    systemNotifications: typeof candidate.systemNotifications === 'boolean'
      ? candidate.systemNotifications
      : DEFAULT_SETTINGS.systemNotifications,
  };
  return {
    settings,
    changed: JSON.stringify(value) !== JSON.stringify(serializeSettings(settings)),
  };
}

export function serializeSettings(settings: AppSettings): {
  version: 1;
  settings: AppSettings;
} {
  return { version: 1, settings };
}
