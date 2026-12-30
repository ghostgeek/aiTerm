import { useEffect, useRef, useState } from 'react';
import { AboutDialog } from './components/AboutDialog';
import { DiagnosticsDialog } from './components/DiagnosticsDialog';
import { SettingsDialog } from './components/SettingsDialog';
import { Workspace } from './components/Workspace';
import { WorkspaceDialog } from './components/WorkspaceDialog';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';
import {
  CLI_TOOL_DEFINITIONS,
  isCliConversationProvider,
  isSafeCliConversationId,
  profileDisplayName,
  visibleCliTools,
  type CliConversationProvider,
  type CliToolStatus,
} from './cliTools';
import {
  applyConversationPreferences,
  conversationKey,
  createEmptyConversationsDocument,
  removeConversationPreference,
  updateConversationPreference,
  type CliSessionSummary,
  type CliConversationDragPayload,
  type ConversationPreferencePatch,
  type ConversationsDocument,
  type ManagedCliSession,
} from './conversations';
import {
  activateTabInPane,
  addTab,
  cloneLayoutDocument,
  countTerminals,
  createEmptyLayout,
  createTerminalTab,
  dockTab,
  findPane,
  findTab,
  listPanes,
  listTabs,
  nextTerminalTitle,
  removeTab,
  updateSplitSizes,
  updateTab,
} from './layout/tree';
import { prepareStartupLayout } from './layout/startup';
import type {
  DockZone,
  LayoutDocument,
  TerminalProfile,
} from './layout/types';
import { DEFAULT_SETTINGS, type AppSettings } from './settings';
import {
  loadConversations,
  loadLegacyLayout,
  loadSettings,
  loadWorkspaces,
  saveConversations,
  saveSettings,
  saveWorkspaces,
  validateDirectory,
} from './services/configService';
import { discoverCliTools } from './services/cliDiscoveryService';
import {
  deleteCliSession,
  listCliSessions,
} from './services/cliSessionService';
import { diagnosticsService } from './services/diagnostics';
import { terminalService, toApiError } from './services/terminalService';
import { isMacPlatform, matchesGlobalShortcut } from './keyboardShortcuts';
import type { HostStatus } from './types';
import {
  assignWorkspaceToLayout,
  createWorkspace,
  detachWorkspaceFromLayout,
  type Workspace as WorkspaceRecord,
  workspaceTerminalCount,
} from './workspaces';

const DEFAULT_SESSION_LIMIT = 16;

function createId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function describeHost(host: HostStatus | null): string {
  if (!host || host.running) {
    return '';
  }
  if (host.manualRetryRequired) {
    return `host 自动恢复已达上限（连续失败 ${host.consecutiveFailures} 次），请手动重试`;
  }
  if (host.lastError) {
    return `host 已中断（${host.lastError}），下一次新建终端时自动恢复`;
  }
  return '';
}

function activeTabIdFor(layout: LayoutDocument): {
  paneId: string | null;
  tabId: string | null;
} {
  const pane = (layout.activePaneId ? findPane(layout.root, layout.activePaneId) : null)
    ?? listPanes(layout.root)[0]
    ?? null;
  if (!pane) {
    return { paneId: null, tabId: null };
  }
  const tab = pane.tabs.find((item) => item.id === pane.activeTabId)
    ?? pane.tabs[0]
    ?? null;
  return { paneId: pane.id, tabId: tab?.id ?? null };
}

export function App() {
  const [host, setHost] = useState<HostStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [workspaces, setWorkspaces] = useState<WorkspaceRecord[]>([]);
  const [conversations, setConversations] = useState<ConversationsDocument>(
    createEmptyConversationsDocument,
  );
  const [discoveredSessions, setDiscoveredSessions] = useState<CliSessionSummary[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [conversationsError, setConversationsError] = useState<string | null>(null);
  const [cliTools, setCliTools] = useState<CliToolStatus[]>(() => (
    CLI_TOOL_DEFINITIONS.map((tool) => ({
      ...tool,
      available: false,
      path: null,
    }))
  ));
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [layout, setLayout] = useState<LayoutDocument>(() => createEmptyLayout());
  const [savedLayout, setSavedLayout] = useState<LayoutDocument | null>(null);
  const [invalidWorkspaceIds, setInvalidWorkspaceIds] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [workspaceDialog, setWorkspaceDialog] = useState<{
    workspace: WorkspaceRecord | null;
    suggestedName: string;
  } | null>(null);
  const [pendingDeleteWorkspace, setPendingDeleteWorkspace] = useState<WorkspaceRecord | null>(null);
  const [pendingDeleteConversation, setPendingDeleteConversation] = useState<ManagedCliSession | null>(null);
  const [deletingConversation, setDeletingConversation] = useState(false);
  const [retryingHost, setRetryingHost] = useState(false);
  const [fitSignal, setFitSignal] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  const workspacesRef = useRef<WorkspaceRecord[]>([]);
  const activeWorkspaceIdRef = useRef<string | null>(null);
  const layoutRef = useRef<LayoutDocument>(createEmptyLayout());
  const savedLayoutRef = useRef<LayoutDocument | null>(null);
  const invalidWorkspaceIdsRef = useRef<Set<string>>(new Set());
  const settingsRef = useRef(settings);
  const conversationsRef = useRef(conversations);
  const hostRef = useRef<HostStatus | null>(host);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const workspaceSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settingsSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const conversationsSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionsRequestRef = useRef(0);
  const sessionsQueryRef = useRef<string | null>(null);
  const lastConfigErrorRef = useRef(0);
  const actionsRef = useRef<{
    addTerminal: () => void;
    closeActiveTab: () => void;
  }>({
    addTerminal: () => {},
    closeActiveTab: () => {},
  });
  settingsRef.current = settings;
  conversationsRef.current = conversations;
  hostRef.current = host;

  const showToast = (message: string): void => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 4_000);
  };

  const refreshCliTools = async (): Promise<void> => {
    try {
      setCliTools(await discoverCliTools());
    } catch (error) {
      const apiError = toApiError(error);
      diagnosticsService.record('warn', apiError.code, apiError.message);
    }
  };

  const refreshCliSessions = async (
    workspaceId: string | null = activeWorkspaceIdRef.current,
  ): Promise<void> => {
    const requestId = sessionsRequestRef.current + 1;
    sessionsRequestRef.current = requestId;
    const workspace = workspaceId
      ? workspacesRef.current.find((item) => item.id === workspaceId) ?? null
      : null;
    const directory = workspace?.directory?.trim() ?? '';
    const queryKey = `${workspaceId ?? ''}\0${directory}`;
    if (sessionsQueryRef.current !== queryKey) {
      sessionsQueryRef.current = queryKey;
      setDiscoveredSessions([]);
    }
    if (!directory) {
      setDiscoveredSessions([]);
      setConversationsError(null);
      setConversationsLoading(false);
      return;
    }
    setConversationsLoading(true);
    setConversationsError(null);
    try {
      const sessions = await listCliSessions(directory);
      if (requestId !== sessionsRequestRef.current) {
        return;
      }
      setDiscoveredSessions(sessions);
    } catch (error) {
      if (requestId !== sessionsRequestRef.current) {
        return;
      }
      const apiError = toApiError(error);
      setDiscoveredSessions([]);
      setConversationsError(apiError.message);
      diagnosticsService.record('warn', apiError.code, apiError.message);
    } finally {
      if (requestId === sessionsRequestRef.current) {
        setConversationsLoading(false);
      }
    }
  };

  const reportConfigError = (error: unknown): void => {
    const now = Date.now();
    if (now - lastConfigErrorRef.current < 5_000) {
      return;
    }
    lastConfigErrorRef.current = now;
    const apiError = toApiError(error);
    diagnosticsService.record('warn', apiError.code, apiError.message);
    showToast(`配置保存失败：${apiError.message}`);
  };

  const applyWorkspaces = (next: WorkspaceRecord[]): void => {
    workspacesRef.current = next;
    setWorkspaces(next);
  };

  const applyActiveWorkspace = (next: string | null): void => {
    activeWorkspaceIdRef.current = next;
    setActiveWorkspaceId(next);
  };

  const applyLayout = (next: LayoutDocument): void => {
    layoutRef.current = next;
    setLayout(next);
  };

  const applyConversations = (next: ConversationsDocument): void => {
    conversationsRef.current = next;
    setConversations(next);
  };

  const applySavedLayout = (next: LayoutDocument | null): void => {
    savedLayoutRef.current = next;
    setSavedLayout(next);
  };

  const markDirectoryHealth = (workspaceId: string, valid: boolean): void => {
    const current = invalidWorkspaceIdsRef.current;
    const next = new Set(current);
    if (valid) {
      next.delete(workspaceId);
    } else {
      next.add(workspaceId);
    }
    if (next.size === current.size && [...next].every((id) => current.has(id))) {
      return;
    }
    invalidWorkspaceIdsRef.current = next;
    setInvalidWorkspaceIds(next);
  };

  const checkWorkspaceDirectories = async (
    list: WorkspaceRecord[],
    cancelled: () => boolean = () => false,
  ): Promise<void> => {
    const results = await Promise.all(list.map(async (workspace) => {
      if (!workspace.directory) {
        return { workspaceId: workspace.id, valid: true };
      }
      try {
        await validateDirectory(workspace.directory);
        return { workspaceId: workspace.id, valid: true };
      } catch {
        return { workspaceId: workspace.id, valid: false };
      }
    }));
    if (cancelled()) {
      return;
    }
    const invalid = new Set(
      results.filter((result) => !result.valid).map((result) => result.workspaceId),
    );
    invalidWorkspaceIdsRef.current = invalid;
    setInvalidWorkspaceIds(invalid);
  };

  const commitGlobalLayout = (nextLayout: LayoutDocument): void => {
    applyLayout(nextLayout);
    applySavedLayout(cloneLayoutDocument(nextLayout));
  };

  useEffect(() => {
    let active = true;
    const unsubscribe = terminalService.onHostStatus((status) => {
      if (active) {
        hostRef.current = status;
        setHost(status);
      }
    });
    void terminalService
      .init()
      .then(() => terminalService.hostStatus())
      .then((status) => {
        if (active) {
          hostRef.current = status;
          setHost(status);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    void refreshCliTools();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      loadSettings(),
      loadWorkspaces(),
      loadLegacyLayout(),
      loadConversations(),
    ]).then(([settingsResult, workspacesResult, legacyResult, conversationsResult]) => {
      if (cancelled) {
        return;
      }
      const nextSettings = settingsResult.settings ?? DEFAULT_SETTINGS;
      setSettings(nextSettings);
      settingsRef.current = nextSettings;
      const nextConversations = conversationsResult.document
        ?? createEmptyConversationsDocument();
      applyConversations(nextConversations);

      const warnings = [
        settingsResult.warning,
        workspacesResult.warning,
        conversationsResult.warning,
      ]
        .filter((warning): warning is string => Boolean(warning));
      let nextWorkspaces: WorkspaceRecord[];
      let nextActive: string | null;
      let nextSavedLayout: LayoutDocument | null;

      if (workspacesResult.document) {
        nextWorkspaces = workspacesResult.document.workspaces;
        nextActive = workspacesResult.document.activeWorkspaceId;
        nextSavedLayout = workspacesResult.document.savedLayout;
      } else {
        const defaultWorkspace = createWorkspace(
          createId('workspace'),
          '默认工作区',
          null,
        );
        nextSavedLayout = legacyResult.layout
          ? assignWorkspaceToLayout(legacyResult.layout, defaultWorkspace.id)
          : null;
        nextWorkspaces = [defaultWorkspace];
        nextActive = defaultWorkspace.id;
        if (legacyResult.warning) {
          warnings.push(legacyResult.warning);
        }
      }

      const sessionLimit = hostRef.current?.maxSessions ?? DEFAULT_SESSION_LIMIT;
      const startup = prepareStartupLayout(nextSavedLayout, sessionLimit);
      if (startup.skippedReason === 'limit') {
        warnings.push(
          `上次布局包含 ${startup.terminalCount} 个会话，超过当前上限 ${sessionLimit}，未自动恢复`,
        );
      }

      workspacesRef.current = nextWorkspaces;
      activeWorkspaceIdRef.current = nextActive;
      savedLayoutRef.current = nextSavedLayout;
      layoutRef.current = startup.layout;
      setWorkspaces(nextWorkspaces);
      setActiveWorkspaceId(nextActive);
      setSavedLayout(nextSavedLayout);
      setLayout(startup.layout);
      setLoaded(true);
      if (warnings.length > 0) {
        showToast(warnings.join('；'));
      }
      void checkWorkspaceDirectories(nextWorkspaces, () => cancelled);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!loaded) {
      return;
    }
    const timer = setTimeout(() => {
      workspaceSaveTimerRef.current = null;
      void saveWorkspaces(
        workspacesRef.current,
        activeWorkspaceIdRef.current,
        savedLayoutRef.current,
      ).catch(reportConfigError);
    }, 300);
    workspaceSaveTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (workspaceSaveTimerRef.current === timer) {
        workspaceSaveTimerRef.current = null;
      }
    };
  }, [workspaces, activeWorkspaceId, savedLayout, loaded]);

  useEffect(() => {
    if (!loaded) {
      return;
    }
    const timer = setTimeout(() => {
      settingsSaveTimerRef.current = null;
      void saveSettings(settings).catch(reportConfigError);
    }, 300);
    settingsSaveTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (settingsSaveTimerRef.current === timer) {
        settingsSaveTimerRef.current = null;
      }
    };
  }, [loaded, settings]);

  useEffect(() => {
    if (!loaded) {
      return;
    }
    const timer = setTimeout(() => {
      conversationsSaveTimerRef.current = null;
      void saveConversations(conversationsRef.current).catch(reportConfigError);
    }, 300);
    conversationsSaveTimerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (conversationsSaveTimerRef.current === timer) {
        conversationsSaveTimerRef.current = null;
      }
    };
  }, [loaded, conversations]);

  useEffect(() => {
    if (!loaded) {
      return;
    }
    void refreshCliSessions(activeWorkspaceId);
  }, [activeWorkspaceId, loaded, workspaces]);

  useEffect(() => {
    if (!loaded) {
      return;
    }
    let lastCliToolsRefresh = 0;
    const refreshCliDiscovery = (): void => {
      const now = Date.now();
      if (now - lastCliToolsRefresh < 1_000) {
        return;
      }
      lastCliToolsRefresh = now;
      void refreshCliTools();
    };
    const refreshOnFocus = (): void => {
      refreshCliDiscovery();
      if (activeWorkspaceIdRef.current) {
        void refreshCliSessions();
      }
    };
    const refreshOnVisible = (): void => {
      if (document.visibilityState === 'visible') {
        refreshCliDiscovery();
        if (activeWorkspaceIdRef.current) {
          void refreshCliSessions();
        }
      }
    };
    window.addEventListener('focus', refreshOnFocus);
    document.addEventListener('visibilitychange', refreshOnVisible);
    return () => {
      window.removeEventListener('focus', refreshOnFocus);
      document.removeEventListener('visibilitychange', refreshOnVisible);
      sessionsRequestRef.current += 1;
    };
  }, [loaded]);

  useEffect(() => {
    if (!loaded) {
      return;
    }
    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    let closing = false;

    const flushConfig = async (): Promise<void> => {
      if (workspaceSaveTimerRef.current !== null) {
        clearTimeout(workspaceSaveTimerRef.current);
        workspaceSaveTimerRef.current = null;
      }
      if (settingsSaveTimerRef.current !== null) {
        clearTimeout(settingsSaveTimerRef.current);
        settingsSaveTimerRef.current = null;
      }
      if (conversationsSaveTimerRef.current !== null) {
        clearTimeout(conversationsSaveTimerRef.current);
        conversationsSaveTimerRef.current = null;
      }
      await Promise.allSettled([
        saveSettings(settingsRef.current),
        saveWorkspaces(
          workspacesRef.current,
          activeWorkspaceIdRef.current,
          savedLayoutRef.current,
        ),
        saveConversations(conversationsRef.current),
      ]);
    };

    const flushConfigWithTimeout = async (): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          flushConfig(),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 1_500);
          }),
        ]);
      } finally {
        if (timer !== null) {
          clearTimeout(timer);
        }
      }
    };

    const onPageHide = (): void => {
      void flushConfig();
    };
    window.addEventListener('pagehide', onPageHide);
    if ('__TAURI_INTERNALS__' in window) {
      void Promise.all([
        import('@tauri-apps/api/event'),
        import('@tauri-apps/api/core'),
      ])
        .then(async ([{ listen }, { invoke }]) => {
          if (cancelled) {
            return;
          }
          const stops = await Promise.all([
            listen('app://window-hidden', () => {
              if (!cancelled) {
                void flushConfig();
              }
            }),
            listen('app://quit-requested', async () => {
              if (cancelled || closing) {
                return;
              }
              closing = true;
              try {
                await flushConfigWithTimeout();
              } finally {
                await invoke('app_quit').catch(() => {});
              }
            }),
          ]);
          if (cancelled) {
            for (const stop of stops) {
              stop();
            }
          } else {
            unlisteners.push(...stops);
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      window.removeEventListener('pagehide', onPageHide);
      for (const stop of unlisteners) {
        stop();
      }
    };
  }, [loaded]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const activateWorkspace = (workspaceId: string): void => {
    if (!workspacesRef.current.some((workspace) => workspace.id === workspaceId)) {
      return;
    }
    if (activeWorkspaceIdRef.current !== workspaceId) {
      activeWorkspaceIdRef.current = workspaceId;
      setActiveWorkspaceId(workspaceId);
    }
  };

  const resolveWorkspaceCwd = async (
    workspace: WorkspaceRecord,
  ): Promise<string | null> => {
    if (workspace.directory) {
      try {
        const resolved = await validateDirectory(workspace.directory);
        markDirectoryHealth(workspace.id, true);
        return resolved;
      } catch {
        markDirectoryHealth(workspace.id, false);
        showToast('工作区目录不可用，将使用系统默认目录');
      }
    }
    return null;
  };

  const openTerminal = async (
    workspaceId: string,
    profile: TerminalProfile,
    targetPaneId?: string,
    options?: {
      title?: string;
      cliConversationId?: string | null;
      dockZone?: DockZone;
    },
  ): Promise<void> => {
    const workspace = workspacesRef.current.find(
      (item) => item.id === workspaceId,
    );
    if (!workspace) {
      return;
    }
    const limit = hostRef.current?.maxSessions ?? DEFAULT_SESSION_LIMIT;
    if (countTerminals(layoutRef.current.root) >= limit) {
      showToast(`已达到终端会话上限 ${limit}`);
      return;
    }

    const cwd = await resolveWorkspaceCwd(workspace);
    if (!workspacesRef.current.some((item) => item.id === workspaceId)) {
      return;
    }
    if (countTerminals(layoutRef.current.root) >= limit) {
      showToast(`已达到终端会话上限 ${limit}`);
      return;
    }

    const currentLayout = layoutRef.current;
    const requestedPane = targetPaneId
      ? findPane(currentLayout.root, targetPaneId)
      : null;
    if (options?.dockZone !== undefined && targetPaneId && !requestedPane) {
      showToast('目标窗格已关闭，请重新拖放会话');
      return;
    }
    const paneId = requestedPane?.id
      ?? currentLayout.activePaneId
      ?? listPanes(currentLayout.root)[0]?.id
      ?? null;
    const existingTitles = listTabs(currentLayout.root).map(({ tab }) => tab.title);
    const newTab = createTerminalTab({
      id: createId('tab'),
      profile,
      cwd,
      title: options?.title?.trim().slice(0, 200)
        || nextTerminalTitle(profile, existingTitles),
      workspaceId,
      cliConversationId: options?.cliConversationId ?? null,
    });
    const added = addTab(
      currentLayout.root,
      paneId,
      newTab,
      () => createId('pane'),
    );
    if (!added.ok || !added.root) {
      showToast(added.error ?? '无法创建终端');
      return;
    }
    let nextRoot = added.root;
    let nextActivePaneId = added.paneId;
    if (
      options?.dockZone
      && options.dockZone !== 'center'
      && added.paneId
    ) {
      const docked = dockTab(
        added.root,
        newTab.id,
        added.paneId,
        options.dockZone,
        () => createId('pane'),
        () => createId('split'),
      );
      if (!docked.ok || !docked.root) {
        showToast(docked.error ?? '无法分屏打开智能体会话');
        return;
      }
      nextRoot = docked.root;
      nextActivePaneId = docked.activePaneId;
    }
    commitGlobalLayout({
      ...currentLayout,
      version: 2,
      root: nextRoot,
      activePaneId: nextActivePaneId,
    });
    activateWorkspace(workspaceId);
    setFitSignal((value) => value + 1);
  };

  const closeTab = (tabId: string): void => {
    const currentLayout = layoutRef.current;
    const located = findTab(currentLayout.root, tabId);
    const result = removeTab(currentLayout.root, tabId);
    if (!result.removed) {
      return;
    }
    if (located?.tab.sessionId) {
      const sessionId = located.tab.sessionId;
      void terminalService.kill(sessionId).catch((error: unknown) => {
        const apiError = toApiError(error);
        diagnosticsService.record(
          'warn',
          apiError.code,
          `failed to close session: ${apiError.message}`,
          sessionId,
        );
      });
    }
    commitGlobalLayout({
      ...currentLayout,
      root: result.root,
      activePaneId: result.activePaneId,
    });
    setFitSignal((value) => value + 1);
  };

  const isTabOpen = (tabId: string): boolean => Boolean(findTab(layoutRef.current.root, tabId));

  const activateTab = (
    paneId: string,
    tabId: string,
  ): void => {
    const currentLayout = layoutRef.current;
    const pane = findPane(currentLayout.root, paneId);
    if (!pane || !pane.tabs.some((tab) => tab.id === tabId)) {
      return;
    }
    const located = findTab(currentLayout.root, tabId);
    if (located?.tab.workspaceId) {
      activateWorkspace(located.tab.workspaceId);
    }
    if (currentLayout.activePaneId === paneId && pane.activeTabId === tabId) {
      return;
    }
    const nextRoot = activateTabInPane(currentLayout.root, paneId, tabId);
    commitGlobalLayout({
      ...currentLayout,
      root: nextRoot,
      activePaneId: paneId,
    });
  };

  const renameTab = (
    tabId: string,
    title: string,
  ): void => {
    const currentLayout = layoutRef.current;
    const nextRoot = updateTab(currentLayout.root, tabId, (tab) => ({
      ...tab,
      title,
      titleCustom: true,
    }));
    if (nextRoot === currentLayout.root) {
      return;
    }
    commitGlobalLayout({ ...currentLayout, root: nextRoot });
  };

  const applyShellTitle = (
    tabId: string,
    title: string,
  ): void => {
    const currentLayout = layoutRef.current;
    const located = findTab(currentLayout.root, tabId);
    if (!located || located.tab.titleCustom || located.tab.title === title) {
      return;
    }
    const nextRoot = updateTab(currentLayout.root, tabId, (tab) => ({ ...tab, title }));
    commitGlobalLayout({ ...currentLayout, root: nextRoot });
  };

  const updateTabSession = (
    tabId: string,
    sessionId: string | null,
  ): void => {
    const currentLayout = layoutRef.current;
    const located = findTab(currentLayout.root, tabId);
    if (!located || located.tab.sessionId === sessionId) {
      return;
    }
    const nextRoot = updateTab(currentLayout.root, tabId, (tab) => ({ ...tab, sessionId }));
    applyLayout({ ...currentLayout, root: nextRoot });
    if (sessionId === null && located.tab.profile !== 'shell') {
      window.setTimeout(() => {
        void refreshCliSessions();
      }, 500);
    }
  };

  const isConversationBound = (
    tabId: string,
    provider: CliConversationProvider,
    externalId: string,
  ): boolean => listTabs(layoutRef.current.root).some(({ tab }) => (
    tab.id !== tabId
    && tab.profile === provider
    && tab.cliConversationId === externalId
  ));

  const bindTabConversation = (
    tabId: string,
    conversationId: string,
  ): boolean => {
    if (!isSafeCliConversationId(conversationId)) {
      return false;
    }
    const currentLayout = layoutRef.current;
    const located = findTab(currentLayout.root, tabId);
    if (
      !located
      || located.tab.cliConversationId !== null
      || !isCliConversationProvider(located.tab.profile)
      || isConversationBound(tabId, located.tab.profile, conversationId)
    ) {
      return false;
    }
    const nextRoot = updateTab(currentLayout.root, tabId, (tab) => ({
      ...tab,
      cliConversationId: conversationId,
    }));
    if (nextRoot === currentLayout.root) {
      return false;
    }
    applyLayout({ ...currentLayout, root: nextRoot });
    const saved = savedLayoutRef.current;
    if (saved) {
      const savedRoot = updateTab(saved.root, tabId, (tab) => (
        tab.cliConversationId === null
          ? { ...tab, cliConversationId: conversationId }
          : tab
      ));
      if (savedRoot !== saved.root) {
        applySavedLayout({ ...saved, root: savedRoot });
      }
    }
    return true;
  };

  const patchConversation = (
    session: ManagedCliSession,
    patch: ConversationPreferencePatch,
  ): void => {
    applyConversations(updateConversationPreference(
      conversationsRef.current,
      session.provider,
      session.externalId,
      patch,
    ));
  };

  const renameConversation = (
    session: ManagedCliSession,
    alias: string,
  ): void => {
    patchConversation(session, { alias });
    const nextTitle = alias.trim().slice(0, 200) || session.title;
    let root = layoutRef.current.root;
    let changed = false;
    for (const { tab } of listTabs(root)) {
      if (
        tab.profile !== session.provider
        || tab.cliConversationId !== session.externalId
        || tab.titleCustom
        || tab.title === nextTitle
      ) {
        continue;
      }
      root = updateTab(root, tab.id, (current) => ({
        ...current,
        title: nextTitle,
      }));
      changed = true;
    }
    if (changed) {
      commitGlobalLayout({ ...layoutRef.current, root });
    }
  };

  const openConversation = (session: ManagedCliSession): void => {
    patchConversation(session, { lastOpenedAt: new Date().toISOString() });
    const existing = listTabs(layoutRef.current.root).find(({ tab }) => (
      tab.profile === session.provider
      && tab.cliConversationId === session.externalId
    ));
    if (existing) {
      activateTab(existing.pane.id, existing.tab.id);
      return;
    }
    const workspaceId = activeWorkspaceIdRef.current;
    if (!workspaceId) {
      showToast('请先新建工作区');
      return;
    }
    void openTerminal(
      workspaceId,
      session.provider,
      undefined,
      {
        title: session.displayTitle,
        cliConversationId: session.externalId,
      },
    );
  };

  const requestDeleteConversation = (session: ManagedCliSession): void => {
    const isOpen = listTabs(layoutRef.current.root).some(({ tab }) => (
      tab.profile === session.provider
      && tab.cliConversationId === session.externalId
    ));
    if (isOpen) {
      showToast('该会话已在终端中打开，请先关闭对应终端再永久删除');
      return;
    }
    setPendingDeleteConversation(session);
  };

  const confirmDeleteConversation = async (): Promise<void> => {
    const target = pendingDeleteConversation;
    if (!target || deletingConversation) {
      return;
    }
    setDeletingConversation(true);
    try {
      await deleteCliSession(target.provider, target.externalId);
      applyConversations(removeConversationPreference(
        conversationsRef.current,
        target.provider,
        target.externalId,
      ));
      setPendingDeleteConversation(null);
      showToast('已永久删除本机 CLI 历史会话');
      void refreshCliSessions();
    } catch (error) {
      const apiError = toApiError(error);
      diagnosticsService.record('error', apiError.code, apiError.message);
      showToast(`永久删除失败：${apiError.message}`);
    } finally {
      setDeletingConversation(false);
    }
  };

  const dockGlobalTab = (
    tabId: string,
    targetPaneId: string,
    zone: DockZone,
  ): void => {
    const currentLayout = layoutRef.current;
    const result = dockTab(
      currentLayout.root,
      tabId,
      targetPaneId,
      zone,
      () => createId('pane'),
      () => createId('split'),
    );
    if (!result.ok || !result.root) {
      showToast(result.error ?? '无法移动终端标签');
      return;
    }
    commitGlobalLayout({
      ...currentLayout,
      root: result.root,
      activePaneId: result.activePaneId,
    });
    setFitSignal((value) => value + 1);
  };

  const resizeSplit = (
    splitId: string,
    sizes: number[],
  ): void => {
    const currentLayout = layoutRef.current;
    const nextRoot = updateSplitSizes(currentLayout.root, splitId, sizes);
    if (nextRoot === currentLayout.root) {
      return;
    }
    commitGlobalLayout({ ...currentLayout, root: nextRoot });
  };

  const finishResize = (): void => {
    setFitSignal((value) => value + 1);
  };

  const saveWorkspaceDialog = async (
    name: string,
    directory: string | null,
  ): Promise<void> => {
    const editing = workspaceDialog?.workspace ?? null;
    if (editing) {
      const timestamp = new Date().toISOString();
      const next = workspacesRef.current.map((workspace) => (
        workspace.id === editing.id
          ? { ...workspace, name, directory, updatedAt: timestamp }
          : workspace
      ));
      applyWorkspaces(next);
      markDirectoryHealth(editing.id, true);
    } else {
      const workspace = createWorkspace(
        createId('workspace'),
        name,
        directory,
      );
      applyWorkspaces([...workspacesRef.current, workspace]);
      applyActiveWorkspace(workspace.id);
      markDirectoryHealth(workspace.id, true);
    }
    setWorkspaceDialog(null);
  };

  const confirmDeleteWorkspace = (): void => {
    const target = pendingDeleteWorkspace;
    if (!target) {
      return;
    }
    const previous = workspacesRef.current;
    const targetIndex = previous.findIndex((workspace) => workspace.id === target.id);
    const nextWorkspaces = previous.filter((workspace) => workspace.id !== target.id);
    applyWorkspaces(nextWorkspaces);
    applyLayout(detachWorkspaceFromLayout(layoutRef.current, target.id));
    applySavedLayout(
      savedLayoutRef.current
        ? detachWorkspaceFromLayout(savedLayoutRef.current, target.id)
        : null,
    );
    markDirectoryHealth(target.id, true);

    if (activeWorkspaceIdRef.current === target.id) {
      const nextIndex = Math.min(
        Math.max(targetIndex, 0),
        Math.max(nextWorkspaces.length - 1, 0),
      );
      applyActiveWorkspace(nextWorkspaces[nextIndex]?.id ?? null);
    }
    setPendingDeleteWorkspace(null);
    setFitSignal((value) => value + 1);
  };

  const closeActiveTab = (): void => {
    const { tabId } = activeTabIdFor(layoutRef.current);
    if (tabId) {
      closeTab(tabId);
    }
  };

  const addActiveTerminal = (): void => {
    const workspaceId = activeWorkspaceIdRef.current;
    if (workspaceId) {
      void openTerminal(workspaceId, 'shell');
    }
  };

  actionsRef.current = {
    addTerminal: addActiveTerminal,
    closeActiveTab,
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (showAbout) {
          setShowAbout(false);
          return;
        }
        if (showSettings) {
          setShowSettings(false);
          return;
        }
        if (showDiagnostics) {
          setShowDiagnostics(false);
          return;
        }
        if (pendingDeleteWorkspace) {
          setPendingDeleteWorkspace(null);
          return;
        }
        if (pendingDeleteConversation) {
          setPendingDeleteConversation(null);
          return;
        }
      }
      if (
        showSettings
        || showDiagnostics
        || showAbout
        || workspaceDialog
        || pendingDeleteWorkspace
        || pendingDeleteConversation
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (!matchesGlobalShortcut(event, key, navigator.platform)) {
        return;
      }
      if (key === 't') {
        event.preventDefault();
        actionsRef.current.addTerminal();
      } else if (key === 'w') {
        event.preventDefault();
        actionsRef.current.closeActiveTab();
      } else if (key === ',') {
        event.preventDefault();
        setShowSettings(true);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    pendingDeleteConversation,
    pendingDeleteWorkspace,
    showAbout,
    showDiagnostics,
    showSettings,
    workspaceDialog,
  ]);

  const hostText = describeHost(host);
  const sessionLimit = host?.maxSessions ?? DEFAULT_SESSION_LIMIT;
  const runtimeCounts: Record<string, number> = {};
  const snapshotCounts: Record<string, number> = {};
  for (const workspace of workspaces) {
    runtimeCounts[workspace.id] = workspaceTerminalCount(layout, workspace.id);
    snapshotCounts[workspace.id] = workspaceTerminalCount(savedLayout, workspace.id);
  }
  const totalRuntimeCount = countTerminals(layout.root);
  const isLimitReached = totalRuntimeCount >= sessionLimit;
  const canRetryHost = Boolean(
    host && !host.running && (host.lastError || host.manualRetryRequired),
  );
  const activeWorkspace = workspaces.find(
    (workspace) => workspace.id === activeWorkspaceId,
  ) ?? null;
  const hasRuntimeTerminals = Boolean(layout.root && countTerminals(layout.root) > 0);
  const snapshotCount = savedLayout ? countTerminals(savedLayout.root) : 0;
  const workspaceNames = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
  const workspaceLabelFor = (workspaceId: string | null): string => (
    workspaceId ? workspaceNames.get(workspaceId) ?? '未分组' : '未分组'
  );
  const offeredCliTools = visibleCliTools(cliTools);
  const managedConversations = applyConversationPreferences(
    discoveredSessions,
    conversations,
  );
  const openConversationKeys = new Set<string>();
  const activeConversationTabId = activeTabIdFor(layout).tabId;
  let activeConversationKey: string | null = null;
  for (const { tab } of listTabs(layout.root)) {
    if (
      !tab.cliConversationId
      || !isCliConversationProvider(tab.profile)
    ) {
      continue;
    }
    const key = conversationKey(tab.profile, tab.cliConversationId);
    openConversationKeys.add(key);
    if (tab.id === activeConversationTabId) {
      activeConversationKey = key;
    }
  }

  const dropConversationIntoPane = (
    payload: CliConversationDragPayload,
    targetPaneId: string,
    zone: DockZone,
  ): void => {
    const session = managedConversations.find((item) => (
      item.provider === payload.provider && item.externalId === payload.externalId
    ));
    if (!session) {
      showToast('历史会话已不可用，请刷新后重试');
      return;
    }
    patchConversation(session, { lastOpenedAt: new Date().toISOString() });
    const existing = listTabs(layoutRef.current.root).find(({ tab }) => (
      tab.profile === session.provider
      && tab.cliConversationId === session.externalId
    ));
    if (existing) {
      if (existing.pane.id === targetPaneId && zone === 'center') {
        activateTab(existing.pane.id, existing.tab.id);
      } else {
        dockGlobalTab(existing.tab.id, targetPaneId, zone);
      }
      return;
    }
    const workspaceId = activeWorkspaceIdRef.current;
    if (!workspaceId) {
      showToast('请先新建工作区');
      return;
    }
    void openTerminal(workspaceId, session.provider, targetPaneId, {
      title: session.displayTitle,
      cliConversationId: session.externalId,
      dockZone: zone,
    });
  };

  const retryHost = async (): Promise<void> => {
    if (retryingHost) {
      return;
    }
    setRetryingHost(true);
    try {
      const status = await terminalService.retryHost();
      hostRef.current = status;
      setHost(status);
    } catch (error) {
      const apiError = toApiError(error);
      diagnosticsService.record('error', apiError.code, apiError.message);
      showToast(`重试 host 失败：${apiError.message}`);
      const status = await terminalService.hostStatus().catch(() => null);
      if (status) {
        hostRef.current = status;
        setHost(status);
      }
    } finally {
      setRetryingHost(false);
    }
  };

  return (
    <main className="app">
      <header className="toolbar">
        <div className="menubar-actions" aria-label="应用菜单">
          <button
            className="toolbar-button"
            type="button"
            onClick={() => setShowAbout(true)}
          >
            关于
          </button>
          <button
            className="toolbar-button"
            type="button"
            title={isMacPlatform(navigator.platform) ? '设置（⌘+,）' : '设置（Ctrl+Shift+,）'}
            onClick={() => setShowSettings(true)}
          >
            设置
          </button>
          <button
            className="toolbar-button"
            type="button"
            onClick={() => setShowDiagnostics(true)}
          >
            诊断
          </button>
        </div>
        <div className="toolbar-spacer" />
        <span className="session-count">
          {totalRuntimeCount} / {sessionLimit}
        </span>
        {canRetryHost ? (
          <button
            className="toolbar-button"
            type="button"
            onClick={() => void retryHost()}
            disabled={retryingHost}
          >
            {retryingHost ? '正在重试…' : '重试 host'}
          </button>
        ) : null}
        {hostText ? <span className="status" title={hostText}>{hostText}</span> : null}
      </header>

      <div className="app-body">
        <WorkspaceSidebar
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          runtimeCounts={runtimeCounts}
          snapshotCounts={snapshotCounts}
          invalidDirectories={invalidWorkspaceIds}
          cliTools={cliTools}
          conversationSessions={managedConversations}
          conversationsLoading={conversationsLoading}
          conversationsError={conversationsError}
          openConversationKeys={openConversationKeys}
          activeConversationKey={activeConversationKey}
          onCreate={() => setWorkspaceDialog({
            workspace: null,
            suggestedName: `工作区 ${workspaces.length + 1}`,
          })}
          onActivate={activateWorkspace}
          onOpenTerminal={(workspaceId, profile) => {
            void openTerminal(workspaceId, profile);
          }}
          onRefreshCliTools={() => {
            void refreshCliTools();
          }}
          onRefreshConversations={() => {
            void refreshCliSessions();
          }}
          onOpenConversation={openConversation}
          onRenameConversation={renameConversation}
          onToggleConversationPinned={(session) => {
            patchConversation(session, { pinned: !session.pinned });
          }}
          onToggleConversationHidden={(session) => {
            patchConversation(session, { hidden: !session.hidden });
          }}
          onDeleteConversation={requestDeleteConversation}
          onEdit={(workspace) => setWorkspaceDialog({
            workspace,
            suggestedName: workspace.name,
          })}
          onDelete={setPendingDeleteWorkspace}
        />

        <div className="workspace-main">
          {!loaded ? (
            <section className="workspace-loading">正在加载工作区与设置…</section>
          ) : workspaces.length === 0 && !hasRuntimeTerminals && snapshotCount === 0 ? (
            <section className="workspace-empty">
              <h2>还没有工作区</h2>
              <p>先新建一个工作区并选择工作目录，再在右侧会话区打开终端。</p>
              <div className="workspace-empty-actions">
                <button
                  className="toolbar-button toolbar-button--primary"
                  type="button"
                  onClick={() => setWorkspaceDialog({
                    workspace: null,
                    suggestedName: '工作区 1',
                  })}
                >
                  新建工作区
                </button>
              </div>
            </section>
          ) : hasRuntimeTerminals ? (
            <div className="workspace-host">
              <Workspace
                root={layout.root}
                activePaneId={layout.activePaneId}
                settings={settings}
                fitSignal={fitSignal}
                workspaceLabelFor={workspaceLabelFor}
                onActivateTab={activateTab}
                onAddTab={(paneId) => {
                  const workspaceId = activeWorkspaceIdRef.current;
                  if (!workspaceId) {
                    showToast('请先新建工作区');
                    return;
                  }
                  void openTerminal(workspaceId, 'shell', paneId);
                }}
                onCloseTab={closeTab}
                onRenameTab={renameTab}
                onShellTitle={applyShellTitle}
                onSessionChange={updateTabSession}
                onConversationChange={bindTabConversation}
                isConversationBound={isConversationBound}
                isTabOpen={isTabOpen}
                onDockTab={dockGlobalTab}
                onDropConversation={dropConversationIntoPane}
                onResizeSplit={resizeSplit}
                onResizeEnd={finishResize}
                onOpenSettings={() => setShowSettings(true)}
              />
            </div>
          ) : (
            <section className="workspace-empty">
              <span className="workspace-empty-kicker">
                {activeWorkspace ? '当前工作区' : '全局会话区'}
              </span>
              <h2>{activeWorkspace?.name ?? '全局会话区'}</h2>
              {activeWorkspace ? (
                <p
                  className="workspace-empty-path"
                  title={activeWorkspace.directory ?? '未选择目录'}
                >
                  {activeWorkspace.directory ?? '未选择工作目录，将使用系统默认目录'}
                  {invalidWorkspaceIds.has(activeWorkspace.id) ? ' · 目录不可用' : ''}
                </p>
              ) : null}
              <p>当前没有打开的终端。关闭主窗口会隐藏到系统托盘；退出后重新打开会自动恢复上次打开的会话布局。</p>
              <div className="workspace-empty-actions">
                {activeWorkspace ? (
                  <>
                    <button
                      className="toolbar-button toolbar-button--primary"
                      type="button"
                      disabled={isLimitReached}
                      onClick={() => void openTerminal(activeWorkspace.id, 'shell')}
                    >
                      新建终端
                    </button>
                    {offeredCliTools.map((tool) => (
                      <button
                        key={tool.id}
                        className="toolbar-button"
                        type="button"
                        title={tool.path ? `已检测到：${tool.path}` : `运行 ${tool.command}`}
                        disabled={isLimitReached}
                        onClick={() => void openTerminal(activeWorkspace.id, tool.id)}
                      >
                        {tool.name} 终端
                      </button>
                    ))}
                  </>
                ) : null}
              </div>
              {snapshotCount > 0 ? (
                <p className="workspace-empty-note">
                  上次布局保留了 {snapshotCount} 个会话，超过当前会话上限 {sessionLimit}，未自动恢复。
                </p>
              ) : null}
            </section>
          )}
        </div>
      </div>

      {toast ? (
        <div className="toast" role="status">
          {toast}
        </div>
      ) : null}
      {showAbout ? <AboutDialog onClose={() => setShowAbout(false)} /> : null}
      {showSettings ? (
        <SettingsDialog
          settings={settings}
          cliTools={cliTools}
          onRefreshCliTools={refreshCliTools}
          onSave={(nextSettings) => {
            setSettings(nextSettings);
            setShowSettings(false);
          }}
          onClose={() => setShowSettings(false)}
        />
      ) : null}
      {showDiagnostics ? (
        <DiagnosticsDialog host={host} onClose={() => setShowDiagnostics(false)} />
      ) : null}
      {workspaceDialog ? (
        <WorkspaceDialog
          key={workspaceDialog.workspace?.id ?? 'create-workspace'}
          workspace={workspaceDialog.workspace}
          suggestedName={workspaceDialog.suggestedName}
          onSave={saveWorkspaceDialog}
          onClose={() => setWorkspaceDialog(null)}
        />
      ) : null}
      {pendingDeleteWorkspace ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => setPendingDeleteWorkspace(null)}
        >
          <section
            className="dialog confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-delete-workspace-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2 id="confirm-delete-workspace-title">删除工作区</h2>
            <p>
              将移除“{pendingDeleteWorkspace.name}”的目录分组配置。
              {(runtimeCounts[pendingDeleteWorkspace.id] ?? 0) > 0
                ? `其中的 ${runtimeCounts[pendingDeleteWorkspace.id]} 个运行会话会继续保留，并显示为“未分组”。`
                : '相关联的历史会话会保留并显示为“未分组”。'}
              磁盘上的工作目录和文件不会被删除。
            </p>
            <footer className="dialog-actions">
              <button
                className="toolbar-button"
                type="button"
                onClick={() => setPendingDeleteWorkspace(null)}
              >
                取消
              </button>
              <button
                className="toolbar-button toolbar-button--danger"
                type="button"
                onClick={confirmDeleteWorkspace}
              >
                删除工作区
              </button>
            </footer>
          </section>
        </div>
      ) : null}
      {pendingDeleteConversation ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => {
            if (!deletingConversation) {
              setPendingDeleteConversation(null);
            }
          }}
        >
          <section
            className="dialog confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-delete-conversation-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2 id="confirm-delete-conversation-title">永久删除本机历史会话</h2>
            <p>
              将调用 {profileDisplayName(pendingDeleteConversation.provider)} 的官方删除命令，
              永久移除“{pendingDeleteConversation.displayTitle}”的 CLI 原生会话历史。
              此操作无法在 aiTerm 中恢复，也不会删除工作区文件。
            </p>
            <p>如果只是不想在左侧看到它，请取消后改用“隐藏（保留本机历史）”。</p>
            <footer className="dialog-actions">
              <button
                className="toolbar-button"
                type="button"
                disabled={deletingConversation}
                onClick={() => setPendingDeleteConversation(null)}
              >
                取消
              </button>
              <button
                className="toolbar-button toolbar-button--danger"
                type="button"
                disabled={deletingConversation}
                onClick={() => void confirmDeleteConversation()}
              >
                {deletingConversation ? '正在删除…' : '永久删除'}
              </button>
            </footer>
          </section>
        </div>
      ) : null}
    </main>
  );
}
