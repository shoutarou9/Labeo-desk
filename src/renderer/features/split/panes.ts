/** Split Sessions: a binary tree of chat panes. At most four leaves. Ratio is the first child's share. */
export const MAX_PANES = 4;
export const MIN_PANE = 0.18;

export type SplitDir = 'row' | 'column';
export type DropEdge = 'left' | 'right' | 'top' | 'bottom';
export type DropZone = DropEdge | 'center';

export type Leaf<T extends { id: string }> = { kind: 'leaf'; pane: T };
export type Branch<T extends { id: string }> = {
  kind: 'split';
  id: string;
  direction: SplitDir;
  ratio: number;
  first: Layout<T>;
  second: Layout<T>;
};
export type Layout<T extends { id: string }> = Leaf<T> | Branch<T>;

let splitSeq = 0;
export const leaf = <T extends { id: string }>(pane: T): Leaf<T> => ({ kind: 'leaf', pane });

export function leaves<T extends { id: string }>(node: Layout<T>): T[] {
  return node.kind === 'leaf' ? [node.pane] : [...leaves(node.first), ...leaves(node.second)];
}

export const paneCount = <T extends { id: string }>(node: Layout<T>): number => leaves(node).length;

export function findPane<T extends { id: string }>(node: Layout<T>, id: string): T | null {
  if (node.kind === 'leaf') return node.pane.id === id ? node.pane : null;
  return findPane(node.first, id) ?? findPane(node.second, id);
}

export function mapPanes<T extends { id: string }>(node: Layout<T>, fn: (pane: T) => T): Layout<T> {
  if (node.kind === 'leaf') return { kind: 'leaf', pane: fn(node.pane) };
  return { ...node, first: mapPanes(node.first, fn), second: mapPanes(node.second, fn) };
}

/** The pane that sits in the top-right corner: right of a row, top of a column. */
export function topRightId<T extends { id: string }>(node: Layout<T>): string {
  if (node.kind === 'leaf') return node.pane.id;
  return topRightId(node.direction === 'row' ? node.second : node.first);
}

export function clampRatio(ratio: number, min = MIN_PANE): number {
  if (!Number.isFinite(ratio)) return 0.5;
  return Math.min(1 - min, Math.max(min, ratio));
}

export function dropZone(x: number, y: number, w: number, h: number): DropZone {
  const px = w > 0 ? x / w : 0.5;
  const py = h > 0 ? y / h : 0.5;
  if (px < 0.25) return 'left';
  if (px > 0.75) return 'right';
  if (py < 0.25) return 'top';
  if (py > 0.75) return 'bottom';
  return 'center';
}

function edgeSplit(edge: DropEdge): { direction: SplitDir; before: boolean } {
  if (edge === 'left') return { direction: 'row', before: true };
  if (edge === 'right') return { direction: 'row', before: false };
  if (edge === 'top') return { direction: 'column', before: true };
  return { direction: 'column', before: false };
}

function replaceLeaf<T extends { id: string }>(node: Layout<T>, id: string, next: Layout<T>): Layout<T> | null {
  if (node.kind === 'leaf') return node.pane.id === id ? next : null;
  const first = replaceLeaf(node.first, id, next);
  if (first) return { ...node, first };
  const second = replaceLeaf(node.second, id, next);
  return second ? { ...node, second } : null;
}

/** Split `targetId` toward `edge` and put `pane` in the new leaf. Null if the target is missing or the tree is full. */
export function splitPane<T extends { id: string }>(tree: Layout<T>, targetId: string, edge: DropEdge, pane: T, max = MAX_PANES): Layout<T> | null {
  if (paneCount(tree) >= max) return null;
  const target = findPane(tree, targetId);
  if (!target || target.id === pane.id) return null;
  const { direction, before } = edgeSplit(edge);
  const added = leaf(pane);
  const kept = leaf(target);
  const split: Branch<T> = {
    kind: 'split',
    id: `split-${++splitSeq}`,
    direction,
    ratio: 0.5,
    first: before ? added : kept,
    second: before ? kept : added,
  };
  return replaceLeaf(tree, targetId, split);
}

function firstId<T extends { id: string }>(node: Layout<T>): string {
  return node.kind === 'leaf' ? node.pane.id : firstId(node.first);
}

/** Remove a leaf and lift its sibling. Null if the id is missing or it is the last pane. */
export function closePane<T extends { id: string }>(tree: Layout<T>, id: string): { tree: Layout<T>; focusId: string } | null {
  if (tree.kind === 'leaf') return null;
  const walk = (node: Layout<T>): Layout<T> | null => {
    if (node.kind === 'leaf') return null;
    if (node.first.kind === 'leaf' && node.first.pane.id === id) return node.second;
    if (node.second.kind === 'leaf' && node.second.pane.id === id) return node.first;
    const first = walk(node.first);
    if (first) return { ...node, first };
    const second = walk(node.second);
    return second ? { ...node, second } : null;
  };
  const next = walk(tree);
  return next ? { tree: next, focusId: firstId(next) } : null;
}

export function swapPanes<T extends { id: string }>(tree: Layout<T>, a: string, b: string): Layout<T> {
  if (a === b) return tree;
  const pa = findPane(tree, a);
  const pb = findPane(tree, b);
  if (!pa || !pb) return tree;
  return mapPanes(tree, (p) => (p.id === a ? pb : p.id === b ? pa : p));
}

/** Move `fromId` onto `targetId`. Center swaps; an edge re-splits the target after the source is lifted. */
export function movePane<T extends { id: string }>(tree: Layout<T>, fromId: string, targetId: string, zone: DropZone): Layout<T> {
  if (fromId === targetId) return tree;
  const pane = findPane(tree, fromId);
  if (!pane || !findPane(tree, targetId)) return tree;
  if (zone === 'center') return swapPanes(tree, fromId, targetId);
  const lifted = closePane(tree, fromId);
  if (!lifted || !findPane(lifted.tree, targetId)) return tree;
  return splitPane(lifted.tree, targetId, zone, pane, paneCount(tree)) ?? tree;
}

export function setRatio<T extends { id: string }>(tree: Layout<T>, splitId: string, ratio: number): Layout<T> {
  if (tree.kind === 'leaf') return tree;
  if (tree.id === splitId) return { ...tree, ratio: clampRatio(ratio) };
  return { ...tree, first: setRatio(tree.first, splitId, ratio), second: setRatio(tree.second, splitId, ratio) };
}
