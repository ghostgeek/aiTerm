import { describe, expect, it } from 'vitest';
import { countTerminals, listTabs, parseLayoutDocument } from './tree';
import { prepareStartupLayout } from './startup';

function snapshotWithTabs(sessionIds: string[]) {
  return parseLayoutDocument({
    version: 2,
    activePaneId: 'pane-b',
    root: {
      type: 'split',
      id: 'split-1',
      direction: 'horizontal',
      sizes: [1, 1],
      children: [
        {
          type: 'leaf',
          id: 'pane-a',
          activeTabId: 'tab-1',
          tabs: [
            {
              id: 'tab-1',
              title: 'Claude',
              sessionId: sessionIds[0],
              cliConversationId: 'conversation-1',
              cwd: 'C:\\work\\a',
              shell: null,
              profile: 'claude',
              workspaceId: 'workspace-a',
              titleCustom: false,
            },
          ],
        },
        {
          type: 'leaf',
          id: 'pane-b',
          activeTabId: 'tab-2',
          tabs: [
            {
              id: 'tab-2',
              title: 'Shell',
              sessionId: sessionIds[1] ?? null,
              cliConversationId: null,
              cwd: 'C:\\work\\b',
              shell: null,
              profile: 'shell',
              workspaceId: 'workspace-b',
              titleCustom: false,
            },
          ],
        },
      ],
    },
  });
}

describe('startup layout restore', () => {
  it('keeps the empty layout when there is no snapshot', () => {
    const result = prepareStartupLayout(null, 16);

    expect(result.layout.root).toBeNull();
    expect(result.terminalCount).toBe(0);
    expect(result.skippedReason).toBe('empty');
  });

  it('keeps the empty layout when the saved snapshot has no tabs', () => {
    const emptySnapshot = parseLayoutDocument({ version: 2, activePaneId: null, root: null });
    const result = prepareStartupLayout(emptySnapshot, 16);

    expect(result.layout.root).toBeNull();
    expect(result.terminalCount).toBe(0);
    expect(result.skippedReason).toBe('empty');
  });

  it('automatically restores tabs, splits, and active ids without runtime session ids', () => {
    const snapshot = snapshotWithTabs(['runtime-a', 'runtime-b']);
    expect(snapshot).not.toBeNull();

    const result = prepareStartupLayout(snapshot, 16);

    expect(result.skippedReason).toBeNull();
    expect(result.terminalCount).toBe(2);
    expect(result.layout).not.toBe(snapshot);
    expect(result.layout.activePaneId).toBe('pane-b');
    expect(countTerminals(result.layout.root)).toBe(2);
    expect(listTabs(result.layout.root).map(({ tab }) => tab.id)).toEqual(['tab-1', 'tab-2']);
    expect(listTabs(result.layout.root).map(({ tab }) => tab.sessionId)).toEqual([null, null]);
    expect(listTabs(result.layout.root)[0]?.tab.cliConversationId).toBe('conversation-1');
  });

  it('does not partially restore a snapshot above the session limit', () => {
    const snapshot = snapshotWithTabs(['runtime-a', 'runtime-b']);
    const result = prepareStartupLayout(snapshot, 1);

    expect(result.layout.root).toBeNull();
    expect(result.terminalCount).toBe(2);
    expect(result.skippedReason).toBe('limit');
  });
});
