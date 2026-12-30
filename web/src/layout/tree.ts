import {
  cliToolForProfile,
  isSafeCliConversationId,
  isSupportedProfile,
} from '../cliTools';
import {
  MAX_LAYOUT_DEPTH,
  MAX_PANES,
  MAX_TERMINALS,
  type DockZone,
  type LayoutDocument,
  type PaneLeaf,
  type PaneNode,
  type PaneSplit,
  type ShellConfig,
  type SplitDirection,
  type TerminalProfile,
  type TerminalTab,
} from './types';

export interface LocatedTab {
  pane: PaneLeaf;
  tab: TerminalTab;
  index: number;
}

export function isLeaf(node: PaneNode): node is PaneLeaf {
  return node.type === 'leaf';
}

export function isSplit(node: PaneNode): node is PaneSplit {
  return node.type === 'split';
}

export function createEmptyLayout(): LayoutDocument {
  return {
    version: 2,
    activePaneId: null,
    root: null,
  };
}

export function listPanes(root: PaneNode | null | undefined): PaneLeaf[] {
  if (!root) {
    return [];
  }
  if (isLeaf(root)) {
    return root.tabs.length > 0 ? [root] : [];
  }
  return root.children.flatMap(listPanes);
}

export function countPanes(root: PaneNode | null | undefined): number {
  return listPanes(root).length;
}

export function listTabs(root: PaneNode | null | undefined): LocatedTab[] {
  const result: LocatedTab[] = [];
  for (const pane of listPanes(root)) {
    pane.tabs.forEach((tab, index) => {
      result.push({ pane, tab, index });
    });
  }
  return result;
}

export function countTerminals(root: PaneNode | null | undefined): number {
  return listPanes(root).reduce((total, pane) => total + pane.tabs.length, 0);
}

export function findPane(root: PaneNode | null | undefined, paneId: string): PaneLeaf | null {
  if (!root) {
    return null;
  }
  if (isLeaf(root)) {
    return root.id === paneId ? root : null;
  }
  for (const child of root.children) {
    const found = findPane(child, paneId);
    if (found) {
      return found;
    }
  }
  return null;
}

export function findTab(root: PaneNode | null | undefined, tabId: string): LocatedTab | null {
  if (!root) {
    return null;
  }
  if (isLeaf(root)) {
    const index = root.tabs.findIndex((tab) => tab.id === tabId);
    const tab = root.tabs[index];
    return index >= 0 && tab ? { pane: root, tab, index } : null;
  }
  for (const child of root.children) {
    const found = findTab(child, tabId);
    if (found) {
      return found;
    }
  }
  return null;
}

export function getTreeDepth(root: PaneNode | null | undefined): number {
  if (!root) {
    return 0;
  }
  if (isLeaf(root)) {
    return 1;
  }
  return 1 + Math.max(0, ...root.children.map(getTreeDepth));
}

export function normalizeSizes(input: number[]): number[] {
  if (input.length === 0) {
    return [];
  }
  const count = input.length;
  const lowerBound = Math.min(5, 50 / count);
  const raw = input.map((value) => (
    Number.isFinite(value) && value > 0 ? value : lowerBound
  ));
  const sum = raw.reduce((total, value) => total + value, 0);
  if (sum === 0) {
    return Array.from({ length: count }, () => 100 / count);
  }

  const values = raw.map((value) => (value / sum) * 100);
  for (let iteration = 0; iteration < count + 2; iteration += 1) {
    for (let index = 0; index < count; index += 1) {
      const value = values[index];
      if (value !== undefined && value < lowerBound) {
        values[index] = lowerBound;
      }
    }
    const currentTotal = values.reduce((total, value) => total + value, 0);
    const remaining = 100 - currentTotal;
    if (Math.abs(remaining) < 0.000001) {
      break;
    }
    const flexible = values
      .map((value, index) => ({ value, index }))
      .filter(({ value }) => value > lowerBound + 0.000001);
    if (remaining > 0) {
      const targets = flexible.length > 0
        ? flexible
        : values.map((value, index) => ({ value, index }));
      const targetTotal = targets.reduce((total, item) => total + item.value, 0);
      for (const item of targets) {
        values[item.index] = item.value + remaining * (item.value / targetTotal);
      }
      continue;
    }
    const reducible = values
      .map((value, index) => ({ capacity: value - lowerBound, index }))
      .filter(({ capacity }) => capacity > 0.000001);
    if (reducible.length === 0) {
      break;
    }
    const capacityTotal = reducible.reduce((total, item) => total + item.capacity, 0);
    for (const item of reducible) {
      const value = values[item.index] ?? lowerBound;
      values[item.index] = value + remaining * (item.capacity / capacityTotal);
    }
  }

  const rounded = values.map((value) => Math.round(value * 10_000) / 10_000);
  const roundedTotal = rounded.reduce((total, value) => total + value, 0);
  const lastIndex = rounded.length - 1;
  const lastValue = rounded[lastIndex];
  if (lastValue !== undefined) {
    rounded[lastIndex] = Math.round((lastValue + (100 - roundedTotal)) * 10_000) / 10_000;
  }
  return rounded;
}

export function adjustAdjacentSizes(
  sizes: number[],
  boundaryIndex: number,
  deltaPercent: number,
): number[] {
  if (
    boundaryIndex < 0 ||
    boundaryIndex >= sizes.length - 1 ||
    !Number.isFinite(deltaPercent)
  ) {
    return sizes;
  }
  const before = sizes[boundaryIndex];
  const after = sizes[boundaryIndex + 1];
  if (before === undefined || after === undefined) {
    return sizes;
  }
  const pairTotal = before + after;
  const minimum = Math.min(5, pairTotal * 0.25);
  const newBefore = Math.min(
    pairTotal - minimum,
    Math.max(minimum, before + deltaPercent),
  );
  const next = [...sizes];
  next[boundaryIndex] = newBefore;
  next[boundaryIndex + 1] = pairTotal - newBefore;
  return normalizeSizes(next);
}

export function createTerminalTab(input: {
  id: string;
  profile?: TerminalProfile;
  cwd?: string | null;
  title?: string;
  workspaceId?: string | null;
  cliConversationId?: string | null;
  createdAt?: number;
}): TerminalTab {
  const profile = input.profile ?? 'shell';
  return {
    id: input.id,
    title: input.title?.trim() || defaultTabTitle(profile, 1),
    sessionId: null,
    cliConversationId: isSafeCliConversationId(input.cliConversationId)
      ? input.cliConversationId
      : null,
    createdAt: typeof input.createdAt === 'number'
      && Number.isFinite(input.createdAt)
      && input.createdAt > 0
      ? Math.trunc(input.createdAt)
      : Date.now(),
    cwd: input.cwd ?? null,
    shell: null,
    profile,
    workspaceId: input.workspaceId ?? null,
    titleCustom: false,
  };
}

export function nextTerminalTitle(
  profile: TerminalProfile,
  existingTitles: string[],
): string {
  if (profile === 'shell') {
    let highest = 0;
    for (const title of existingTitles) {
      const match = /^终端\s+(\d+)$/.exec(title);
      if (match?.[1]) {
        highest = Math.max(highest, Number(match[1]));
      }
    }
    return `终端 ${highest + 1}`;
  }
  const base = cliToolForProfile(profile)?.name ?? 'CLI';
  if (!existingTitles.includes(base)) {
    return base;
  }
  let suffix = 2;
  while (existingTitles.includes(`${base} ${suffix}`)) {
    suffix += 1;
  }
  return `${base} ${suffix}`;
}

export function addTab(
  root: PaneNode | null,
  targetPaneId: string | null,
  newTab: TerminalTab,
  createPaneId: () => string,
): {
  root: PaneNode | null;
  ok: boolean;
  paneId: string | null;
  error?: string;
} {
  if (countTerminals(root) >= MAX_TERMINALS) {
    return {
      root,
      ok: false,
      paneId: null,
      error: `最多支持 ${MAX_TERMINALS} 个终端会话`,
    };
  }
  if (findTab(root, newTab.id)) {
    return { root, ok: false, paneId: null, error: '终端标签 ID 已存在' };
  }
  if (!root) {
    const pane: PaneLeaf = {
      type: 'leaf',
      id: createPaneId(),
      activeTabId: newTab.id,
      tabs: [newTab],
    };
    return { root: pane, ok: true, paneId: pane.id };
  }

  const requested = targetPaneId ? findPane(root, targetPaneId) : null;
  const target = requested ?? listPanes(root)[0] ?? null;
  if (!target) {
    return { root, ok: false, paneId: null, error: '找不到目标面板' };
  }
  const nextRoot = replacePane(root, target.id, (pane) => ({
    ...pane,
    tabs: [...pane.tabs, newTab],
    activeTabId: newTab.id,
  }));
  return { root: nextRoot, ok: true, paneId: target.id };
}

export function activateTabInPane(
  root: PaneNode | null,
  paneId: string,
  tabId: string,
): PaneNode | null {
  if (!root) {
    return root;
  }
  return replacePane(root, paneId, (pane) => {
    if (pane.activeTabId === tabId || !pane.tabs.some((tab) => tab.id === tabId)) {
      return pane;
    }
    return { ...pane, activeTabId: tabId };
  });
}

export function updateTab(
  root: PaneNode | null,
  tabId: string,
  updater: (tab: TerminalTab) => TerminalTab,
): PaneNode | null {
  if (!root) {
    return root;
  }
  const next = updateNode(root, (pane) => {
    let changed = false;
    const tabs = pane.tabs.map((tab) => {
      if (tab.id !== tabId) {
        return tab;
      }
      const updated = updater(tab);
      changed = changed || updated !== tab;
      return updated;
    });
    return changed ? { ...pane, tabs } : pane;
  });
  return next;
}

export function removeTab(
  root: PaneNode | null,
  tabId: string,
): {
  root: PaneNode | null;
  removed: boolean;
  activePaneId: string | null;
} {
  if (!root) {
    return { root, removed: false, activePaneId: null };
  }
  const panes = listPanes(root);
  const sourcePaneIndex = panes.findIndex((pane) => pane.tabs.some((tab) => tab.id === tabId));
  if (sourcePaneIndex < 0) {
    return { root, removed: false, activePaneId: panes[0]?.id ?? null };
  }
  const detached = detachTab(root, tabId);
  if (!detached.tab) {
    return { root, removed: false, activePaneId: panes[0]?.id ?? null };
  }
  const remainingPane = findPane(detached.root, detached.sourcePaneId);
  if (remainingPane) {
    return { root: detached.root, removed: true, activePaneId: remainingPane.id };
  }
  const remainingPanes = listPanes(detached.root);
  const nextIndex = Math.min(sourcePaneIndex, remainingPanes.length - 1);
  return {
    root: detached.root,
    removed: true,
    activePaneId: remainingPanes[nextIndex]?.id ?? null,
  };
}

export function moveTabToPane(
  root: PaneNode | null,
  tabId: string,
  targetPaneId: string,
  targetIndex?: number,
): {
  root: PaneNode | null;
  ok: boolean;
  activePaneId: string | null;
  error?: string;
} {
  const source = findTab(root, tabId);
  const target = findPane(root, targetPaneId);
  if (!source || !target || !root) {
    return { root, ok: false, activePaneId: null, error: '找不到要移动的终端标签' };
  }

  if (source.pane.id === targetPaneId) {
    const remaining = source.pane.tabs.filter((tab) => tab.id !== tabId);
    const insertionIndex = clampIndex(targetIndex, remaining.length);
    remaining.splice(insertionIndex, 0, source.tab);
    const nextRoot = replacePane(root, targetPaneId, (pane) => ({
      ...pane,
      tabs: remaining,
      activeTabId: source.tab.id,
    }));
    return { root: nextRoot, ok: true, activePaneId: targetPaneId };
  }

  const detached = detachTab(root, tabId);
  if (!detached.tab) {
    return { root, ok: false, activePaneId: null, error: '找不到要移动的终端标签' };
  }
  const targetAfterDetach = findPane(detached.root, targetPaneId);
  if (!detached.root || !targetAfterDetach) {
    return { root, ok: false, activePaneId: null, error: '目标面板已不存在' };
  }
  const tabs = [...targetAfterDetach.tabs];
  tabs.splice(clampIndex(targetIndex, tabs.length), 0, detached.tab);
  const nextRoot = replacePane(detached.root, targetPaneId, (pane) => ({
    ...pane,
    tabs,
    activeTabId: detached.tab!.id,
  }));
  return { root: nextRoot, ok: true, activePaneId: targetPaneId };
}

export function dockTab(
  root: PaneNode | null,
  tabId: string,
  targetPaneId: string,
  zone: DockZone,
  createPaneId: () => string,
  createSplitId: () => string,
): {
  root: PaneNode | null;
  ok: boolean;
  activePaneId: string | null;
  error?: string;
} {
  if (!root) {
    return { root, ok: false, activePaneId: null, error: '没有可用的终端布局' };
  }
  const source = findTab(root, tabId);
  const target = findPane(root, targetPaneId);
  if (!source || !target) {
    return { root, ok: false, activePaneId: null, error: '找不到拖拽目标' };
  }
  if (zone === 'center') {
    return moveTabToPane(root, tabId, targetPaneId);
  }
  if (source.pane.id === targetPaneId && source.pane.tabs.length === 1) {
    return {
      root,
      ok: false,
      activePaneId: source.pane.id,
      error: '至少需要两个标签页才能在同一面板分屏',
    };
  }

  const detached = detachTab(root, tabId);
  if (!detached.tab || !detached.root) {
    return { root, ok: false, activePaneId: null, error: '找不到要拖拽的终端标签' };
  }
  if (!findPane(detached.root, targetPaneId)) {
    return { root, ok: false, activePaneId: null, error: '目标面板已不存在' };
  }

  const newPane: PaneLeaf = {
    type: 'leaf',
    id: createPaneId(),
    activeTabId: detached.tab.id,
    tabs: [detached.tab],
  };
  const direction: SplitDirection = zone === 'left' || zone === 'right'
    ? 'horizontal'
    : 'vertical';
  const insertBefore = zone === 'left' || zone === 'top';
  const nextRoot = insertPaneBeside(
    detached.root,
    targetPaneId,
    direction,
    insertBefore,
    newPane,
    createSplitId,
  );
  if (
    countPanes(nextRoot) > MAX_PANES ||
    getTreeDepth(nextRoot) > MAX_LAYOUT_DEPTH
  ) {
    return {
      root,
      ok: false,
      activePaneId: source.pane.id,
      error: `分屏层级不能超过 ${MAX_LAYOUT_DEPTH}`,
    };
  }
  return { root: nextRoot, ok: true, activePaneId: newPane.id };
}

export function updateSplitSizes(
  root: PaneNode | null,
  splitId: string,
  sizes: number[],
): PaneNode | null {
  if (!root) {
    return root;
  }
  if (isLeaf(root)) {
    return root;
  }
  if (root.id === splitId && root.sizes.length === sizes.length) {
    return { ...root, sizes: normalizeSizes(sizes) };
  }
  let changed = false;
  const children = root.children.map((child) => {
    const next = updateSplitSizes(child, splitId, sizes);
    changed = changed || next !== child;
    return next ?? child;
  });
  return changed ? { ...root, children } : root;
}

export function cloneLayoutDocument(layout: LayoutDocument): LayoutDocument {
  return {
    version: 2,
    activePaneId: layout.activePaneId,
    root: layout.root ? cloneNode(layout.root) : null,
  };
}

export function parseLayoutDocument(value: unknown): LayoutDocument | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== 2) {
    return null;
  }
  if (candidate.root === null) {
    return createEmptyLayout();
  }
  const context: ValidationContext = {
    ids: new Set(),
    paneCount: 0,
    terminalCount: 0,
  };
  const root = parseNode(candidate.root, 1, context);
  if (!root || context.paneCount === 0) {
    return null;
  }
  const panes = listPanes(root);
  const requestedActive = typeof candidate.activePaneId === 'string'
    ? candidate.activePaneId
    : null;
  const activePaneId = requestedActive && panes.some((pane) => pane.id === requestedActive)
    ? requestedActive
    : panes[0]?.id ?? null;
  return {
    version: 2,
    activePaneId,
    root,
  };
}

export function parseLegacyLayoutDocument(value: unknown): LayoutDocument | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== 1 || candidate.root === null) {
    return null;
  }
  const context: ValidationContext = {
    ids: new Set(),
    paneCount: 0,
    terminalCount: 0,
  };
  const root = parseLegacyNode(candidate.root, 1, context);
  if (!root || context.paneCount === 0) {
    return null;
  }
  const panes = listPanes(root);
  const requestedActive = typeof candidate.activeLeafId === 'string'
    ? candidate.activeLeafId
    : null;
  return {
    version: 2,
    activePaneId: requestedActive && panes.some((pane) => pane.id === requestedActive)
      ? requestedActive
      : panes[0]?.id ?? null,
    root,
  };
}

interface ValidationContext {
  ids: Set<string>;
  paneCount: number;
  terminalCount: number;
}

function parseNode(
  value: unknown,
  depth: number,
  context: ValidationContext,
): PaneNode | null {
  if (depth > MAX_LAYOUT_DEPTH || typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  const id = parseId(candidate.id);
  if (!id || context.ids.has(id)) {
    return null;
  }
  context.ids.add(id);

  if (candidate.type === 'leaf') {
    context.paneCount += 1;
    if (context.paneCount > MAX_PANES) {
      return null;
    }
    if (
      !Array.isArray(candidate.tabs) ||
      candidate.tabs.length === 0 ||
      candidate.tabs.length > MAX_TERMINALS
    ) {
      return null;
    }
    const tabs: TerminalTab[] = [];
    for (const rawTab of candidate.tabs) {
      context.terminalCount += 1;
      if (context.terminalCount > MAX_TERMINALS) {
        return null;
      }
      const tab = parseTab(rawTab, context, context.terminalCount);
      if (!tab) {
        return null;
      }
      tabs.push(tab);
    }
    const requestedActiveTab = typeof candidate.activeTabId === 'string'
      ? candidate.activeTabId
      : null;
    return {
      type: 'leaf',
      id,
      activeTabId: requestedActiveTab && tabs.some((tab) => tab.id === requestedActiveTab)
        ? requestedActiveTab
        : tabs[0]?.id ?? null,
      tabs,
    };
  }

  if (candidate.type !== 'split') {
    return null;
  }
  if (candidate.direction !== 'horizontal' && candidate.direction !== 'vertical') {
    return null;
  }
  if (!Array.isArray(candidate.children) || candidate.children.length < 2) {
    return null;
  }
  if (
    !Array.isArray(candidate.sizes) ||
    candidate.sizes.length !== candidate.children.length ||
    candidate.sizes.some((size) => typeof size !== 'number' || !Number.isFinite(size) || size <= 0)
  ) {
    return null;
  }
  const children: PaneNode[] = [];
  for (const child of candidate.children) {
    const parsed = parseNode(child, depth + 1, context);
    if (!parsed) {
      return null;
    }
    children.push(parsed);
  }
  return {
    type: 'split',
    id,
    direction: candidate.direction,
    sizes: normalizeSizes(candidate.sizes as number[]),
    children,
  };
}

function parseLegacyNode(
  value: unknown,
  depth: number,
  context: ValidationContext,
): PaneNode | null {
  if (depth > MAX_LAYOUT_DEPTH || typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  const id = parseId(candidate.id);
  if (!id || context.ids.has(id)) {
    return null;
  }
  context.ids.add(id);

  if (candidate.type === 'leaf') {
    context.paneCount += 1;
    context.terminalCount += 1;
    if (context.paneCount > MAX_PANES || context.terminalCount > MAX_TERMINALS) {
      return null;
    }
    const tabId = `${id}-tab`;
    if (context.ids.has(tabId)) {
      return null;
    }
    context.ids.add(tabId);
    const title = readTitle(candidate.title, 'shell', context.terminalCount);
    const tab: TerminalTab = {
      id: tabId,
      title,
      sessionId: null,
      cliConversationId: null,
      createdAt: null,
      cwd: parseCwd(candidate.cwd),
      shell: parseShell(candidate.shell),
      profile: 'shell',
      workspaceId: null,
      titleCustom: candidate.titleCustom === true,
    };
    return {
      type: 'leaf',
      id,
      activeTabId: tabId,
      tabs: [tab],
    };
  }

  if (candidate.type !== 'split') {
    return null;
  }
  if (candidate.direction !== 'horizontal' && candidate.direction !== 'vertical') {
    return null;
  }
  if (!Array.isArray(candidate.children) || candidate.children.length < 2) {
    return null;
  }
  if (
    !Array.isArray(candidate.sizes) ||
    candidate.sizes.length !== candidate.children.length ||
    candidate.sizes.some((size) => typeof size !== 'number' || !Number.isFinite(size) || size <= 0)
  ) {
    return null;
  }
  const children: PaneNode[] = [];
  for (const child of candidate.children) {
    const parsed = parseLegacyNode(child, depth + 1, context);
    if (!parsed) {
      return null;
    }
    children.push(parsed);
  }
  return {
    type: 'split',
    id,
    direction: candidate.direction,
    sizes: normalizeSizes(candidate.sizes as number[]),
    children,
  };
}

function parseTab(
  value: unknown,
  context: ValidationContext,
  index: number,
): TerminalTab | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  const id = parseId(candidate.id);
  if (!id || context.ids.has(id)) {
    return null;
  }
  context.ids.add(id);
  const profile = parseProfile(candidate.profile);
  return {
    id,
    title: readTitle(candidate.title, profile, index),
    sessionId: null,
    cliConversationId: isSafeCliConversationId(candidate.cliConversationId)
      ? candidate.cliConversationId
      : null,
    createdAt: parseCreatedAt(candidate.createdAt),
    cwd: parseCwd(candidate.cwd),
    shell: parseShell(candidate.shell),
    profile,
    workspaceId: parseId(candidate.workspaceId),
    titleCustom: candidate.titleCustom === true,
  };
}

function parseProfile(value: unknown): TerminalProfile {
  return isSupportedProfile(value) ? value : 'shell';
}

function readTitle(value: unknown, profile: TerminalProfile, index: number): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim().slice(0, 200);
  }
  return defaultTabTitle(profile, index);
}

function defaultTabTitle(profile: TerminalProfile, index: number): string {
  if (profile === 'shell') {
    return `终端 ${index}`;
  }
  return cliToolForProfile(profile)?.name ?? `终端 ${index}`;
}

function parseId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
    ? value
    : null;
}

function parseCreatedAt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : null;
}

function parseCwd(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  if (value.length === 0 || value.length > 4_096 || value.includes('\0')) {
    return null;
  }
  return value;
}

function parseShell(value: unknown): ShellConfig | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.program !== 'string' ||
    candidate.program.trim().length === 0 ||
    candidate.program.length > 500
  ) {
    return null;
  }
  const args = Array.isArray(candidate.args)
    ? candidate.args
      .filter((arg): arg is string => typeof arg === 'string')
      .slice(0, 32)
      .map((arg) => arg.slice(0, 1_000))
    : [];
  return {
    program: candidate.program.trim(),
    args,
  };
}

function replacePane(
  root: PaneNode,
  paneId: string,
  updater: (pane: PaneLeaf) => PaneLeaf,
): PaneNode {
  if (isLeaf(root)) {
    return root.id === paneId ? updater(root) : root;
  }
  let changed = false;
  const children = root.children.map((child) => {
    const next = replacePane(child, paneId, updater);
    changed = changed || next !== child;
    return next;
  });
  return changed ? { ...root, children } : root;
}

function updateNode(
  root: PaneNode,
  updater: (pane: PaneLeaf) => PaneLeaf,
): PaneNode {
  if (isLeaf(root)) {
    return updater(root);
  }
  let changed = false;
  const children = root.children.map((child) => {
    const next = updateNode(child, updater);
    changed = changed || next !== child;
    return next;
  });
  return changed ? { ...root, children } : root;
}

function detachTab(
  root: PaneNode,
  tabId: string,
): {
  root: PaneNode | null;
  tab: TerminalTab | null;
  sourcePaneId: string;
} {
  const found = findTab(root, tabId);
  if (!found) {
    return { root, tab: null, sourcePaneId: '' };
  }
  const remaining = found.pane.tabs.filter((tab) => tab.id !== tabId);
  if (remaining.length > 0) {
    const activeTabId = found.pane.activeTabId === tabId
      ? remaining[Math.min(found.index, remaining.length - 1)]?.id ?? remaining[0]!.id
      : found.pane.activeTabId ?? remaining[0]!.id;
    return {
      root: replacePane(root, found.pane.id, (pane) => ({
        ...pane,
        tabs: remaining,
        activeTabId,
      })),
      tab: found.tab,
      sourcePaneId: found.pane.id,
    };
  }
  return {
    root: removePane(root, found.pane.id).root,
    tab: found.tab,
    sourcePaneId: found.pane.id,
  };
}

function removePane(
  root: PaneNode,
  paneId: string,
): { root: PaneNode | null; removed: boolean } {
  if (isLeaf(root)) {
    return root.id === paneId
      ? { root: null, removed: true }
      : { root, removed: false };
  }
  const directIndex = root.children.findIndex((child) => isLeaf(child) && child.id === paneId);
  if (directIndex >= 0) {
    const children = root.children.filter((_, index) => index !== directIndex);
    const sizes = root.sizes.filter((_, index) => index !== directIndex);
    return {
      root: collapseSplit({ ...root, children, sizes }),
      removed: true,
    };
  }
  let removed = false;
  const children: PaneNode[] = [];
  const sizes: number[] = [];
  root.children.forEach((child, index) => {
    const result = removePane(child, paneId);
    removed = removed || result.removed;
    if (result.root === null) {
      return;
    }
    children.push(result.root);
    sizes.push(root.sizes[index] ?? 100 / root.children.length);
  });
  if (!removed) {
    return { root, removed: false };
  }
  return {
    root: collapseSplit({ ...root, children, sizes }),
    removed: true,
  };
}

function collapseSplit(split: PaneSplit): PaneNode | null {
  if (split.children.length === 0) {
    return null;
  }
  if (split.children.length === 1) {
    return split.children[0] ?? null;
  }
  return {
    ...split,
    sizes: normalizeSizes(split.sizes),
  };
}

function insertPaneBeside(
  root: PaneNode,
  targetPaneId: string,
  direction: SplitDirection,
  insertBefore: boolean,
  newPane: PaneLeaf,
  createSplitId: () => string,
): PaneNode {
  if (isLeaf(root)) {
    if (root.id !== targetPaneId) {
      return root;
    }
    return {
      type: 'split',
      id: createSplitId(),
      direction,
      sizes: [50, 50],
      children: insertBefore ? [newPane, root] : [root, newPane],
    };
  }

  const directIndex = root.children.findIndex(
    (child) => isLeaf(child) && child.id === targetPaneId,
  );
  if (directIndex >= 0 && root.direction === direction) {
    const children = [...root.children];
    const sizes = [...root.sizes];
    const targetSize = sizes[directIndex] ?? 100 / children.length;
    children.splice(insertBefore ? directIndex : directIndex + 1, 0, newPane);
    sizes.splice(directIndex, 1, targetSize / 2, targetSize / 2);
    return {
      ...root,
      children,
      sizes: normalizeSizes(sizes),
    };
  }

  let changed = false;
  const children = root.children.map((child) => {
    const next = insertPaneBeside(
      child,
      targetPaneId,
      direction,
      insertBefore,
      newPane,
      createSplitId,
    );
    changed = changed || next !== child;
    return next;
  });
  return changed ? { ...root, children } : root;
}

function clampIndex(index: number | undefined, max: number): number {
  if (index === undefined || !Number.isFinite(index)) {
    return max;
  }
  return Math.min(max, Math.max(0, Math.trunc(index)));
}

function cloneNode(node: PaneNode): PaneNode {
  if (isLeaf(node)) {
    return {
      ...node,
      tabs: node.tabs.map((tab) => ({
        ...tab,
        sessionId: null,
        shell: tab.shell ? { program: tab.shell.program, args: [...tab.shell.args] } : null,
      })),
    };
  }
  return {
    ...node,
    sizes: [...node.sizes],
    children: node.children.map(cloneNode),
  };
}
