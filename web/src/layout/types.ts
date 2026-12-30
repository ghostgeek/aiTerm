export type SplitDirection = 'horizontal' | 'vertical';
export type TerminalProfile = string;
export type DockZone = 'left' | 'right' | 'top' | 'bottom' | 'center';

export interface ShellConfig {
  program: string;
  args: string[];
}

export interface TerminalTab {
  id: string;
  title: string;
  sessionId: string | null;
  cliConversationId: string | null;
  createdAt: number | null;
  cwd: string | null;
  shell: ShellConfig | null;
  profile: TerminalProfile;
  workspaceId: string | null;
  titleCustom?: boolean;
}

export interface PaneLeaf {
  type: 'leaf';
  id: string;
  activeTabId: string | null;
  tabs: TerminalTab[];
}

export interface PaneSplit {
  type: 'split';
  id: string;
  direction: SplitDirection;
  sizes: number[];
  children: PaneNode[];
}

export type PaneNode = PaneLeaf | PaneSplit;

export interface LayoutDocument {
  version: 2;
  activePaneId: string | null;
  root: PaneNode | null;
}

export type PersistedLayout = LayoutDocument;

export const MAX_TERMINALS = 64;
export const MAX_PANES = 16;
export const MAX_LAYOUT_DEPTH = 8;
export const MIN_PANE_WIDTH = 280;
export const MIN_PANE_HEIGHT = 120;
