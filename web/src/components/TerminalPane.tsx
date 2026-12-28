import { useEffect, useRef, useState } from 'react';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import type { WebglAddon } from '@xterm/addon-webgl';
import {
  launchCommandForProfile,
  profileDisplayName,
  resumeCommandForProfile,
} from '../cliTools';
import type { TerminalTab } from '../layout/types';
import { TERMINAL_THEMES, type AppSettings } from '../settings';
import {
  CliAttentionMonitor,
  type CliAttentionEvent,
} from '../services/cliAttention';
import { cliNotificationService } from '../services/cliNotificationService';
import { diagnosticsService } from '../services/diagnostics';
import { terminalRegistry } from '../services/terminalRegistry';
import { terminalService, toApiError } from '../services/terminalService';
import {
  createSelectionAutoCopy,
  terminalClipboardAction,
} from '../terminalClipboard';
import type { CreateResult, SnapshotResult } from '../types';

export type PaneState = 'starting' | 'running' | 'exited' | 'failed';

interface TerminalPaneProps {
  tab: TerminalTab;
  settings: AppSettings;
  visible: boolean;
  active: boolean;
  fitSignal: number;
  restartSignal: number;
  onStateChange: (tabId: string, state: PaneState, meta: string) => void;
  onShellTitle: (tabId: string, title: string) => void;
  onSessionChange: (tabId: string, sessionId: string | null) => void;
  isTabOpen: (tabId: string) => boolean;
  onOpenSettings: () => void;
}

interface PaneNotice {
  kind: 'error' | 'exited';
  message: string;
}

interface PaneCallbacks {
  onStateChange: (tabId: string, state: PaneState, meta: string) => void;
  onShellTitle: (tabId: string, title: string) => void;
  onSessionChange: (tabId: string, sessionId: string | null) => void;
}

function isSessionGoneError(error: unknown): boolean {
  const code = toApiError(error).code;
  return code === 'SESSION_NOT_FOUND' || code === 'SESSION_EXITED';
}

export function TerminalPane({
  tab,
  settings,
  visible,
  active,
  fitSignal,
  restartSignal,
  onStateChange,
  onShellTitle,
  onSessionChange,
  isTabOpen,
  onOpenSettings,
}: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);
  const webglBlockedRef = useRef(false);
  const previousRendererModeRef = useRef(settings.rendererMode);
  const sessionIdRef = useRef<string | null>(null);
  const stateRef = useRef<PaneState>('starting');
  const metaRef = useRef('');
  const titleCustomRef = useRef(Boolean(tab.titleCustom));
  const tabRef = useRef(tab);
  const activeRef = useRef(active);
  const visibleRef = useRef(visible);
  const settingsRef = useRef(settings);
  const callbacksRef = useRef<PaneCallbacks>({
    onStateChange,
    onShellTitle,
    onSessionChange,
  });
  const startSessionRef = useRef<(restart: boolean) => void>(() => {});
  const syncSizeRef = useRef<(force: boolean) => void>(() => {});
  const restartSignalRef = useRef(restartSignal);
  const [notice, setNotice] = useState<PaneNotice | null>(null);

  settingsRef.current = settings;
  titleCustomRef.current = Boolean(tab.titleCustom);
  tabRef.current = tab;
  activeRef.current = active;
  visibleRef.current = visible;
  callbacksRef.current = {
    onStateChange,
    onShellTitle,
    onSessionChange,
  };

  const updatePaneState = (nextState: PaneState, nextMeta = metaRef.current): void => {
    stateRef.current = nextState;
    metaRef.current = nextMeta;
    callbacksRef.current.onStateChange(tab.id, nextState, nextMeta);
  };

  useEffect(() => {
    let disposed = false;
    let generation = 0;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    let titleTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingTitle = '';
    let lastCols = 0;
    let lastRows = 0;
    let inputEnabled = false;
    let detachRegistry: (() => void) | null = null;
    let inputDisposable: { dispose(): void } | null = null;
    let titleDisposable: { dispose(): void } | null = null;
    let selectionDisposable: { dispose(): void } | null = null;
    let selectionEndListener: (() => void) | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let terminal: Terminal | null = null;
    let fit: FitAddon | null = null;
    const attentionMonitor = new CliAttentionMonitor({
      sessionId: () => sessionIdRef.current,
      isRunning: () => stateRef.current === 'running',
      write: (sessionId, data) => {
        void terminalService.write(sessionId, data).catch((error: unknown) => {
          const apiError = toApiError(error);
          diagnosticsService.record(
            'warn',
            apiError.code,
            `terminal response failed: ${apiError.message}`,
            sessionId,
          );
        });
      },
      onAttention: (event: CliAttentionEvent) => {
        const currentTab = tabRef.current;
        void cliNotificationService.notify(event, {
          sessionId: sessionIdRef.current ?? `tab:${currentTab.id}`,
          tabId: currentTab.id,
          tabTitle: currentTab.title,
          profileName: profileDisplayName(currentTab.profile),
          tabForeground: visibleRef.current && activeRef.current,
          enabled: settingsRef.current.systemNotifications,
        });
      },
    });

    const syncSize = (force: boolean): void => {
      if (disposed || !terminal || !fit) {
        return;
      }
      const container = containerRef.current;
      if (!container || container.clientWidth <= 0 || container.clientHeight <= 0) {
        return;
      }
      fit.fit();
      const cols = Math.max(1, terminal.cols);
      const rows = Math.max(1, terminal.rows);
      if (!force && cols === lastCols && rows === lastRows) {
        return;
      }
      lastCols = cols;
      lastRows = rows;
      const sessionId = sessionIdRef.current;
      if (sessionId) {
        void terminalService.resize(sessionId, cols, rows).catch((error: unknown) => {
          const apiError = toApiError(error);
          if (apiError.code !== 'SESSION_EXITED' && apiError.code !== 'SESSION_NOT_FOUND') {
            diagnosticsService.record(
              'warn',
              apiError.code,
              `resize failed: ${apiError.message}`,
              sessionId,
            );
          }
        });
      }
    };
    syncSizeRef.current = syncSize;

    const scheduleSync = (delayMs = 50): void => {
      if (disposed) {
        return;
      }
      if (resizeTimer !== null) {
        clearTimeout(resizeTimer);
      }
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        syncSize(false);
      }, delayMs);
    };

    const detachWebgl = (): void => {
      const addon = webglRef.current;
      webglRef.current = null;
      if (addon) {
        try {
          addon.dispose();
        } catch {
          // xterm already disposed the addon during teardown.
        }
      }
    };

    const attachWebgl = async (): Promise<void> => {
      if (
        disposed ||
        !terminal ||
        webglRef.current ||
        webglBlockedRef.current ||
        settingsRef.current.rendererMode !== 'auto'
      ) {
        return;
      }
      const detection = detectWebgl2();
      if (!detection.available) {
        webglBlockedRef.current = true;
        diagnosticsService.record(
          'info',
          'WEBGL_FALLBACK',
          `DOM renderer selected: ${detection.reason}`,
          sessionIdRef.current,
        );
        return;
      }
      try {
        const { WebglAddon: Webgl } = await import('@xterm/addon-webgl');
        if (
          disposed ||
          !terminal ||
          webglRef.current ||
          webglBlockedRef.current ||
          settingsRef.current.rendererMode !== 'auto'
        ) {
          return;
        }
        const addon = new Webgl();
        addon.onContextLoss(() => {
          webglBlockedRef.current = true;
          diagnosticsService.record(
            'warn',
            'WEBGL_CONTEXT_LOST',
            'WebGL context lost; switched to DOM renderer',
            sessionIdRef.current,
          );
          if (webglRef.current === addon) {
            webglRef.current = null;
            addon.dispose();
          }
          requestAnimationFrame(() => syncSize(true));
        });
        terminal.loadAddon(addon);
        webglRef.current = addon;
        requestAnimationFrame(() => syncSize(true));
      } catch (error) {
        webglBlockedRef.current = true;
        diagnosticsService.record(
          'warn',
          'WEBGL_LOAD_FAILED',
          `WebGL addon failed; using DOM renderer: ${toApiError(error).message}`,
          sessionIdRef.current,
        );
      }
    };

    const detachCurrentSession = (): string | null => {
      inputDisposable?.dispose();
      inputDisposable = null;
      if (detachRegistry) {
        detachRegistry();
        detachRegistry = null;
      }
      const previousSession = sessionIdRef.current;
      sessionIdRef.current = null;
      attentionMonitor.reset();
      return previousSession;
    };

    const launchProfileCommand = (sessionId: string): void => {
      const profileCommand = (
        tab.cliConversationId
          ? resumeCommandForProfile(tab.profile, tab.cliConversationId)
          : null
      ) ?? launchCommandForProfile(tab.profile);
      if (!profileCommand) {
        return;
      }
      void terminalService.write(sessionId, profileCommand).catch((error: unknown) => {
        const apiError = toApiError(error);
        diagnosticsService.record(
          'warn',
          'PROFILE_COMMAND_FAILED',
          `failed to start ${tab.profile}: ${apiError.message}`,
          sessionId,
        );
      });
    };

    const releaseCreatedSession = (created: CreateResult): void => {
      void terminalService.kill(created.sessionId).catch(() => {});
    };

    const startSession = async (restart: boolean): Promise<void> => {
      if (disposed || !terminal || !fit) {
        return;
      }
      const currentGeneration = ++generation;
      const previousSession = detachCurrentSession();
      inputEnabled = false;
      setNotice(null);
      updatePaneState('starting', '');

      if (restart) {
        terminal.reset();
        terminal.clear();
      }

      let pendingCreated: CreateResult | null = null;
      try {
        await terminalRegistry.ensureStarted();
        if (disposed || generation !== currentGeneration || !terminal || !fit) {
          return;
        }
        if (restart) {
          let sessionToKill = previousSession;
          if (!sessionToKill) {
            const existing = await terminalService.attach(tab.id);
            sessionToKill = existing?.sessionId ?? null;
          }
          if (sessionToKill) {
            await terminalService.kill(sessionToKill);
          }
          callbacksRef.current.onSessionChange(tab.id, null);
          if (disposed || generation !== currentGeneration || !terminal || !fit) {
            return;
          }
        }
        fit.fit();
        const cols = Math.max(1, terminal.cols);
        const rows = Math.max(1, terminal.rows);
        const currentSettings = settingsRef.current;
        const shell = tab.shell?.program ?? (currentSettings.defaultShell.trim() || undefined);
        const cwd = tab.cwd ?? (currentSettings.defaultCwd.trim() || undefined);
        const createNewSession = async (): Promise<CreateResult> => {
          const deadline = Date.now() + 4_000;
          while (true) {
            try {
              return await terminalService.create({
                cols,
                rows,
                shell,
                cwd,
                sessionKey: tab.id,
              });
            } catch (error) {
              const apiError = toApiError(error);
              if (apiError.code !== 'MAX_SESSIONS' || Date.now() >= deadline) {
                throw error;
              }
              if (disposed || generation !== currentGeneration) {
                throw error;
              }
              await new Promise<void>((resolve) => {
                setTimeout(resolve, 50);
              });
            }
          }
        };

        let created: CreateResult | null = null;
        let restoredSnapshot: SnapshotResult | null = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (!restart) {
            created = await terminalService.attach(tab.id);
          }
          if (!created) {
            created = await createNewSession();
          }
          pendingCreated = created;
          if (!created.reused || disposed || generation !== currentGeneration) {
            break;
          }
          try {
            restoredSnapshot = await terminalService.getSnapshot(created.sessionId, null);
            break;
          } catch (error) {
            pendingCreated = null;
            if (isSessionGoneError(error) && attempt === 0) {
              created = null;
              continue;
            }
            throw error;
          }
        }
        if (!created) {
          throw new Error('无法重连或创建终端会话');
        }
        pendingCreated = created;

        if (!disposed && generation !== currentGeneration) {
          releaseCreatedSession(created);
          return;
        }

        callbacksRef.current.onSessionChange(tab.id, created.sessionId);
        if (disposed) {
          if (isTabOpen(tab.id)) {
            if (!created.reused) {
              launchProfileCommand(created.sessionId);
            }
            return;
          }
          releaseCreatedSession(created);
          return;
        }

        sessionIdRef.current = created.sessionId;
        lastCols = created.cols;
        lastRows = created.rows;
        if (!created.reused) {
          launchProfileCommand(created.sessionId);
        }

        await terminalRegistry.register(created);
        if (disposed || generation !== currentGeneration || !terminal) {
          if (disposed && isTabOpen(tab.id)) {
            return;
          }
          releaseCreatedSession(created);
          return;
        }

        const activeTerminal = terminal;
        const sessionId = created.sessionId;
        const shellName = created.shell.split(/[\\/]/).pop() ?? created.shell;
        updatePaneState('running', shellName);
        detachRegistry = terminalRegistry.attach(
          sessionId,
          activeTerminal,
          {
            onSnapshotStart() {
              if (!disposed && generation === currentGeneration) {
                inputEnabled = false;
                attentionMonitor.resetParser();
              }
            },
            onSnapshotEnd() {
              if (!disposed && generation === currentGeneration) {
                inputEnabled = true;
              }
            },
            onLiveOutput(data) {
              if (!disposed && generation === currentGeneration) {
                attentionMonitor.feed(data);
              }
            },
            onExit(payload) {
              if (disposed || generation !== currentGeneration) {
                return;
              }
              attentionMonitor.reset();
              sessionIdRef.current = null;
              callbacksRef.current.onSessionChange(tab.id, null);
              const failed = payload.reason === 'failed';
              updatePaneState(failed ? 'failed' : 'exited', String(payload.exitCode));
              const reason = payload.message ? ` ${payload.message}` : '';
              const detail = `退出码 ${payload.exitCode}${reason}`;
              activeTerminal.writeln(`\r\n[会话结束，${detail}]`);
              setNotice({
                kind: failed ? 'error' : 'exited',
                message: failed ? `会话异常结束：${detail}` : `会话已结束：${detail}`,
              });
              if (failed) {
                diagnosticsService.record(
                  'error',
                  'SESSION_FAILED',
                  detail,
                  sessionId,
                );
              }
            },
            onDegraded(message) {
              diagnosticsService.record(
                'warn',
                'OUTPUT_DEGRADED',
                message,
                sessionId,
              );
            },
          },
          restoredSnapshot,
        );
        if (!restoredSnapshot) {
          inputEnabled = true;
        }
        pendingCreated = null;

        inputDisposable = activeTerminal.onData((data) => {
          const currentSession = sessionIdRef.current;
          if (!inputEnabled || !currentSession || stateRef.current !== 'running') {
            return;
          }
          attentionMonitor.noteUserInput();
          void terminalService.write(currentSession, data).catch((error: unknown) => {
            const apiError = toApiError(error);
            diagnosticsService.record(
              'warn',
              apiError.code,
              `input failed: ${apiError.message}`,
              currentSession,
            );
          });
        });
        requestAnimationFrame(() => syncSize(true));
      } catch (error) {
        if (pendingCreated) {
          if (disposed && isTabOpen(tab.id)) {
            return;
          }
          if (!pendingCreated.reused) {
            releaseCreatedSession(pendingCreated);
            if (sessionIdRef.current === pendingCreated.sessionId) {
              sessionIdRef.current = null;
              callbacksRef.current.onSessionChange(tab.id, null);
            }
          }
        }
        if (disposed || generation !== currentGeneration) {
          return;
        }
        const apiError = toApiError(error);
        updatePaneState('failed', apiError.code);
        setNotice({ kind: 'error', message: `启动失败：${apiError.message}` });
        terminal?.writeln(`\r\n[启动失败] ${apiError.message}`);
        diagnosticsService.record(
          'error',
          apiError.code,
          apiError.message,
          sessionIdRef.current,
        );
      }
    };
    startSessionRef.current = (restart) => {
      void startSession(restart);
    };

    async function initialize(): Promise<void> {
      const [{ Terminal: Xterm }, { FitAddon: Fit }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
      ]);
      if (disposed || !containerRef.current) {
        return;
      }
      const initial = settingsRef.current;
      terminal = new Xterm({
        fontFamily: initial.fontFamily,
        fontSize: initial.fontSize,
        lineHeight: initial.lineHeight,
        letterSpacing: initial.letterSpacing,
        scrollback: initial.scrollback,
        cursorBlink: initial.cursorBlink,
        cursorStyle: 'block',
        allowProposedApi: false,
        macOptionIsMeta: initial.macOptionIsMeta,
        screenReaderMode: initial.screenReaderMode,
        theme: TERMINAL_THEMES[initial.theme],
      });
      fit = new Fit();
      terminal.loadAddon(fit);
      terminal.open(containerRef.current);
      const activeTerminal = terminal;
      terminalRef.current = terminal;
      fitRef.current = fit;
      const selectionAutoCopy = createSelectionAutoCopy(
        (text) => navigator.clipboard.writeText(text),
        (error) => diagnosticsService.record(
          'warn',
          'CLIPBOARD_COPY_FAILED',
          toApiError(error).message,
        ),
      );
      selectionDisposable = activeTerminal.onSelectionChange(() => {
        selectionAutoCopy.updateSelection(activeTerminal.getSelection());
      });
      selectionEndListener = () => selectionAutoCopy.copyPendingSelection();
      document.addEventListener('pointerup', selectionEndListener);
      document.addEventListener('mouseup', selectionEndListener);
      document.addEventListener('keyup', selectionEndListener);
      if (activeRef.current) {
        requestAnimationFrame(() => activeTerminal.focus());
      }
      terminal.attachCustomKeyEventHandler((event) => (
        handleTerminalKeyEvent(event, activeTerminal)
      ));
      titleDisposable = terminal.onTitleChange((title) => {
        if (!title.trim() || titleCustomRef.current || tab.profile !== 'shell') {
          return;
        }
        pendingTitle = title.trim().slice(0, 200);
        if (titleTimer !== null) {
          return;
        }
        titleTimer = setTimeout(() => {
          titleTimer = null;
          if (pendingTitle) {
            callbacksRef.current.onShellTitle(tab.id, pendingTitle);
          }
        }, 500);
      });

      await attachWebgl();
      if (disposed || !terminal) {
        return;
      }
      resizeObserver = new ResizeObserver(() => scheduleSync(50));
      resizeObserver.observe(containerRef.current);

      await startSession(false);
    }

    const visibilityListener = (): void => {
      if (document.visibilityState === 'visible') {
        scheduleSync(0);
      }
    };
    const focusListener = (): void => {
      scheduleSync(0);
    };
    const pageHideListener = (): void => {
      terminalRegistry.flushAllAcks();
    };

    void initialize().catch((error: unknown) => {
      if (disposed) {
        return;
      }
      const apiError = toApiError(error);
      updatePaneState('failed', apiError.code);
      setNotice({ kind: 'error', message: `终端初始化失败：${apiError.message}` });
      diagnosticsService.record('error', apiError.code, apiError.message, null);
    });

    const onInitializeListeners = (): void => {
      window.addEventListener('focus', focusListener);
      document.addEventListener('visibilitychange', visibilityListener);
      window.addEventListener('pagehide', pageHideListener);
    };
    onInitializeListeners();

    return () => {
      disposed = true;
      generation += 1;
      startSessionRef.current = () => {};
      syncSizeRef.current = () => {};
      if (resizeTimer !== null) {
        clearTimeout(resizeTimer);
      }
      if (titleTimer !== null) {
        clearTimeout(titleTimer);
      }
      resizeObserver?.disconnect();
      window.removeEventListener('focus', focusListener);
      document.removeEventListener('visibilitychange', visibilityListener);
      window.removeEventListener('pagehide', pageHideListener);
      inputDisposable?.dispose();
      titleDisposable?.dispose();
      selectionDisposable?.dispose();
      if (selectionEndListener) {
        document.removeEventListener('pointerup', selectionEndListener);
        document.removeEventListener('mouseup', selectionEndListener);
        document.removeEventListener('keyup', selectionEndListener);
      }
      sessionIdRef.current = null;
      detachRegistry?.();
      detachRegistry = null;
      attentionMonitor.reset();
      detachWebgl();
      const currentTerminal = terminal;
      terminal = null;
      terminalRef.current = null;
      fitRef.current = null;
      currentTerminal?.dispose();
    };
  }, [tab.id]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) {
      return;
    }
    terminal.options.fontFamily = settings.fontFamily;
    terminal.options.fontSize = settings.fontSize;
    terminal.options.lineHeight = settings.lineHeight;
    terminal.options.letterSpacing = settings.letterSpacing;
    terminal.options.scrollback = settings.scrollback;
    terminal.options.cursorBlink = settings.cursorBlink;
    terminal.options.macOptionIsMeta = settings.macOptionIsMeta;
    terminal.options.screenReaderMode = settings.screenReaderMode;
    terminal.options.theme = TERMINAL_THEMES[settings.theme];
    requestAnimationFrame(() => syncSizeRef.current(true));
  }, [
    settings.cursorBlink,
    settings.fontFamily,
    settings.fontSize,
    settings.letterSpacing,
    settings.lineHeight,
    settings.macOptionIsMeta,
    settings.scrollback,
    settings.screenReaderMode,
    settings.theme,
  ]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) {
      previousRendererModeRef.current = settings.rendererMode;
      return;
    }
    const previous = previousRendererModeRef.current;
    previousRendererModeRef.current = settings.rendererMode;
    if (settings.rendererMode === 'dom') {
      const addon = webglRef.current;
      webglRef.current = null;
      if (addon) {
        try {
          addon.dispose();
        } catch {
          // Already disposed.
        }
      }
      requestAnimationFrame(() => syncSizeRef.current(true));
      return;
    }
    if (previous === 'dom') {
      webglBlockedRef.current = false;
      void import('@xterm/addon-webgl').then(({ WebglAddon: Webgl }) => {
        if (webglRef.current || webglBlockedRef.current || !terminalRef.current) {
          return;
        }
        const detection = detectWebgl2();
        if (!detection.available) {
          webglBlockedRef.current = true;
          diagnosticsService.record(
            'info',
            'WEBGL_FALLBACK',
            `DOM renderer selected: ${detection.reason}`,
            sessionIdRef.current,
          );
          return;
        }
        const addon = new Webgl();
        addon.onContextLoss(() => {
          webglBlockedRef.current = true;
          diagnosticsService.record(
            'warn',
            'WEBGL_CONTEXT_LOST',
            'WebGL context lost; switched to DOM renderer',
            sessionIdRef.current,
          );
          if (webglRef.current === addon) {
            webglRef.current = null;
            addon.dispose();
          }
          requestAnimationFrame(() => syncSizeRef.current(true));
        });
        terminalRef.current.loadAddon(addon);
        webglRef.current = addon;
        requestAnimationFrame(() => syncSizeRef.current(true));
      }).catch((error: unknown) => {
        webglBlockedRef.current = true;
        diagnosticsService.record(
          'warn',
          'WEBGL_LOAD_FAILED',
          `WebGL addon failed; using DOM renderer: ${toApiError(error).message}`,
          sessionIdRef.current,
        );
      });
    }
  }, [settings.rendererMode]);

  useEffect(() => {
    if (fitSignal > 0) {
      requestAnimationFrame(() => syncSizeRef.current(true));
    }
  }, [fitSignal]);

  useEffect(() => {
    if (restartSignal <= restartSignalRef.current) {
      return;
    }
    restartSignalRef.current = restartSignal;
    startSessionRef.current(true);
  }, [restartSignal]);

  useEffect(() => {
    if (!visible) {
      return;
    }
    requestAnimationFrame(() => {
      syncSizeRef.current(true);
      if (active) {
        terminalRef.current?.focus();
      }
    });
  }, [active, visible]);

  useEffect(() => {
    if (visibleRef.current && activeRef.current) {
      requestAnimationFrame(() => terminalRef.current?.focus());
    }
  }, [active]);

  return (
    <section
      className={`terminal-tab-surface${active ? ' terminal-tab-surface--active' : ''}`}
      data-tab-id={tab.id}
      aria-label={tab.title}
    >
      {notice ? (
        <div className={`pane-notice pane-notice--${notice.kind}`} role="status">
          <span>{notice.message}</span>
          <button
            className="pane-notice-button"
            type="button"
            onClick={() => startSessionRef.current(true)}
          >
            重启
          </button>
          {notice.kind === 'error' ? (
            <button
              className="pane-notice-button"
              type="button"
              onClick={onOpenSettings}
            >
              修改设置
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="pane-terminal" ref={containerRef} />
    </section>
  );
}

function detectWebgl2(): { available: boolean; reason: string } {
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    if (!context) {
      return { available: false, reason: 'WebGL2 unavailable or software rendered' };
    }
    const extension = context.getExtension('WEBGL_debug_renderer_info');
    const renderer = extension
      ? String(context.getParameter(extension.UNMASKED_RENDERER_WEBGL))
      : '';
    context.getExtension('WEBGL_lose_context')?.loseContext();
    if (/swiftshader|llvmpipe|software|microsoft basic render/i.test(renderer)) {
      return { available: false, reason: `software renderer (${renderer})` };
    }
    return { available: true, reason: renderer || 'webgl2' };
  } catch {
    return { available: false, reason: 'WebGL2 probe failed' };
  }
}

function handleTerminalKeyEvent(event: KeyboardEvent, terminal: Terminal): boolean {
  if (event.type !== 'keydown') {
    return true;
  }
  const action = terminalClipboardAction(
    event,
    navigator.platform,
    terminal.hasSelection(),
  );
  if (action === 'copy') {
    const selection = terminal.getSelection();
    event.preventDefault();
    if (!selection) {
      return false;
    }
    if (!navigator.clipboard?.writeText) {
      diagnosticsService.record('warn', 'CLIPBOARD_UNAVAILABLE', 'clipboard write unavailable');
      return false;
    }
    void navigator.clipboard.writeText(selection).catch((error: unknown) => {
      diagnosticsService.record('warn', 'CLIPBOARD_COPY_FAILED', toApiError(error).message);
    });
    return false;
  }
  if (action === 'paste') {
    // Let the WebView emit a native paste event without encoding Meta+V as terminal input.
    return false;
  }
  return true;
}
