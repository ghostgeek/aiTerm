import { describe, expect, it } from 'vitest';
import { createTerminalTab, listTabs } from './layout/tree';
import type { LayoutDocument, TerminalTab } from './layout/types';
import {
  assignWorkspaceToLayout,
  createWorkspace,
  detachWorkspaceFromLayout,
  parseWorkspacesDocument,
  serializeWorkspacesDocument,
  workspaceTerminalCount,
} from './workspaces';

function tab(
  id: string,
  workspaceId: string | null,
  overrides: Partial<TerminalTab> = {},
): TerminalTab {
  return {
    ...createTerminalTab({ id, title: id, workspaceId }),
    ...overrides,
  };
}

function layoutOf(...tabs: TerminalTab[]): LayoutDocument {
  return {
    version: 2,
    activePaneId: 'pane-1',
    root: {
      type: 'leaf',
      id: 'pane-1',
      activeTabId: tabs[0]?.id ?? null,
      tabs,
    },
  };
}

describe('workspace documents', () => {
  it('allows an explicitly empty v2 workspace list', () => {
    expect(parseWorkspacesDocument({
      version: 2,
      activeWorkspaceId: null,
      workspaces: [],
      savedLayout: null,
    })).toEqual({
      version: 2,
      activeWorkspaceId: null,
      workspaces: [],
      savedLayout: null,
    });
  });

  it('parses the global snapshot, keeps workspace sources, and strips session ids', () => {
    const document = parseWorkspacesDocument({
      version: 2,
      activeWorkspaceId: 'workspace-b',
      workspaces: [
        {
          id: 'workspace-a',
          name: '前端',
          directory: 'C:\\src\\frontend',
          createdAt: '2026-12-25T00:00:00.000Z',
          updatedAt: '2026-12-25T00:00:00.000Z',
        },
        {
          id: 'workspace-b',
          name: '后端',
          directory: 'C:\\src\\backend',
          createdAt: '2026-12-25T00:00:00.000Z',
          updatedAt: '2026-12-25T00:00:00.000Z',
        },
      ],
      savedLayout: layoutOf(
        tab('tab-a', 'workspace-a', { sessionId: 'must-not-survive' }),
        tab('tab-b', 'workspace-b', { profile: 'claude', sessionId: 'also-drop' }),
      ),
    });

    expect(document?.version).toBe(2);
    expect(document?.activeWorkspaceId).toBe('workspace-b');
    expect('savedLayout' in (document?.workspaces[0] ?? {})).toBe(false);
    const tabs = listTabs(document?.savedLayout?.root);
    expect(tabs.map(({ tab: current }) => current.workspaceId)).toEqual([
      'workspace-a',
      'workspace-b',
    ]);
    expect(tabs.map(({ tab: current }) => current.sessionId)).toEqual([null, null]);
    expect(tabs[1]?.tab.profile).toBe('claude');
  });

  it('merges v1 per-workspace snapshots into one collision-free global layout', () => {
    const document = parseWorkspacesDocument({
      version: 1,
      activeWorkspaceId: 'workspace-b',
      workspaces: [
        {
          id: 'workspace-a',
          name: '前端',
          directory: 'C:\\src\\frontend',
          savedLayout: layoutOf(tab('shared-tab', null, { sessionId: 'runtime-a' })),
        },
        {
          id: 'workspace-b',
          name: '后端',
          directory: 'C:\\src\\backend',
          savedLayout: layoutOf(
            tab('shared-tab', null, { profile: 'codex', sessionId: 'runtime-b' }),
            tab('tab-2', null, { profile: 'claude' }),
          ),
        },
      ],
    });

    expect(document?.version).toBe(2);
    const tabs = listTabs(document?.savedLayout?.root);
    expect(tabs).toHaveLength(3);
    expect(new Set(tabs.map(({ tab: current }) => current.id)).size).toBe(3);
    expect(tabs.map(({ tab: current }) => current.workspaceId)).toEqual([
      'workspace-a',
      'workspace-b',
      'workspace-b',
    ]);
    expect(tabs.every(({ tab: current }) => current.sessionId === null)).toBe(true);
    expect(tabs.map(({ tab: current }) => current.profile)).toEqual([
      'shell',
      'codex',
      'claude',
    ]);
  });

  it('normalizes unknown workspace sources to ungrouped', () => {
    const document = parseWorkspacesDocument({
      version: 2,
      workspaces: [{
        id: 'workspace-a',
        name: 'A',
      }],
      savedLayout: layoutOf(
        tab('tab-a', 'workspace-a'),
        tab('tab-missing', 'deleted-workspace'),
      ),
    });
    expect(listTabs(document?.savedLayout?.root).map(({ tab: current }) => current.workspaceId))
      .toEqual(['workspace-a', null]);
  });

  it('rejects duplicate workspace ids and unknown document versions', () => {
    expect(parseWorkspacesDocument({
      version: 2,
      workspaces: [{
        id: 'duplicate',
        name: 'A',
      }, {
        id: 'duplicate',
        name: 'B',
      }],
    })).toBeNull();
    expect(parseWorkspacesDocument({
      version: 3,
      workspaces: [],
      savedLayout: null,
    })).toBeNull();
  });

  it('serializes one global snapshot without runtime session ids', () => {
    const workspace = createWorkspace(
      'workspace-a',
      '工作区',
      'C:\\work',
      '2026-12-25T00:00:00.000Z',
    );
    const serialized = serializeWorkspacesDocument(
      [workspace],
      'workspace-a',
      layoutOf(tab('tab-a', 'workspace-a', { sessionId: 'runtime-session' })),
    );
    const forced = JSON.parse(JSON.stringify(serialized)) as typeof serialized;
    const savedTab = listTabs(forced.savedLayout?.root)[0]?.tab;
    expect(forced.version).toBe(2);
    expect('savedLayout' in (forced.workspaces[0] ?? {})).toBe(false);
    expect(savedTab?.sessionId).toBeNull();
    expect(savedTab?.workspaceId).toBe('workspace-a');
  });

  it('counts and detaches sessions by source workspace', () => {
    const layout = layoutOf(
      tab('tab-a', 'workspace-a'),
      tab('tab-b', 'workspace-b'),
      tab('tab-c', 'workspace-a'),
    );
    expect(workspaceTerminalCount(layout, 'workspace-a')).toBe(2);
    expect(workspaceTerminalCount(layout, 'workspace-b')).toBe(1);

    const detached = detachWorkspaceFromLayout(layout, 'workspace-a');
    expect(listTabs(detached.root).map(({ tab: current }) => current.workspaceId)).toEqual([
      null,
      'workspace-b',
      null,
    ]);

    const assigned = assignWorkspaceToLayout(layout, 'workspace-b');
    expect(listTabs(assigned.root).every(({ tab: current }) => (
      current.workspaceId === 'workspace-b'
    ))).toBe(true);
  });
});
