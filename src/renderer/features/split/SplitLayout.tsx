import type { ReactNode } from 'react';
import { t } from '../../../shared/copy/catalogue';
import type { DropZone, Layout, SplitDir } from './panes';

export function SplitTree<T extends { id: string }>({ node, renderLeaf, onRatio, onRatioReset }: {
  node: Layout<T>;
  renderLeaf: (pane: T) => ReactNode;
  onRatio: (splitId: string, ratio: number) => void;
  onRatioReset: (splitId: string) => void;
}) {
  if (node.kind === 'leaf') return <>{renderLeaf(node.pane)}</>;
  return (
    <div className={`session-split is-${node.direction}`} data-split={node.id}>
      <div className="session-slot" style={{ flex: `${node.ratio} 1 0%` }}>
        <SplitTree node={node.first} renderLeaf={renderLeaf} onRatio={onRatio} onRatioReset={onRatioReset} />
      </div>
      <SplitSash direction={node.direction} splitId={node.id} onRatio={onRatio} onReset={onRatioReset} />
      <div className="session-slot" style={{ flex: `${1 - node.ratio} 1 0%` }}>
        <SplitTree node={node.second} renderLeaf={renderLeaf} onRatio={onRatio} onRatioReset={onRatioReset} />
      </div>
    </div>
  );
}

function SplitSash({ direction, splitId, onRatio, onReset }: {
  direction: SplitDir; splitId: string; onRatio: (splitId: string, ratio: number) => void; onReset: (splitId: string) => void;
}) {
  return (
    <div
      className={`session-sash is-${direction}`}
      role="separator"
      aria-orientation={direction === 'row' ? 'vertical' : 'horizontal'}
      aria-label={t('split.resize')}
      data-testid="session-sash"
      onDoubleClick={() => onReset(splitId)}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const sash = e.currentTarget;
        const box = sash.parentElement?.getBoundingClientRect();
        if (!box) return;
        sash.setPointerCapture(e.pointerId);
        sash.parentElement?.classList.add('is-resizing');
        const move = (ev: PointerEvent) => {
          const ratio = direction === 'row'
            ? (ev.clientX - box.left) / box.width
            : (ev.clientY - box.top) / box.height;
          onRatio(splitId, ratio);
        };
        const up = () => {
          sash.parentElement?.classList.remove('is-resizing');
          sash.releasePointerCapture(e.pointerId);
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }}
    />
  );
}

const DROP_LABEL = {
  left: 'split.dropLeft', right: 'split.dropRight', top: 'split.dropTop', bottom: 'split.dropBottom',
} as const;

export function DropHint({ zone, swap }: { zone: DropZone; swap: boolean }) {
  const label = zone === 'center' ? t(swap ? 'split.dropSwap' : 'split.dropOpen') : t(DROP_LABEL[zone]);
  return <div className={`drop-hint is-${zone}`} data-testid="drop-hint" data-zone={zone}><span>{label}</span></div>;
}

export function DragGhost({ x, y, label }: { x: number; y: number; label: string }) {
  return <div className="drag-ghost" style={{ left: x + 12, top: y + 12 }} data-testid="drag-ghost">{label}</div>;
}

export function paneAtPoint(x: number, y: number): { id: string; rect: DOMRect } | null {
  const el = document.elementFromPoint(x, y)?.closest('[data-pane]');
  if (!(el instanceof HTMLElement) || !el.dataset.pane) return null;
  const rect = el.getBoundingClientRect();
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
  return { id: el.dataset.pane, rect };
}
