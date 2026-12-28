import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  visibleCliTools,
  type CliToolStatus,
} from '../cliTools';
import type { ManagedCliSession } from '../conversations';
import type { TerminalProfile } from '../layout/types';
import type { Workspace } from '../workspaces';
import { WorkspaceConversations } from './WorkspaceConversations';

interface WorkspaceSidebarProps {
  workspaces: Workspace[];
  activeWorkspaceId: string | null;
  runtimeCounts: Record<string, number>;
  snapshotCounts: Record<string, number>;
  invalidDirectories: Set<string>;
  cliTools: CliToolStatus[];
  conversationSessions: ManagedCliSession[];
  conversationsLoading: boolean;
  conversationsError: string | null;
  openConversationKeys: Set<string>;
  activeConversationKey: string | null;
  onCreate: () => void;
  onActivate: (workspaceId: string) => void;
  onOpenTerminal: (workspaceId: string, profile: TerminalProfile) => void;
  onRefreshCliTools: () => void;
  onRefreshConversations: () => void;
  onOpenConversation: (session: ManagedCliSession) => void;
  onRenameConversation: (session: ManagedCliSession, alias: string) => void;
  onToggleConversationPinned: (session: ManagedCliSession) => void;
  onToggleConversationHidden: (session: ManagedCliSession) => void;
  onDeleteConversation: (session: ManagedCliSession) => void;
  onEdit: (workspace: Workspace) => void;
  onDelete: (workspace: Workspace) => void;
}

interface MenuState {
  workspaceId: string;
  x: number;
  y: number;
}

const MENU_WIDTH = 220;
const MENU_BASE_HEIGHT = 164;
const MENU_ITEM_HEIGHT = 32;

export function WorkspaceSidebar({
  workspaces,
  activeWorkspaceId,
  runtimeCounts,
  snapshotCounts,
  invalidDirectories,
  cliTools,
  conversationSessions,
  conversationsLoading,
  conversationsError,
  openConversationKeys,
  activeConversationKey,
  onCreate,
  onActivate,
  onOpenTerminal,
  onRefreshCliTools,
  onRefreshConversations,
  onOpenConversation,
  onRenameConversation,
  onToggleConversationPinned,
  onToggleConversationHidden,
  onDeleteConversation,
  onEdit,
  onDelete,
}: WorkspaceSidebarProps) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuWorkspace = menu
    ? workspaces.find((workspace) => workspace.id === menu.workspaceId) ?? null
    : null;
  const menuCliTools = visibleCliTools(cliTools);
  const discoveredCliNames = cliTools
    .filter((tool) => tool.available && !tool.alwaysOffer)
    .map((tool) => tool.name);
  const menuHeight = Math.min(
    window.innerHeight - 16,
    MENU_BASE_HEIGHT + menuCliTools.length * MENU_ITEM_HEIGHT,
  );

  useEffect(() => {
    if (!menu) {
      return;
    }
    const close = (): void => setMenu(null);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        close();
      }
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  const openMenuAt = (workspaceId: string, clientX: number, clientY: number): void => {
    setMenu({
      workspaceId,
      x: Math.max(8, Math.min(clientX, window.innerWidth - MENU_WIDTH - 8)),
      y: Math.max(8, Math.min(clientY, window.innerHeight - menuHeight - 8)),
    });
  };

  const openMenu = (
    event: ReactMouseEvent,
    workspaceId: string,
  ): void => {
    event.preventDefault();
    event.stopPropagation();
    onRefreshCliTools();
    openMenuAt(workspaceId, event.clientX, event.clientY);
  };

  const runMenuAction = (action: () => void): void => {
    setMenu(null);
    action();
  };

  return (
    <aside className="workspace-sidebar" aria-label="工作区">
      <section className="workspace-section">
        <header className="workspace-sidebar-header">
          <span>工作区</span>
          <button
            className="sidebar-add-button"
            type="button"
            title="新建工作区"
            aria-label="新建工作区"
            onClick={onCreate}
          >
            +
          </button>
        </header>
        <p
          className="workspace-sidebar-hint"
          title={discoveredCliNames.length > 0
            ? `已发现本机 CLI：${discoveredCliNames.join('、')}`
            : '当前未发现额外 CLI'}
        >
          切换仅影响新建终端的默认目录
          {discoveredCliNames.length > 0 ? ` · 已发现 ${discoveredCliNames.join('、')}` : ''}
        </p>
        <div className="workspace-list">
          {workspaces.length === 0 ? (
            <div className="workspace-list-empty">
              <p>还没有工作区</p>
              <button
                className="toolbar-button toolbar-button--primary"
                type="button"
                onClick={onCreate}
              >
                新建工作区
              </button>
            </div>
          ) : null}
          {workspaces.map((workspace) => {
            const active = workspace.id === activeWorkspaceId;
            const runtimeCount = runtimeCounts[workspace.id] ?? 0;
            const snapshotCount = snapshotCounts[workspace.id] ?? 0;
            const directoryInvalid = invalidDirectories.has(workspace.id);
            return (
              <div
                key={workspace.id}
                className={`workspace-item${active ? ' workspace-item--active' : ''}`}
                role="button"
                tabIndex={0}
                aria-current={active ? 'true' : undefined}
                title={`${workspace.name}\n${workspace.directory ?? '未选择目录'}\n右键打开终端菜单；切换只影响新建终端目录`}
                onClick={() => onActivate(workspace.id)}
                onContextMenu={(event) => openMenu(event, workspace.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onActivate(workspace.id);
                  } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                    event.preventDefault();
                    onRefreshCliTools();
                    const rect = event.currentTarget.getBoundingClientRect();
                    openMenuAt(workspace.id, rect.left + 28, rect.bottom - 8);
                  }
                }}
              >
                <div className="workspace-item-row">
                  <span className="workspace-item-name">{workspace.name}</span>
                  {runtimeCount > 0 ? (
                    <span className="workspace-badge workspace-badge--running">
                      {runtimeCount}
                    </span>
                  ) : snapshotCount > 0 ? (
                    <span className="workspace-badge">{snapshotCount}</span>
                  ) : null}
                </div>
                <div
                  className={`workspace-directory${directoryInvalid ? ' workspace-directory--invalid' : ''}`}
                  title={workspace.directory ?? '未选择目录'}
                >
                  {workspace.directory ?? '未选择目录'}
                  {directoryInvalid ? ' · 目录不可用' : ''}
                </div>
                <div className="workspace-item-meta">
                  {runtimeCount > 0
                    ? `${runtimeCount} 个运行会话`
                    : snapshotCount > 0
                      ? `上次布局快照：${snapshotCount} 个会话`
                      : '尚无终端'}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <WorkspaceConversations
        workspace={workspaces.find((workspace) => workspace.id === activeWorkspaceId) ?? null}
        sessions={conversationSessions}
        loading={conversationsLoading}
        error={conversationsError}
        openKeys={openConversationKeys}
        activeKey={activeConversationKey}
        onRefresh={onRefreshConversations}
        onOpen={onOpenConversation}
        onRename={onRenameConversation}
        onTogglePinned={onToggleConversationPinned}
        onToggleHidden={onToggleConversationHidden}
        onDelete={onDeleteConversation}
      />

      {menu && menuWorkspace ? (
        <div
          className="workspace-context-menu"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            role="menuitem"
            type="button"
            onClick={() => runMenuAction(() => onOpenTerminal(menuWorkspace.id, 'shell'))}
          >
            新建终端
          </button>
          <div className="workspace-menu-divider" />
          {menuCliTools.map((tool) => (
            <button
              key={tool.id}
              role="menuitem"
              type="button"
              title={tool.path ? `已检测到：${tool.path}` : `运行 ${tool.command}`}
              onClick={() => runMenuAction(() => onOpenTerminal(menuWorkspace.id, tool.id))}
            >
              新建 {tool.name} 终端
            </button>
          ))}
          <div className="workspace-menu-divider" />
          <button
            role="menuitem"
            type="button"
            onClick={() => runMenuAction(() => onEdit(menuWorkspace))}
          >
            编辑工作区
          </button>
          <button
            className="workspace-menu-danger"
            role="menuitem"
            type="button"
            onClick={() => runMenuAction(() => onDelete(menuWorkspace))}
          >
            删除工作区
          </button>
        </div>
      ) : null}
    </aside>
  );
}
