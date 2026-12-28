import {
  MIN_PANE_HEIGHT,
  MIN_PANE_WIDTH,
  type PaneNode,
} from './types';
import { isLeaf } from './tree';

export interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PaneGeometry {
  paneId: string;
  rect: LayoutRect;
}

export interface SplitterGeometry {
  key: string;
  splitId: string;
  boundaryIndex: number;
  direction: 'horizontal' | 'vertical';
  parentRect: LayoutRect;
  x: number;
  y: number;
  width: number;
  height: number;
  sizes: number[];
  beforePercent: number;
}

export interface LayoutGeometry {
  panes: PaneGeometry[];
  splitters: SplitterGeometry[];
  requiredWidth: number;
  requiredHeight: number;
}

const ROOT_RECT: LayoutRect = { x: 0, y: 0, width: 1, height: 1 };

export function computeLayoutGeometry(root: PaneNode | null): LayoutGeometry {
  const panes: PaneGeometry[] = [];
  const splitters: SplitterGeometry[] = [];
  if (root) {
    visit(root, ROOT_RECT, panes, splitters);
  }
  let requiredWidth = 0;
  let requiredHeight = 0;
  for (const pane of panes) {
    if (pane.rect.width > 0) {
      requiredWidth = Math.max(requiredWidth, MIN_PANE_WIDTH / pane.rect.width);
    }
    if (pane.rect.height > 0) {
      requiredHeight = Math.max(requiredHeight, MIN_PANE_HEIGHT / pane.rect.height);
    }
  }
  return { panes, splitters, requiredWidth, requiredHeight };
}

function visit(
  node: PaneNode,
  rect: LayoutRect,
  panes: PaneGeometry[],
  splitters: SplitterGeometry[],
): void {
  if (isLeaf(node)) {
    if (node.tabs.length > 0) {
      panes.push({ paneId: node.id, rect });
    }
    return;
  }
  const total = node.sizes.reduce((sum, size) => sum + size, 0);
  if (total <= 0) {
    return;
  }
  const isHorizontal = node.direction === 'horizontal';
  let offset = 0;
  node.children.forEach((child, index) => {
    const share = (node.sizes[index] ?? 0) / total;
    const childRect: LayoutRect = isHorizontal
      ? {
          x: rect.x + rect.width * offset,
          y: rect.y,
          width: rect.width * share,
          height: rect.height,
        }
      : {
          x: rect.x,
          y: rect.y + rect.height * offset,
          width: rect.width,
          height: rect.height * share,
        };
    visit(child, childRect, panes, splitters);
    offset += share;
    if (index < node.children.length - 1) {
      const boundary = isHorizontal ? childRect.x + childRect.width : childRect.y + childRect.height;
      splitters.push({
        key: `${node.id}:${index}`,
        splitId: node.id,
        boundaryIndex: index,
        direction: node.direction,
        parentRect: rect,
        x: isHorizontal ? boundary : rect.x,
        y: isHorizontal ? rect.y : boundary,
        width: isHorizontal ? 0 : rect.width,
        height: isHorizontal ? rect.height : 0,
        sizes: [...node.sizes],
        beforePercent: node.sizes[index] ?? 50,
      });
    }
  });
}
