import {
  useEffect,
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  cliToolForProfile,
  profileDisplayName,
  profileGlyph,
  providerSupportsNativeDelete,
} from '../cliTools';
import {
  CLI_CONVERSATION_DRAG_TYPE,
  type ManagedCliSession,
} from '../conversations';
import type { Workspace } from '../workspaces';

interface WorkspaceConversationsProps {
  workspace: Workspace | null;
  sessions: ManagedCliSession[];
  loading: boolean;
  error: string | null;
  openKeys: Set<string>;
  activeKey: string | null;
  onRefresh: () => void;
  onOpen: (session: ManagedCliSession) => void;
  onRename: (session: ManagedCliSession, alias: string) => void;
  onTogglePinned: (session: ManagedCliSession) => void;
  onToggleHidden: (session: ManagedCliSession) => void;
  onDelete: (session: ManagedCliSession) => void;
}

interface MenuState {
  session: ManagedCliSession;
  x: number;
  y: number;
}

const MENU_WIDTH = 196;
const MENU_HEIGHT = 184;

export function WorkspaceConversations({
  workspace,
  sessions,
  loading,
  error,
  openKeys,
  activeKey,
  onRefresh,
  onOpen,
  onRename,
  onTogglePinned,
  onToggleHidden,
  onDelete,
}: WorkspaceConversationsProps) {
  const [search, setSearch] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState('');

  const hiddenCount = sessions.filter((session) => session.hidden).length;
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const visibleSessions = useMemo(() => sessions.filter((session) => {
    if (session.hidden && !showHidden) {
      return false;
    }
    if (!normalizedSearch) {
      return true;
    }
    const searchable = [
      session.displayTitle,
      session.title,
      profileDisplayName(session.provider),
      session.externalId,
    ].join('\n').toLocaleLowerCase();
    return searchable.includes(normalizedSearch);
  }), [normalizedSearch, sessions, showHidden]);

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

  useEffect(() => {
    if (editingKey && !sessions.some((session) => session.key === editingKey)) {
      setEditingKey(null);
    }
  }, [editingKey, sessions]);

  const openMenuAt = (
    session: ManagedCliSession,
    clientX: number,
    clientY: number,
  ): void => {
    setMenu({
      session,
      x: Math.max(8, Math.min(clientX, window.innerWidth - MENU_WIDTH - 8)),
      y: Math.max(8, Math.min(clientY, window.innerHeight - MENU_HEIGHT - 8)),
    });
  };

  const openMenu = (
    event: ReactMouseEvent,
    session: ManagedCliSession,
  ): void => {
    event.preventDefault();
    event.stopPropagation();
    openMenuAt(session, event.clientX, event.clientY);
  };

  const openMenuFromButton = (
    event: ReactMouseEvent<HTMLButtonElement>,
    session: ManagedCliSession,
  ): void => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    openMenuAt(session, rect.right - MENU_WIDTH, rect.bottom + 4);
  };

  const runMenuAction = (action: () => void): void => {
    setMenu(null);
    action();
  };

  const beginRename = (session: ManagedCliSession): void => {
    setEditingKey(session.key);
    setAliasDraft(session.alias);
  };

  const commitRename = (session: ManagedCliSession): void => {
    setEditingKey(null);
    const nextAlias = aliasDraft.trim();
    if (nextAlias !== session.alias) {
      onRename(session, nextAlias);
    }
  };

  return (
    <section className="workspace-conversations" aria-label="历史会话">
      <header className="conversation-header">
        <div>
          <strong>历史会话</strong>
          <span>{visibleSessions.length}</span>
        </div>
        <button
          className="conversation-icon-button"
          type="button"
          title="刷新当前工作区的 CLI 历史会话"
          aria-label="刷新历史会话"
          disabled={loading || !workspace?.directory}
          onClick={onRefresh}
        >
          {loading ? '…' : '↻'}
        </button>
      </header>
      <div className="conversation-filters">
        <input
          type="search"
          value={search}
          placeholder="搜索会话"
          aria-label="搜索历史会话"
          onChange={(event) => setSearch(event.target.value)}
        />
        <label title="显示已从列表中隐藏、但仍保留在本机 CLI 历史中的会话">
          <input
            type="checkbox"
            checked={showHidden}
            onChange={(event) => setShowHidden(event.target.checked)}
          />
          显示已隐藏{hiddenCount > 0 ? ` (${hiddenCount})` : ''}
        </label>
      </div>

      <div className="conversation-list">
        {!workspace ? (
          <div className="conversation-empty">请选择工作区查看对应目录的历史会话</div>
        ) : !workspace.directory ? (
          <div className="conversation-empty">当前工作区尚未选择目录</div>
        ) : loading && sessions.length === 0 ? (
          <div className="conversation-empty">正在读取本机 CLI 历史…</div>
        ) : error ? (
          <div className="conversation-empty conversation-empty--error">
            <span>{error}</span>
            <button type="button" onClick={onRefresh}>重试</button>
          </div>
        ) : visibleSessions.length === 0 ? (
          <div className="conversation-empty">
            {sessions.length > 0 && !showHidden
              ? '当前筛选下没有会话，可勾选“显示已隐藏”查看'
              : '当前目录没有发现可恢复的 Claude Code、Codex、Qoder、CodeBuddy 或 OpenCode 会话'}
          </div>
        ) : (
          visibleSessions.map((session) => {
            const tool = cliToolForProfile(session.provider);
            const open = openKeys.has(session.key);
            const active = activeKey === session.key;
            const editing = editingKey === session.key;
            return (
              <div
                key={session.key}
                className={[
                  'conversation-item',
                  open ? 'conversation-item--open' : '',
                  active ? 'conversation-item--active' : '',
                  session.hidden ? 'conversation-item--hidden' : '',
                ].filter(Boolean).join(' ')}
                role="button"
                tabIndex={0}
                draggable={!editing}
                data-drag-enabled={!editing}
                aria-current={active ? 'true' : undefined}
                onDragStart={(event) => {
                  const target = event.target;
                  if (
                    editing
                    || (target instanceof Element && target.closest('button, input'))
                  ) {
                    event.preventDefault();
                    return;
                  }
                  event.dataTransfer.effectAllowed = 'copy';
                  event.dataTransfer.setData(CLI_CONVERSATION_DRAG_TYPE, JSON.stringify({
                    provider: session.provider,
                    externalId: session.externalId,
                  }));
                  event.dataTransfer.setData(
                    'text/plain',
                    profileDisplayName(session.provider) + ' · ' + session.displayTitle,
                  );
                }}
                title={[session.displayTitle, session.title, '点击继续对话；拖到终端窗格可作为标签打开或分屏'].join('\n')}
                onClick={() => {
                  if (!editing) {
                    onOpen(session);
                  }
                }}
                onContextMenu={(event) => openMenu(event, session)}
                onKeyDown={(event) => {
                  if (editing) {
                    return;
                  }
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onOpen(session);
                  }
                }}
              >
                <span
                  className="conversation-provider"
                  style={tool ? {
                    background: tool.background,
                    color: tool.foreground,
                  } : undefined}
                  title={profileDisplayName(session.provider)}
                >
                  {profileGlyph(session.provider)}
                </span>
                <span className="conversation-copy">
                  <span className="conversation-title-row">
                    {session.pinned ? (
                      <span className="conversation-pin" title="已置顶">★</span>
                    ) : null}
                    {editing ? (
                      <input
                        className="conversation-rename-input"
                        value={aliasDraft}
                        autoFocus
                        maxLength={100}
                        aria-label="会话别名"
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => setAliasDraft(event.target.value)}
                        onBlur={() => commitRename(session)}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === 'Enter') {
                            commitRename(session);
                          } else if (event.key === 'Escape') {
                            setAliasDraft(session.alias);
                            setEditingKey(null);
                          }
                        }}
                      />
                    ) : (
                      <span className="conversation-title">{session.displayTitle}</span>
                    )}
                  </span>
                  <span className="conversation-meta">
                    {profileDisplayName(session.provider)}
                    {' · '}
                    {formatConversationTime(session.updatedAtMs)}
                    {session.hidden ? ' · 已隐藏' : ''}
                    {open ? ' · 已打开' : ''}
                  </span>
                </span>
                <button
                  className="conversation-menu-button"
                  type="button"
                  title="会话操作"
                  aria-label={`${session.displayTitle} 的操作`}
                  onClick={(event) => {
                    event.stopPropagation();
                    openMenuFromButton(event, session);
                  }}
                >
                  ⋯
                </button>
              </div>
            );
          })
        )}
      </div>

      {menu ? (
        <div
          className="workspace-context-menu conversation-menu"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            role="menuitem"
            type="button"
            onClick={() => runMenuAction(() => onOpen(menu.session))}
          >
            打开并继续对话
          </button>
          <button
            role="menuitem"
            type="button"
            onClick={() => runMenuAction(() => beginRename(menu.session))}
          >
            重命名
          </button>
          <button
            role="menuitem"
            type="button"
            onClick={() => runMenuAction(() => onTogglePinned(menu.session))}
          >
            {menu.session.pinned ? '取消置顶' : '置顶'}
          </button>
          <div className="workspace-menu-divider" />
          <button
            role="menuitem"
            type="button"
            onClick={() => runMenuAction(() => onToggleHidden(menu.session))}
          >
            {menu.session.hidden ? '取消隐藏' : '隐藏（保留本机历史）'}
          </button>
          {providerSupportsNativeDelete(menu.session.provider) ? (
            <>
              <div className="workspace-menu-divider" />
              <button
                className="workspace-menu-danger"
                role="menuitem"
                type="button"
                onClick={() => runMenuAction(() => onDelete(menu.session))}
              >
                永久删除本机历史…
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function formatConversationTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return '时间未知';
  }
  const date = new Date(timestampMs);
  if (!Number.isFinite(date.getTime())) {
    return '时间未知';
  }
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (sameDay) {
    return new Intl.DateTimeFormat('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}
