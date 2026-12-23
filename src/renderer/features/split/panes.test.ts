import { describe, expect, it } from 'vitest';
import {
  closePane, dropZone, findPane, leaf, leaves, MAX_PANES, MIN_PANE, movePane, paneCount,
  setRatio, splitPane, swapPanes, topRightId, type Layout,
} from './panes';

type P = { id: string };
const p = (id: string): P => ({ id });
const ids = (tree: Layout<P>) => leaves(tree).map((x) => x.id);

describe('split tree', () => {
  it('splits a leaf toward each edge and refuses a fifth pane', () => {
    let tree: Layout<P> = leaf(p('a'));
    tree = splitPane(tree, 'a', 'right', p('b'))!;
    expect(ids(tree)).toEqual(['a', 'b']);
    expect(tree.kind === 'split' && tree.direction).toBe('row');
    tree = splitPane(tree, 'b', 'bottom', p('c'))!;
    expect(ids(tree)).toEqual(['a', 'b', 'c']);
    tree = splitPane(tree, 'a', 'top', p('d'))!;
    expect(paneCount(tree)).toBe(4);
    expect(splitPane(tree, 'a', 'left', p('e'))).toBeNull();
    expect(MAX_PANES).toBe(4);
    expect(MIN_PANE).toBe(0.18);
  });

  it('closes a leaf by lifting its sibling, in any order, and never leaves a broken tree', () => {
    let tree: Layout<P> = leaf(p('a'));
    tree = splitPane(tree, 'a', 'right', p('b'))!;
    tree = splitPane(tree, 'b', 'bottom', p('c'))!;
    tree = splitPane(tree, 'a', 'bottom', p('d'))!;
    for (const id of ['c', 'a', 'd', 'b']) {
      const closed = closePane(tree, id);
      if (!closed) break;
      tree = closed.tree;
      expect(findPane(tree, id)).toBeNull();
      expect(leaves(tree).every((x) => x.id)).toBe(true);
    }
    expect(paneCount(tree)).toBe(1);
    expect(closePane(tree, leaves(tree)[0]!.id)).toBeNull();
  });

  it('moves a pane to an edge, swaps on the center, and keeps the leaf count', () => {
    let tree: Layout<P> = leaf(p('a'));
    tree = splitPane(tree, 'a', 'right', p('b'))!;
    tree = splitPane(tree, 'b', 'bottom', p('c'))!;
    tree = movePane(tree, 'c', 'a', 'left');
    expect(ids(tree).sort()).toEqual(['a', 'b', 'c']);
    expect(paneCount(tree)).toBe(3);
    tree = swapPanes(tree, 'a', 'b');
    expect(findPane(tree, 'a')?.id).toBe('a');
    expect(paneCount(tree)).toBe(3);
    expect(movePane(tree, 'a', 'a', 'right')).toBe(tree);
  });

  it('picks the top-right leaf, clamps a sash, and reads a drop zone from the pointer', () => {
    let tree: Layout<P> = leaf(p('a'));
    tree = splitPane(tree, 'a', 'right', p('b'))!;
    tree = splitPane(tree, 'b', 'bottom', p('c'))!;
    expect(topRightId(tree)).toBe('b');
    tree = setRatio(tree, tree.kind === 'split' ? tree.id : '', 0.01);
    expect(tree.kind === 'split' && tree.ratio).toBe(MIN_PANE);
    expect(dropZone(10, 50, 100, 100)).toBe('left');
    expect(dropZone(90, 50, 100, 100)).toBe('right');
    expect(dropZone(50, 10, 100, 100)).toBe('top');
    expect(dropZone(50, 90, 100, 100)).toBe('bottom');
    expect(dropZone(50, 50, 100, 100)).toBe('center');
  });
});
