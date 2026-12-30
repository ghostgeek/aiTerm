import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  computeLayoutGeometry,
  type LayoutRect,
  type SplitterGeometry,
} from '../layout/geometry';
import {
  cliToolForProfile,
  isCliConversationProvider,
  isSafeCliConversationId,
  profileDisplayName,
  profileGlyph,
  type CliConversationProvider,
} from '../cliTools';
import {
  CLI_CONVERSATION_DRAG_TYPE,
  type CliConversationDragPayload,
} from '../conversations';
import {
  adjustAdjacentSizes,
  listPanes,
} from '../layout/tree';
import type {
  DockZone,
  PaneLeaf,
  PaneNode,
  TerminalTab,
} from '../layout/types';
import type { AppSettings } from '../settings';
import { splitModifierLabel } from '../keyboardShortcuts';
import { TerminalPane, type PaneState } from './TerminalPane';

interface WorkspaceProps {
  root: PaneNode | null;
  activePaneId: string | null;
  settings: AppSettings;
  fitSignal: number;
  workspaceLabelFor: (workspaceId: string | null) => string;
  onActivateTab: (paneId: string, tabId: string) => void;
  onAddTab: (paneId: string) => void;
  onCloseTab: (tabId: string) => void;
  onRenameTab: (tabId: string, title: string) => void;
  onShellTitle: (tabId: string, title: string) => void;
  onSessionChange: (tabId: string, sessionId: string | null) => void;
  onConversationChange: (tabId: string, conversationId: string) => boolean;
  isConversationBound: (
    tabId: string,
    provider: CliConversationProvider,
    externalId: string,
  ) => boolean;
  isTabOpen: (tabId: string) => boolean;
  onDockTab: (tabId: string, targetPaneId: string, zone: DockZone) => void;
  onDropConversation: (
    payload: CliConversationDragPayload,
    targetPaneId: string,
    zone: DockZone,
  ) => void;
  onResizeSplit: (splitId: string, sizes: number[]) => void;
  onResizeEnd: () => void;
  onOpenSettings: () => void;
}

interface TabDragState {
  kind: 'tab';
  tabId: string;
  sourcePaneId: string;
}

interface ConversationDragState {
  kind: 'conversation';
}

type DragState = TabDragState | ConversationDragState;

interface DropPreview {
  paneId: string;
  zone: DockZone;
  kind: DragState['kind'];
}

interface TabRuntime {
  state: PaneState;
  meta: string;
}

interface LocatedTab {
  pane: PaneLeaf;
  tab: TerminalTab;
  rect: LayoutRect;
}

interface SplitterDragState {
  splitter: SplitterGeometry;
  startCoordinate: number;
  parentPixels: number;
  lastUpdate: number;
  trailingTimer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_RUNTIME: TabRuntime = { state: 'starting', meta: '' };

const DOCK_LABELS: Record<DockZone, string> = {
  left: '停靠到左侧',
  right: '停靠到右侧',
  top: '停靠到上方',
  bottom: '停靠到下方',
  center: '合并为标签',
};

export function Workspace({
  root,
  activePaneId,
  settings,
  fitSignal,
  workspaceLabelFor,
  onActivateTab,
  onAddTab,
  onCloseTab,
  onRenameTab,
  onShellTitle,
  onSessionChange,
  onConversationChange,
  isConversationBound,
  isTabOpen,
  onDockTab,
  onDropConversation,
  onResizeSplit,
  onResizeEnd,
  onOpenSettings,
}: WorkspaceProps) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const tabOrderRef = useRef<string[]>([]);
  const geometry = useMemo(() => computeLayoutGeometry(root), [root]);
  const panes = useMemo(() => listPanes(root), [root]);
  const paneMap = useMemo(
    () => new Map(panes.map((pane) => [pane.id, pane])),
    [panes],
  );
  const paneRects = useMemo(
    () => new Map(geometry.panes.map((pane) => [pane.paneId, pane.rect])),
    [geometry],
  );
  const [dropPreview, setDropPreview] = useState<DropPreview | null>(null);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [tabRuntime, setTabRuntime] = useState<Record<string, TabRuntime>>({});
  const [restartSignals, setRestartSignals] = useState<Record<string, number>>({});

  const tabLocations = new Map<string, LocatedTab>();
  for (const pane of panes) {
    const rect = paneRects.get(pane.id);
    if (!rect) {
      continue;
    }
    for (const tab of pane.tabs) {
      tabLocations.set(tab.id, { pane, tab, rect });
    }
  }

  const liveTabIds = new Set(tabLocations.keys());
  tabOrderRef.current = tabOrderRef.current.filter((tabId) => liveTabIds.has(tabId));
  for (const tabId of tabLocations.keys()) {
    if (!tabOrderRef.current.includes(tabId)) {
      tabOrderRef.current.push(tabId);
    }
  }
  const orderedTabs = tabOrderRef.current
    .map((tabId) => tabLocations.get(tabId))
    .filter((location): location is LocatedTab => Boolean(location));

  const setDragState = (next: DragState | null): void => {
    dragRef.current = next;
  };

  const clearDrag = (): void => {
    setDragState(null);
    setDropPreview(null);
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && dragRef.current) {
        event.preventDefault();
        dragRef.current = null;
        setDropPreview(null);
      }
    };
    const onDragEnd = (): void => {
      if (dragRef.current) {
        clearDrag();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('dragend', onDragEnd);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('dragend', onDragEnd);
    };
  }, []);

  const updateTabRuntime = (tabId: string, state: PaneState, meta: string): void => {
    setTabRuntime((previous) => {
      const current = previous[tabId] ?? DEFAULT_RUNTIME;
      if (current.state === state && current.meta === meta) {
        return previous;
      }
      return { ...previous, [tabId]: { state, meta } };
    });
  };

  const restartTab = (tabId: string): void => {
    setRestartSignals((previous) => ({
      ...previous,
      [tabId]: (previous[tabId] ?? 0) + 1,
    }));
  };

  const beginRename = (tab: TerminalTab): void => {
    setEditingTabId(tab.id);
    setTitleDraft(tab.title);
  };

  const commitRename = (tab: TerminalTab): void => {
    const nextTitle = titleDraft.trim();
    setEditingTabId(null);
    if (nextTitle && nextTitle !== tab.title) {
      onRenameTab(tab.id, nextTitle);
    }
  };

  const getDropTarget = (
    clientX: number,
    clientY: number,
  ): { paneId: string; zone: DockZone } | null => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return null;
    }
    const bounds = canvas.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) {
      return null;
    }
    const drag = dragRef.current;
    const targetStrip = document
      .elementFromPoint(clientX, clientY)
      ?.closest<HTMLElement>('[data-pane-drop-tabs]');
    const stripPaneId = targetStrip?.dataset.paneDropTabs;
    if (
      targetStrip
      && canvas.contains(targetStrip)
      && stripPaneId
      && paneMap.has(stripPaneId)
    ) {
      if (drag?.kind === 'tab' && drag.sourcePaneId === stripPaneId) {
        return null;
      }
      return { paneId: stripPaneId, zone: 'center' };
    }
    const x = (clientX - bounds.left) / bounds.width;
    const y = (clientY - bounds.top) / bounds.height;
    for (const pane of geometry.panes) {
      const rect = pane.rect;
      if (
        x < rect.x ||
        x > rect.x + rect.width ||
        y < rect.y ||
        y > rect.y + rect.height
      ) {
        continue;
      }
      const localX = (x - rect.x) / rect.width;
      const localY = (y - rect.y) / rect.height;
      const distances: Array<{ zone: DockZone; distance: number }> = [
        { zone: 'left', distance: localX },
        { zone: 'right', distance: 1 - localX },
        { zone: 'top', distance: localY },
        { zone: 'bottom', distance: 1 - localY },
      ];
      distances.sort((left, right) => left.distance - right.distance);
      const nearest = distances[0];
      const zone = nearest && nearest.distance <= 0.25 ? nearest.zone : 'center';
      if (drag?.kind === 'tab' && drag.sourcePaneId === pane.paneId) {
        const sourcePane = paneMap.get(drag.sourcePaneId);
        if (!sourcePane || sourcePane.tabs.length <= 1 || zone === 'center') {
          return null;
        }
      }
      return { paneId: pane.paneId, zone };
    }
    return null;
  };

  const onCanvasDragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    const isConversationDrag = Array.from(event.dataTransfer.types)
      .includes(CLI_CONVERSATION_DRAG_TYPE);
    if (!dragRef.current && isConversationDrag) {
      setDragState({ kind: 'conversation' });
    }
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = drag.kind === 'conversation' ? 'copy' : 'move';
    const target = getDropTarget(event.clientX, event.clientY);
    setDropPreview((previous) => {
      if (
        previous?.paneId === target?.paneId
        && previous?.zone === target?.zone
        && previous?.kind === drag.kind
      ) {
        return previous;
      }
      return target ? { ...target, kind: drag.kind } : null;
    });
  };

  const onCanvasDragLeave = (event: ReactDragEvent<HTMLDivElement>): void => {
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) {
      return;
    }
    setDropPreview(null);
  };

  const onCanvasDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const drag = dragRef.current ?? (
      Array.from(event.dataTransfer.types).includes(CLI_CONVERSATION_DRAG_TYPE)
        ? { kind: 'conversation' as const }
        : null
    );
    const target = getDropTarget(event.clientX, event.clientY);
    const conversation = drag?.kind === 'conversation'
      ? parseConversationDragPayload(event.dataTransfer.getData(CLI_CONVERSATION_DRAG_TYPE))
      : null;
    clearDrag();
    if (!drag || !target) {
      return;
    }
    if (drag.kind === 'conversation') {
      if (conversation) {
        onDropConversation(conversation, target.paneId, target.zone);
      }
      return;
    }
    if (drag.sourcePaneId === target.paneId && target.zone === 'center') {
      return;
    }
    onDockTab(drag.tabId, target.paneId, target.zone);
  };

  const beginDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    splitter: SplitterGeometry,
  ): void => {
    if (event.button !== 0 || !canvasRef.current) {
      return;
    }
    event.preventDefault();
    const canvasRect = canvasRef.current.getBoundingClientRect();
    const parentPixels = splitter.direction === 'horizontal'
      ? splitter.parentRect.width * canvasRect.width
      : splitter.parentRect.height * canvasRect.height;
    if (parentPixels <= 0) {
      return;
    }

    const drag: SplitterDragState = {
      splitter,
      startCoordinate: splitter.direction === 'horizontal' ? event.clientX : event.clientY,
      parentPixels,
      lastUpdate: performance.now(),
      trailingTimer: null,
    };
    document.body.classList.add('is-resizing');
    document.body.style.cursor = splitter.direction === 'horizontal' ? 'col-resize' : 'row-resize';

    const computeSizes = (clientCoordinate: number): number[] => {
      const deltaPixels = clientCoordinate - drag.startCoordinate;
      const deltaPercent = (deltaPixels / drag.parentPixels) * 100;
      return adjustAdjacentSizes(
        drag.splitter.sizes,
        drag.splitter.boundaryIndex,
        deltaPercent,
      );
    };

    const emitSizes = (clientCoordinate: number): void => {
      drag.lastUpdate = performance.now();
      onResizeSplit(drag.splitter.splitId, computeSizes(clientCoordinate));
    };

    const onPointerMove = (moveEvent: PointerEvent): void => {
      const coordinate = splitter.direction === 'horizontal'
        ? moveEvent.clientX
        : moveEvent.clientY;
      const elapsed = performance.now() - drag.lastUpdate;
      if (elapsed >= 50) {
        if (drag.trailingTimer !== null) {
          clearTimeout(drag.trailingTimer);
          drag.trailingTimer = null;
        }
        emitSizes(coordinate);
        return;
      }
      if (drag.trailingTimer !== null) {
        clearTimeout(drag.trailingTimer);
      }
      drag.trailingTimer = setTimeout(() => {
        drag.trailingTimer = null;
        emitSizes(coordinate);
      }, 50 - elapsed);
    };

    const finishDrag = (endEvent: PointerEvent): void => {
      if (drag.trailingTimer !== null) {
        clearTimeout(drag.trailingTimer);
        drag.trailingTimer = null;
      }
      const coordinate = splitter.direction === 'horizontal'
        ? endEvent.clientX
        : endEvent.clientY;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      document.body.classList.remove('is-resizing');
      document.body.style.cursor = '';
      onResizeSplit(drag.splitter.splitId, computeSizes(coordinate));
      onResizeEnd();
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
  };

  const resizeWithKeyboard = (splitter: SplitterGeometry, delta: number): void => {
    onResizeSplit(
      splitter.splitId,
      adjustAdjacentSizes(splitter.sizes, splitter.boundaryIndex, delta),
    );
    onResizeEnd();
  };

  const resetSplit = (splitter: SplitterGeometry): void => {
    const before = splitter.sizes[splitter.boundaryIndex] ?? 50;
    const after = splitter.sizes[splitter.boundaryIndex + 1] ?? 50;
    const pairTotal = before + after;
    const sizes = [...splitter.sizes];
    sizes[splitter.boundaryIndex] = pairTotal / 2;
    sizes[splitter.boundaryIndex + 1] = pairTotal / 2;
    onResizeSplit(splitter.splitId, sizes);
    onResizeEnd();
  };

  return (
    <div
      className="workspace-scroll"
      onDragOver={onCanvasDragOver}
      onDragLeave={onCanvasDragLeave}
      onDrop={onCanvasDrop}
    >
      <div
        className="workspace-canvas"
        ref={canvasRef}
        style={{
          minWidth: Math.ceil(geometry.requiredWidth),
          minHeight: Math.ceil(geometry.requiredHeight),
        }}
      >
        {geometry.panes.map(({ paneId, rect }) => {
          const pane = paneMap.get(paneId);
          if (!pane) {
            return null;
          }
          const paneActive = activePaneId === pane.id;
          return (
            <section
              key={pane.id}
              className={`pane-slot${paneActive ? ' pane-slot--active' : ''}`}
              style={rectStyle(rect)}
              aria-label="终端面板"
            >
              <div className={`pane-frame${paneActive ? ' pane-frame--active' : ''}`}>
                <header className="pane-header">
                  <div
                    className="workspace-tab-strip"
                    role="tablist"
                    aria-label="终端标签"
                    data-pane-drop-tabs={pane.id}
                    data-drop-active={dropPreview?.paneId === pane.id && dropPreview.zone === 'center'}
                    title="将会话拖到标签栏可合并为标签页"
                  >
                    {pane.tabs.map((tab) => {
                      const tabActive = pane.activeTabId === tab.id;
                      const runtime = tabRuntime[tab.id] ?? DEFAULT_RUNTIME;
                      const editing = editingTabId === tab.id;
                      const workspaceLabel = workspaceLabelFor(tab.workspaceId);
                      const cliTool = cliToolForProfile(tab.profile);
                      return (
                        <div
                          key={tab.id}
                          className={`workspace-tab${tabActive ? ' workspace-tab--active' : ''}`}
                          role="tab"
                          aria-selected={tabActive}
                          aria-label={`${tab.title}，${workspaceLabel}，${runtime.state}`}
                          tabIndex={0}
                          draggable={!editing}
                          title={`${tab.title} · ${workspaceLabel} · ${runtime.state}${runtime.meta ? ` · ${runtime.meta}` : ''}\n拖动标签或按 ${splitModifierLabel(navigator.platform)}+Shift+方向键可左右/上下分屏；双击重命名`}
                          onMouseDown={() => onActivateTab(pane.id, tab.id)}
                          onFocus={(event) => {
                            if (event.target === event.currentTarget) {
                              onActivateTab(pane.id, tab.id);
                            }
                          }}
                          onDoubleClick={() => beginRename(tab)}
                          onDragStart={(event) => {
                            if (editing) {
                              event.preventDefault();
                              return;
                            }
                            const nextDrag = { kind: 'tab' as const, tabId: tab.id, sourcePaneId: pane.id };
                            setDragState(nextDrag);
                            event.dataTransfer.effectAllowed = 'move';
                            event.dataTransfer.setData('text/plain', tab.id);
                          }}
                          onDragEnd={clearDrag}
                          onKeyDown={(event) => {
                            if (editing) {
                              return;
                            }
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              onActivateTab(pane.id, tab.id);
                            } else if (event.key === 'F2') {
                              event.preventDefault();
                              beginRename(tab);
                            } else if (event.altKey && event.shiftKey) {
                              const zone = dockZoneForKey(event.key);
                              if (zone) {
                                event.preventDefault();
                                onDockTab(tab.id, pane.id, zone);
                              }
                            }
                          }}
                        >
                          <span
                            className={`tab-profile tab-profile--${tab.profile}`}
                            title={profileDisplayName(tab.profile)}
                            style={cliTool ? {
                              background: cliTool.background,
                              color: cliTool.foreground,
                            } : undefined}
                          >
                            {profileGlyph(tab.profile)}
                          </span>
                          <span
                            className="tab-workspace"
                            title={`工作区：${workspaceLabel}`}
                          >
                            {workspaceLabel}
                          </span>
                          {editing ? (
                            <input
                              className="workspace-tab-input"
                              value={titleDraft}
                              autoFocus
                              maxLength={200}
                              aria-label="终端标签标题"
                              onMouseDown={(event) => event.stopPropagation()}
                              onFocus={(event) => event.stopPropagation()}
                              onChange={(event) => setTitleDraft(event.target.value)}
                              onBlur={() => commitRename(tab)}
                              onKeyDown={(event) => {
                                event.stopPropagation();
                                if (event.key === 'Enter') {
                                  commitRename(tab);
                                } else if (event.key === 'Escape') {
                                  setTitleDraft(tab.title);
                                  setEditingTabId(null);
                                }
                              }}
                            />
                          ) : (
                            <span className="workspace-tab-title">{tab.title}</span>
                          )}
                          <span
                            className={`tab-state-dot tab-state-dot--${runtime.state}`}
                            aria-hidden="true"
                          />
                          <span className="workspace-tab-actions">
                            <button
                              className="workspace-tab-action"
                              type="button"
                              draggable={false}
                              title={`重启 ${tab.title}`}
                              aria-label={`重启 ${tab.title}`}
                              disabled={runtime.state === 'starting'}
                              onMouseDown={(event) => event.stopPropagation()}
                              onDoubleClick={(event) => event.stopPropagation()}
                              onDragStart={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                              }}
                              onKeyDown={(event) => event.stopPropagation()}
                              onClick={(event) => {
                                event.stopPropagation();
                                restartTab(tab.id);
                              }}
                            >
                              ↻
                            </button>
                            <button
                              className="workspace-tab-action workspace-tab-action--close"
                              type="button"
                              draggable={false}
                              title={`关闭 ${tab.title}`}
                              aria-label={`关闭 ${tab.title}`}
                              onMouseDown={(event) => event.stopPropagation()}
                              onDoubleClick={(event) => event.stopPropagation()}
                              onDragStart={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                              }}
                              onKeyDown={(event) => event.stopPropagation()}
                              onClick={(event) => {
                                event.stopPropagation();
                                onCloseTab(tab.id);
                              }}
                            >
                              ×
                            </button>
                          </span>
                        </div>
                      );
                    })}
                    <button
                      className="pane-add-tab"
                      type="button"
                      title="在当前面板新建终端"
                      aria-label="在当前面板新建终端"
                      onClick={() => onAddTab(pane.id)}
                    >
                      +
                    </button>
                  </div>
                </header>
                <div className="pane-body-placeholder" />
              </div>
            </section>
          );
        })}

        {orderedTabs.map(({ pane, tab, rect }) => {
          const visible = pane.activeTabId === tab.id;
          const active = visible && activePaneId === pane.id;
          return (
            <div
              key={tab.id}
              className="terminal-surface-slot"
              style={{
                ...terminalSurfaceStyle(rect),
                display: visible ? 'block' : 'none',
              }}
              onMouseDown={() => {
                onActivateTab(pane.id, tab.id);
              }}
              onFocusCapture={() => {
                onActivateTab(pane.id, tab.id);
              }}
            >
              <TerminalPane
                tab={tab}
                settings={settings}
                visible={visible}
                active={active}
                fitSignal={fitSignal}
                restartSignal={restartSignals[tab.id] ?? 0}
                onStateChange={updateTabRuntime}
                onShellTitle={onShellTitle}
                onSessionChange={onSessionChange}
                onConversationChange={onConversationChange}
                isConversationBound={isConversationBound}
                isTabOpen={isTabOpen}
                onOpenSettings={onOpenSettings}
              />
            </div>
          );
        })}

        {geometry.splitters.map((splitter) => {
          const style: CSSProperties = splitter.direction === 'horizontal'
            ? {
                left: `${splitter.x * 100}%`,
                top: `${splitter.y * 100}%`,
                width: '8px',
                height: `${splitter.height * 100}%`,
              }
            : {
                left: `${splitter.x * 100}%`,
                top: `${splitter.y * 100}%`,
                width: `${splitter.width * 100}%`,
                height: '8px',
              };
          return (
            <div
              key={splitter.key}
              className={`splitter splitter--${splitter.direction}`}
              style={style}
              role="separator"
              tabIndex={0}
              aria-label="调整分屏比例"
              aria-orientation={splitter.direction === 'horizontal' ? 'vertical' : 'horizontal'}
              aria-valuemin={5}
              aria-valuemax={95}
              aria-valuenow={Math.round(splitter.beforePercent)}
              title="拖动调整比例，双击恢复均分"
              onPointerDown={(event) => beginDrag(event, splitter)}
              onDoubleClick={() => resetSplit(splitter)}
              onKeyDown={(event) => {
                const negativeKey = splitter.direction === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
                const positiveKey = splitter.direction === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
                if (event.key === negativeKey) {
                  event.preventDefault();
                  resizeWithKeyboard(splitter, -5);
                } else if (event.key === positiveKey) {
                  event.preventDefault();
                  resizeWithKeyboard(splitter, 5);
                }
              }}
            />
          );
        })}

        {dropPreview ? (
          <div
            className={`dock-overlay dock-overlay--${dropPreview.zone}`}
            style={rectStyle(dockOverlayRect(
              paneRects.get(dropPreview.paneId) ?? {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
              },
              dropPreview.zone,
            ))}
            data-drag-kind={dropPreview.kind}
            aria-hidden="true"
          >
            <span>{dropPreviewLabel(dropPreview.kind, dropPreview.zone)}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function dropPreviewLabel(kind: DragState['kind'], zone: DockZone): string {
  if (kind === 'conversation') {
    return zone === 'center'
      ? '作为标签打开'
      : '打开并分屏 · ' + DOCK_LABELS[zone];
  }
  return DOCK_LABELS[zone];
}

function parseConversationDragPayload(value: string): CliConversationDragPayload | null {
  try {
    const candidate: unknown = JSON.parse(value);
    if (typeof candidate !== 'object' || candidate === null) {
      return null;
    }
    const payload = candidate as Record<string, unknown>;
    if (
      !isCliConversationProvider(payload.provider)
      || !isSafeCliConversationId(payload.externalId)
    ) {
      return null;
    }
    return {
      provider: payload.provider,
      externalId: payload.externalId,
    };
  } catch {
    return null;
  }
}

function rectStyle(rect: LayoutRect): CSSProperties {
  return {
    left: `${rect.x * 100}%`,
    top: `${rect.y * 100}%`,
    width: `${rect.width * 100}%`,
    height: `${rect.height * 100}%`,
  };
}

function terminalSurfaceStyle(rect: LayoutRect): CSSProperties {
  return {
    left: `calc(${rect.x * 100}% + 4px)`,
    top: `calc(${rect.y * 100}% + 38px)`,
    width: `calc(${rect.width * 100}% - 8px)`,
    height: `calc(${rect.height * 100}% - 42px)`,
  };
}

function dockOverlayRect(rect: LayoutRect, zone: DockZone): LayoutRect {
  if (zone === 'left') {
    return { x: rect.x, y: rect.y, width: rect.width * 0.28, height: rect.height };
  }
  if (zone === 'right') {
    return {
      x: rect.x + rect.width * 0.72,
      y: rect.y,
      width: rect.width * 0.28,
      height: rect.height,
    };
  }
  if (zone === 'top') {
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height * 0.28 };
  }
  if (zone === 'bottom') {
    return {
      x: rect.x,
      y: rect.y + rect.height * 0.72,
      width: rect.width,
      height: rect.height * 0.28,
    };
  }
  return {
    x: rect.x + rect.width * 0.04,
    y: rect.y + rect.height * 0.01,
    width: rect.width * 0.92,
    height: rect.height * 0.14,
  };
}

function dockZoneForKey(key: string): DockZone | null {
  if (key === 'ArrowLeft') {
    return 'left';
  }
  if (key === 'ArrowRight') {
    return 'right';
  }
  if (key === 'ArrowUp') {
    return 'top';
  }
  if (key === 'ArrowDown') {
    return 'bottom';
  }
  return null;
}
