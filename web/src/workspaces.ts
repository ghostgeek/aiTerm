import {
  cloneLayoutDocument,
  listTabs,
  parseLayoutDocument,
  updateTab,
} from './layout/tree';
import { MAX_TERMINALS, type LayoutDocument, type TerminalTab } from './layout/types';

export interface Workspace {
  id: string;
  name: string;
  directory: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspacesDocument {
  version: 2;
  activeWorkspaceId: string | null;
  workspaces: Workspace[];
  savedLayout: LayoutDocument | null;
}

export const MAX_WORKSPACES = 64;

export function createWorkspace(
  id: string,
  name: string,
  directory: string | null,
  now = new Date().toISOString(),
): Workspace {
  return {
    id,
    name: name.trim().slice(0, 100) || '未命名工作区',
    directory: normalizeDirectory(directory),
    createdAt: now,
    updatedAt: now,
  };
}

export function workspaceTerminalCount(
  layout: LayoutDocument | null,
  workspaceId: string,
): number {
  if (!layout) {
    return 0;
  }
  return listTabs(layout.root).filter(({ tab }) => tab.workspaceId === workspaceId).length;
}

export function assignWorkspaceToLayout(
  layout: LayoutDocument,
  workspaceId: string,
): LayoutDocument {
  const cloned = cloneLayoutDocument(layout);
  let root = cloned.root;
  for (const { tab } of listTabs(root)) {
    root = updateTab(root, tab.id, (current) => ({
      ...current,
      workspaceId,
    }));
  }
  return { ...cloned, root };
}

export function detachWorkspaceFromLayout(
  layout: LayoutDocument,
  workspaceId: string,
): LayoutDocument {
  let root = layout.root;
  for (const { tab } of listTabs(root)) {
    if (tab.workspaceId !== workspaceId) {
      continue;
    }
    root = updateTab(root, tab.id, (current) => ({
      ...current,
      workspaceId: null,
    }));
  }
  return { ...layout, root };
}

export function parseWorkspacesDocument(value: unknown): WorkspacesDocument | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (
    (candidate.version !== 1 && candidate.version !== 2)
    || !Array.isArray(candidate.workspaces)
  ) {
    return null;
  }
  if (candidate.workspaces.length > MAX_WORKSPACES) {
    return null;
  }

  const ids = new Set<string>();
  const workspaces: Workspace[] = [];
  const legacySnapshots: Array<{ workspaceId: string; layout: LayoutDocument }> = [];
  for (let index = 0; index < candidate.workspaces.length; index += 1) {
    const raw = candidate.workspaces[index];
    if (typeof raw !== 'object' || raw === null) {
      return null;
    }
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 128
      ? item.id
      : null;
    if (!id || ids.has(id)) {
      return null;
    }
    ids.add(id);

    if (candidate.version === 1 && item.savedLayout !== null && item.savedLayout !== undefined) {
      const savedLayout = parseLayoutDocument(item.savedLayout);
      if (!savedLayout) {
        return null;
      }
      legacySnapshots.push({ workspaceId: id, layout: savedLayout });
    }

    const fallbackTime = new Date(0).toISOString();
    workspaces.push({
      id,
      name: typeof item.name === 'string' && item.name.trim().length > 0
        ? item.name.trim().slice(0, 100)
        : `工作区 ${index + 1}`,
      directory: normalizeDirectory(
        typeof item.directory === 'string' ? item.directory : null,
      ),
      createdAt: typeof item.createdAt === 'string' && item.createdAt.length <= 64
        ? item.createdAt
        : fallbackTime,
      updatedAt: typeof item.updatedAt === 'string' && item.updatedAt.length <= 64
        ? item.updatedAt
        : fallbackTime,
    });
  }

  const requestedActive = typeof candidate.activeWorkspaceId === 'string'
    ? candidate.activeWorkspaceId
    : null;
  const activeWorkspaceId = requestedActive && ids.has(requestedActive)
    ? requestedActive
    : workspaces[0]?.id ?? null;

  let savedLayout: LayoutDocument | null;
  if (candidate.version === 1) {
    savedLayout = mergeWorkspaceSnapshots(legacySnapshots);
  } else if (candidate.savedLayout === null || candidate.savedLayout === undefined) {
    savedLayout = null;
  } else {
    const parsed = parseLayoutDocument(candidate.savedLayout);
    if (!parsed) {
      return null;
    }
    savedLayout = normalizeWorkspaceIds(parsed, ids);
  }

  return {
    version: 2,
    activeWorkspaceId,
    workspaces,
    savedLayout,
  };
}

export function serializeWorkspacesDocument(
  workspaces: Workspace[],
  activeWorkspaceId: string | null,
  savedLayout: LayoutDocument | null,
): WorkspacesDocument {
  const knownIds = new Set(workspaces.map((workspace) => workspace.id));
  return {
    version: 2,
    activeWorkspaceId: activeWorkspaceId && knownIds.has(activeWorkspaceId)
      ? activeWorkspaceId
      : workspaces[0]?.id ?? null,
    workspaces: workspaces.map((workspace) => ({
      ...workspace,
    })),
    savedLayout: savedLayout ? cloneLayoutDocument(savedLayout) : null,
  };
}

function mergeWorkspaceSnapshots(
  entries: Array<{ workspaceId: string; layout: LayoutDocument }>,
): LayoutDocument | null {
  const tabs: TerminalTab[] = [];
  for (const entry of entries) {
    for (const { tab } of listTabs(entry.layout.root)) {
      if (tabs.length >= MAX_TERMINALS) {
        break;
      }
      tabs.push({
        ...tab,
        id: `migrated-tab-${tabs.length + 1}`,
        sessionId: null,
        shell: tab.shell
          ? { program: tab.shell.program, args: [...tab.shell.args] }
          : null,
        workspaceId: entry.workspaceId,
      });
    }
    if (tabs.length >= MAX_TERMINALS) {
      break;
    }
  }
  const firstTab = tabs[0];
  if (!firstTab) {
    return null;
  }
  const paneId = 'migrated-pane-1';
  return {
    version: 2,
    activePaneId: paneId,
    root: {
      type: 'leaf',
      id: paneId,
      activeTabId: firstTab.id,
      tabs,
    },
  };
}

function normalizeWorkspaceIds(
  layout: LayoutDocument,
  workspaceIds: Set<string>,
): LayoutDocument {
  let root = layout.root;
  for (const { tab } of listTabs(root)) {
    if (!tab.workspaceId || workspaceIds.has(tab.workspaceId)) {
      continue;
    }
    root = updateTab(root, tab.id, (current) => ({
      ...current,
      workspaceId: null,
    }));
  }
  return { ...layout, root };
}

function normalizeDirectory(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 4_096 || trimmed.includes('\0')) {
    return null;
  }
  return trimmed;
}
