import {
  cloneLayoutDocument,
  countTerminals,
  createEmptyLayout,
} from './tree';
import type { LayoutDocument } from './types';

export type StartupRestoreSkipReason = 'empty' | 'limit';

export interface StartupRestoreResult {
  layout: LayoutDocument;
  terminalCount: number;
  skippedReason: StartupRestoreSkipReason | null;
}

export function prepareStartupLayout(
  savedLayout: LayoutDocument | null,
  sessionLimit: number,
): StartupRestoreResult {
  if (!savedLayout) {
    return {
      layout: createEmptyLayout(),
      terminalCount: 0,
      skippedReason: 'empty',
    };
  }
  const terminalCount = countTerminals(savedLayout.root);
  if (terminalCount === 0) {
    return {
      layout: createEmptyLayout(),
      terminalCount: 0,
      skippedReason: 'empty',
    };
  }
  if (!Number.isFinite(sessionLimit) || terminalCount > sessionLimit) {
    return {
      layout: createEmptyLayout(),
      terminalCount,
      skippedReason: 'limit',
    };
  }
  return {
    layout: cloneLayoutDocument(savedLayout),
    terminalCount,
    skippedReason: null,
  };
}
