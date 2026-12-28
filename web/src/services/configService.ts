import { invoke } from '@tauri-apps/api/core';
import {
  parseLayoutDocument,
  parseLegacyLayoutDocument,
} from '../layout/tree';
import type { LayoutDocument } from '../layout/types';
import {
  normalizeSettings,
  serializeSettings,
  type AppSettings,
} from '../settings';
import {
  createEmptyConversationsDocument,
  parseConversationsDocument,
  serializeConversationsDocument,
  type ConversationsDocument,
} from '../conversations';
import {
  parseWorkspacesDocument,
  serializeWorkspacesDocument,
  type Workspace,
  type WorkspacesDocument,
} from '../workspaces';

interface ConfigLoadResult {
  value: unknown;
  source: 'current' | 'backup' | 'default';
  warning: string | null;
}

export interface LoadedLayout {
  layout: LayoutDocument | null;
  warning: string | null;
}

export interface LoadedWorkspaces {
  document: WorkspacesDocument | null;
  warning: string | null;
}

export interface LoadedSettings {
  settings: AppSettings | null;
  warning: string | null;
}

export interface LoadedConversations {
  document: ConversationsDocument | null;
  warning: string | null;
}

type ConfigKind = 'settings' | 'workspaces' | 'conversations';

const saveQueues: Record<ConfigKind, Promise<void>> = {
  settings: Promise.resolve(),
  workspaces: Promise.resolve(),
  conversations: Promise.resolve(),
};

function enqueueSave(
  kind: ConfigKind,
  action: () => Promise<void>,
): Promise<void> {
  const next = saveQueues[kind].catch(() => {}).then(action);
  saveQueues[kind] = next.catch(() => {});
  return next;
}

export async function loadWorkspaces(): Promise<LoadedWorkspaces> {
  try {
    const result = await invoke<ConfigLoadResult>('config_load', { kind: 'workspaces' });
    if (result.value === null || result.value === undefined) {
      return { document: null, warning: result.warning };
    }
    const document = parseWorkspacesDocument(result.value);
    if (document) {
      return { document, warning: result.warning };
    }
    return {
      document: null,
      warning: '工作区配置无效，已忽略并尝试迁移旧版布局',
    };
  } catch (error) {
    return {
      document: null,
      warning: `工作区加载失败：${errorMessage(error)}`,
    };
  }
}

export async function loadLegacyLayout(): Promise<LoadedLayout> {
  try {
    const result = await invoke<ConfigLoadResult>('config_load', { kind: 'layout' });
    if (result.value === null || result.value === undefined) {
      return { layout: null, warning: result.warning };
    }
    const layout = parseLayoutDocument(result.value)
      ?? parseLegacyLayoutDocument(result.value);
    if (layout) {
      return { layout, warning: result.warning };
    }
    return {
      layout: null,
      warning: '旧版布局配置无效，未迁移历史布局',
    };
  } catch (error) {
    return {
      layout: null,
      warning: `旧版布局加载失败：${errorMessage(error)}`,
    };
  }
}

export async function loadSettings(): Promise<LoadedSettings> {
  try {
    const result = await invoke<ConfigLoadResult>('config_load', { kind: 'settings' });
    if (result.value === null || result.value === undefined) {
      return { settings: null, warning: result.warning };
    }
    return {
      settings: normalizeSettings(result.value).settings,
      warning: result.warning,
    };
  } catch (error) {
    return {
      settings: null,
      warning: `设置加载失败：${errorMessage(error)}`,
    };
  }
}

export async function loadConversations(): Promise<LoadedConversations> {
  try {
    const result = await invoke<ConfigLoadResult>('config_load', {
      kind: 'conversations',
    });
    if (result.value === null || result.value === undefined) {
      return { document: null, warning: result.warning };
    }
    const document = parseConversationsDocument(result.value);
    return {
      document: document ?? createEmptyConversationsDocument(),
      warning: document
        ? result.warning
        : '历史会话偏好配置无效，已使用默认值',
    };
  } catch (error) {
    return {
      document: null,
      warning: `历史会话偏好加载失败：${errorMessage(error)}`,
    };
  }
}

export async function saveWorkspaces(
  workspaces: Workspace[],
  activeWorkspaceId: string | null,
  savedLayout: LayoutDocument | null,
): Promise<void> {
  await enqueueSave('workspaces', async () => {
    await invoke('config_save', {
      kind: 'workspaces',
      value: serializeWorkspacesDocument(workspaces, activeWorkspaceId, savedLayout),
    });
  });
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await enqueueSave('settings', async () => {
    await invoke('config_save', {
      kind: 'settings',
      value: serializeSettings(settings),
    });
  });
}

export async function saveConversations(
  document: ConversationsDocument,
): Promise<void> {
  await enqueueSave('conversations', async () => {
    await invoke('config_save', {
      kind: 'conversations',
      value: serializeConversationsDocument(document),
    });
  });
}

export async function chooseDirectory(): Promise<string | null> {
  return invoke<string | null>('choose_directory');
}

export async function validateDirectory(path: string): Promise<string> {
  return invoke<string>('validate_directory', { path });
}

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') {
      return message;
    }
  }
  return error instanceof Error ? error.message : String(error);
}
