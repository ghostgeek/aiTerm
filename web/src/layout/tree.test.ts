import { describe, expect, it } from 'vitest';
import { computeLayoutGeometry } from './geometry';
import {
  activateTabInPane,
  addTab,
  adjustAdjacentSizes,
  cloneLayoutDocument,
  countPanes,
  countTerminals,
  createEmptyLayout,
  createTerminalTab,
  dockTab,
  findTab,
  getTreeDepth,
  listPanes,
  listTabs,
  moveTabToPane,
  normalizeSizes,
  parseLayoutDocument,
  parseLegacyLayoutDocument,
  removeTab,
  updateTab,
  updateSplitSizes,
} from './tree';
import type { PaneNode, PaneSplit } from './types';

function createIds(prefix: string): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `${prefix}-${next}`;
  };
}

function tab(id: string, title = id) {
  return createTerminalTab({ id, title });
}

function twoPaneLayout(): PaneNode {
  return {
    type: 'split',
    id: 'split-root',
    direction: 'horizontal',
    sizes: [50, 50],
    children: [
      { type: 'leaf', id: 'pane-1', activeTabId: 'tab-1', tabs: [tab('tab-1')] },
      { type: 'leaf', id: 'pane-2', activeTabId: 'tab-2', tabs: [tab('tab-2')] },
    ],
  };
}

describe('layout size helpers', () => {
  it('normalizes sizes to 100 and respects the lower bound', () => {
    const sizes = normalizeSizes([100, 1, 1]);
    expect(sizes).toHaveLength(3);
    expect(sizes.every((size) => size >= 5)).toBe(true);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(100, 3);
  });

  it('clamps an adjacent divider move without changing the pair total', () => {
    const next = adjustAdjacentSizes([50, 50], 0, 80);
    expect(next[0]).toBeLessThan(100);
    expect(next[1]).toBeGreaterThanOrEqual(5);
    expect((next[0] ?? 0) + (next[1] ?? 0)).toBeCloseTo(100, 3);
  });
});

describe('tab and pane tree operations', () => {
  it('adds new terminals as tabs in the active pane', () => {
    const first = addTab(null, null, tab('tab-1', '终端 1'), createIds('pane'));
    expect(first.ok).toBe(true);
    expect(countPanes(first.root)).toBe(1);
    expect(countTerminals(first.root)).toBe(1);

    const second = addTab(first.root, first.paneId, tab('tab-2', '终端 2'), createIds('pane'));
    expect(second.ok).toBe(true);
    expect(countPanes(second.root)).toBe(1);
    expect(countTerminals(second.root)).toBe(2);
    expect(listPanes(second.root)[0]?.activeTabId).toBe('tab-2');
  });

  it('keeps workspace sources when tabs from different workspaces share or split panes', () => {
    const first = addTab(
      null,
      null,
      createTerminalTab({ id: 'tab-a', workspaceId: 'workspace-a' }),
      createIds('pane'),
    );
    const second = addTab(
      first.root,
      first.paneId,
      createTerminalTab({ id: 'tab-b', workspaceId: 'workspace-b' }),
      createIds('pane'),
    );
    expect(countPanes(second.root)).toBe(1);
    expect(listTabs(second.root).map(({ tab: current }) => current.workspaceId)).toEqual([
      'workspace-a',
      'workspace-b',
    ]);

    const split = dockTab(
      second.root,
      'tab-b',
      first.paneId!,
      'right',
      createIds('new-pane'),
      createIds('split'),
    );
    const merged = moveTabToPane(split.root, 'tab-b', first.paneId!);
    expect(merged.ok).toBe(true);
    expect(countPanes(merged.root)).toBe(1);
    expect(listTabs(merged.root).map(({ tab: current }) => current.workspaceId)).toEqual([
      'workspace-a',
      'workspace-b',
    ]);
  });

  it('activates and renames a tab without changing its identity', () => {
    const first = addTab(null, null, tab('tab-1'), createIds('pane'));
    const second = addTab(first.root, first.paneId, tab('tab-2'), createIds('pane'));
    const activated = activateTabInPane(second.root, first.paneId!, 'tab-1');
    expect(listPanes(activated)[0]?.activeTabId).toBe('tab-1');
    const renamed = updateTab(activated, 'tab-1', (current) => ({
      ...current,
      title: '构建终端',
      titleCustom: true,
    }));
    expect(findTab(renamed, 'tab-1')?.tab.title).toBe('构建终端');
    expect(findTab(renamed, 'tab-2')?.tab.title).toBe('tab-2');
  });

  it('closes the active tab, collapses an empty pane, and selects a neighbor', () => {
    const root = twoPaneLayout();
    const closed = removeTab(root, 'tab-1');
    expect(closed.removed).toBe(true);
    expect(countPanes(closed.root)).toBe(1);
    expect(closed.activePaneId).toBe('pane-2');
    expect(listTabs(closed.root).map(({ tab: current }) => current.id)).toEqual(['tab-2']);

    const empty = removeTab(closed.root, 'tab-2');
    expect(empty.root).toBeNull();
    expect(empty.activePaneId).toBeNull();
  });

  it('moves a tab into another pane and collapses the emptied source pane', () => {
    const root = twoPaneLayout();
    const moved = moveTabToPane(root, 'tab-1', 'pane-2');
    expect(moved.ok).toBe(true);
    expect(countPanes(moved.root)).toBe(1);
    expect(listTabs(moved.root).map(({ tab: current }) => current.id)).toEqual(['tab-2', 'tab-1']);
    expect(listPanes(moved.root)[0]?.activeTabId).toBe('tab-1');
  });

  it('reorders tabs inside the same pane', () => {
    const first = addTab(null, null, tab('tab-1'), createIds('pane'));
    const second = addTab(first.root, first.paneId, tab('tab-2'), createIds('pane'));
    const third = addTab(second.root, first.paneId, tab('tab-3'), createIds('pane'));
    const reordered = moveTabToPane(third.root, 'tab-3', first.paneId!, 0);
    expect(reordered.ok).toBe(true);
    expect(listTabs(reordered.root).map(({ tab: current }) => current.id)).toEqual([
      'tab-3',
      'tab-1',
      'tab-2',
    ]);
  });

  it('drags a tab to the right edge to create a horizontal split', () => {
    const first = addTab(null, null, tab('tab-1'), createIds('pane'));
    const second = addTab(first.root, first.paneId, tab('tab-2'), createIds('pane'));
    const docked = dockTab(
      second.root,
      'tab-2',
      first.paneId!,
      'right',
      createIds('new-pane'),
      createIds('split'),
    );
    expect(docked.ok).toBe(true);
    const root = docked.root as PaneSplit;
    expect(root.direction).toBe('horizontal');
    expect(listPanes(root).map((pane) => pane.tabs[0]?.id)).toEqual(['tab-1', 'tab-2']);
    expect(root.sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(100, 3);
  });

  it('drags a tab to the top edge to create a vertical split before the target', () => {
    const root = twoPaneLayout();
    const docked = dockTab(
      root,
      'tab-1',
      'pane-2',
      'top',
      createIds('new-pane'),
      createIds('split'),
    );
    expect(docked.ok).toBe(true);
    const vertical = docked.root as PaneSplit;
    expect(vertical.direction).toBe('vertical');
    const target = listPanes(vertical).find((pane) => pane.id === 'pane-2');
    expect(target?.tabs[0]?.id).toBe('tab-2');
    const order = listPanes(vertical).map((pane) => pane.tabs[0]?.id);
    expect(order.indexOf('tab-1')).toBeLessThan(order.indexOf('tab-2'));
  });

  it('rejects dragging the only tab of a pane onto its own edge', () => {
    const first = addTab(null, null, tab('tab-1'), createIds('pane'));
    const docked = dockTab(
      first.root,
      'tab-1',
      first.paneId!,
      'left',
      createIds('new-pane'),
      createIds('split'),
    );
    expect(docked.ok).toBe(false);
    expect(docked.root).toBe(first.root);
  });

  it('updates split sizes only when the shape matches', () => {
    const root = twoPaneLayout() as PaneSplit;
    const updated = updateSplitSizes(root, root.id, [30, 70]) as PaneSplit;
    expect(updated.sizes[0]).toBeCloseTo(30, 3);
    expect(updated.sizes[1]).toBeCloseTo(70, 3);
    expect(updateSplitSizes(updated, root.id, [60])).toBe(updated);
  });
});

describe('layout validation, migration, and geometry', () => {
  it('accepts an empty v2 layout', () => {
    expect(parseLayoutDocument({ version: 2, activePaneId: null, root: null })).toEqual(
      createEmptyLayout(),
    );
  });

  it('accepts a tabbed v2 document and drops transient session ids', () => {
    const document = parseLayoutDocument({
      version: 2,
      activePaneId: 'pane-a',
      root: {
        type: 'split',
        id: 'split-a',
        direction: 'horizontal',
        sizes: [40, 60],
        children: [
          {
            type: 'leaf',
            id: 'pane-a',
            activeTabId: 'tab-a',
            tabs: [
              {
                id: 'tab-a',
                title: '终端 A',
                sessionId: 'must-not-survive',
                cwd: '/tmp',
                shell: null,
                profile: 'claude',
              },
            ],
          },
          {
            type: 'leaf',
            id: 'pane-b',
            activeTabId: 'tab-b',
            tabs: [
              {
                id: 'tab-b',
                title: 'Codex',
                sessionId: 'also-drop',
                cwd: null,
                shell: { program: 'bash', args: ['-l'] },
                profile: 'codex',
              },
            ],
          },
        ],
      },
    });
    expect(document).not.toBeNull();
    expect(listTabs(document!.root)[0]?.tab.sessionId).toBeNull();
    expect(listTabs(document!.root)[0]?.tab.profile).toBe('claude');
    expect((document!.root as PaneSplit).sizes.reduce((sum, size) => sum + size, 0)).toBeCloseTo(100);
  });

  it('persists only safe CLI conversation ids across layout clones', () => {
    const document = parseLayoutDocument({
      version: 2,
      activePaneId: 'pane-a',
      root: {
        type: 'leaf',
        id: 'pane-a',
        activeTabId: 'tab-a',
        tabs: [
          {
            id: 'tab-a',
            title: '恢复 Claude',
            sessionId: 'pty-session',
            cliConversationId: 'claude-session-1',
            cwd: '/tmp',
            shell: null,
            profile: 'claude',
          },
          {
            id: 'tab-b',
            title: '非法恢复',
            sessionId: null,
            cliConversationId: '../escape',
            cwd: '/tmp',
            shell: null,
            profile: 'codex',
          },
        ],
      },
    });

    expect(document).not.toBeNull();
    const tabs = listTabs(document!.root).map(({ tab }) => tab);
    expect(tabs[0]?.cliConversationId).toBe('claude-session-1');
    expect(tabs[0]?.sessionId).toBeNull();
    expect(tabs[1]?.cliConversationId).toBeNull();
    expect(createTerminalTab({
      id: 'tab-c',
      profile: 'opencode',
      cliConversationId: 'ses_abc123',
    }).cliConversationId).toBe('ses_abc123');
    const cloned = cloneLayoutDocument(document!);
    const clonedTabs = listTabs(cloned.root).map(({ tab }) => tab);
    expect(clonedTabs[0]?.cliConversationId).toBe('claude-session-1');
    expect(clonedTabs[0]?.sessionId).toBeNull();
  });

  it('persists tab creation time and rejects invalid values', () => {
    expect(createTerminalTab({ id: 'tab-new' }).createdAt).toBeGreaterThan(0);
    expect(createTerminalTab({
      id: 'tab-fixed',
      profile: 'qoder',
      createdAt: 1_700_000_000_000,
    }).createdAt).toBe(1_700_000_000_000);
    const document = parseLayoutDocument({
      version: 2,
      activePaneId: 'pane-a',
      root: {
        type: 'leaf',
        id: 'pane-a',
        activeTabId: 'tab-a',
        tabs: [
          {
            id: 'tab-a',
            title: 'Qoder',
            sessionId: null,
            cliConversationId: null,
            createdAt: 1_700_000_000_000,
            cwd: '/tmp',
            shell: null,
            profile: 'qoder',
          },
          {
            id: 'tab-b',
            title: 'OpenCode',
            sessionId: null,
            cliConversationId: null,
            createdAt: 'invalid',
            cwd: '/tmp',
            shell: null,
            profile: 'opencode',
          },
        ],
      },
    });

    expect(document).not.toBeNull();
    const tabs = listTabs(document!.root).map(({ tab }) => tab);
    expect(tabs[0]?.createdAt).toBe(1_700_000_000_000);
    expect(tabs[1]?.createdAt).toBeNull();
    expect(listTabs(cloneLayoutDocument(document!).root)[0]?.tab.createdAt)
      .toBe(1_700_000_000_000);
  });

  it('rejects duplicate ids, empty panes, and invalid sizes', () => {
    expect(parseLayoutDocument({
      version: 2,
      root: {
        type: 'split',
        id: 'split-a',
        direction: 'horizontal',
        sizes: [50],
        children: [{
          type: 'leaf',
          id: 'pane-a',
          activeTabId: 'tab-a',
          tabs: [tab('tab-a')],
        }],
      },
    })).toBeNull();

    expect(parseLayoutDocument({
      version: 2,
      root: {
        type: 'split',
        id: 'split-a',
        direction: 'horizontal',
        sizes: [50, 50],
        children: [
          {
            type: 'leaf',
            id: 'pane-a',
            activeTabId: 'dup',
            tabs: [tab('dup')],
          },
          {
            type: 'leaf',
            id: 'pane-b',
            activeTabId: 'dup',
            tabs: [tab('dup')],
          },
        ],
      },
    })).toBeNull();

    expect(parseLayoutDocument({
      version: 2,
      root: {
        type: 'leaf',
        id: 'pane-a',
        activeTabId: null,
        tabs: [],
      },
    })).toBeNull();
  });

  it('migrates legacy single-terminal leaves into tabbed panes', () => {
    const migrated = parseLegacyLayoutDocument({
      version: 1,
      activeLeafId: 'leaf-b',
      root: {
        type: 'split',
        id: 'split-a',
        direction: 'horizontal',
        sizes: [50, 50],
        children: [
          {
            type: 'leaf',
            id: 'leaf-a',
            title: '终端 A',
            cwd: null,
            shell: null,
          },
          {
            type: 'leaf',
            id: 'leaf-b',
            title: '终端 B',
            cwd: '/tmp',
            shell: { program: 'bash', args: ['-l'] },
          },
        ],
      },
    });
    expect(migrated).not.toBeNull();
    expect(migrated?.version).toBe(2);
    expect(migrated?.activePaneId).toBe('leaf-b');
    expect(listTabs(migrated?.root).map(({ tab: current }) => current.title)).toEqual([
      '终端 A',
      '终端 B',
    ]);
  });

  it('computes pane bounds, splitter positions, and minimum canvas size', () => {
    const root: PaneNode = {
      type: 'split',
      id: 'split-vertical',
      direction: 'vertical',
      sizes: [50, 50],
      children: [
        {
          type: 'split',
          id: 'split-top',
          direction: 'horizontal',
          sizes: [50, 50],
          children: [
            { type: 'leaf', id: 'pane-1', activeTabId: 'tab-1', tabs: [tab('tab-1')] },
            { type: 'leaf', id: 'pane-2', activeTabId: 'tab-2', tabs: [tab('tab-2')] },
          ],
        },
        {
          type: 'split',
          id: 'split-bottom',
          direction: 'horizontal',
          sizes: [50, 50],
          children: [
            { type: 'leaf', id: 'pane-3', activeTabId: 'tab-3', tabs: [tab('tab-3')] },
            { type: 'leaf', id: 'pane-4', activeTabId: 'tab-4', tabs: [tab('tab-4')] },
          ],
        },
      ],
    };
    const geometry = computeLayoutGeometry(root);
    expect(geometry.panes).toHaveLength(4);
    expect(geometry.splitters).toHaveLength(3);
    expect(geometry.requiredWidth).toBeCloseTo(560, 3);
    expect(geometry.requiredHeight).toBeCloseTo(240, 3);
    const bottomRight = geometry.panes.find((pane) => pane.paneId === 'pane-4');
    expect(bottomRight?.rect.x).toBeCloseTo(0.5, 3);
    expect(bottomRight?.rect.y).toBeCloseTo(0.5, 3);
    expect(getTreeDepth(root)).toBe(3);
  });
});
