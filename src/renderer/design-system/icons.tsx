// Labeo's own line icons (Rev 16), with Lucide standing in where it has a direct equivalent (see LUCIDE_FOR): 16 px grid, 1.5 px stroke, currentColor. Agent marks are the vendors' official logo
// marks, bundled as local SVGs in ./brand (see its README for sources), drawn by CSS (.brand-<mark>) so the theme can
// pick the right variant; the 'generic' mark is a neutral glyph Labeo draws itself.
import type { AgentMark as Mark } from '../../core/types/agent';
import { monogram } from '../features/sidebar/model';
import {
  ArrowLeft, ArrowRight, Blocks, Check, Copy, LoaderCircle, ChevronDown, ChevronRight, Ellipsis, EllipsisVertical, ExternalLink, File, Folder, FolderOpen,
  FolderPlus, Github, Globe, Info, Lock, Paperclip, Plus, RotateCw, Share, TriangleAlert, X, FilePen, ShieldCheck, Undo2, FileDiff, Sparkles, UserPlus, UsersRound, type LucideIcon as LucideComponent,
} from 'lucide-react';

const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
const PATHS = {
  search: <><circle cx="7" cy="7" r="4" /><path d="m10 10 3 3" /></>,
  pin: <path d="M6 2.5h4M7 2.5v4L4.5 9h7L9 6.5v-4M8 9v4.5" />,
  clock: <><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></>,
  house: <><path d="M2.5 7.5 8 2.5l5.5 5" /><path d="M4.5 6.75v6.75h7V6.75" /></>,
  inbox: <><path d="M2.5 9.5 4 3.5h8l1.5 6v3h-11z" /><path d="M2.5 9.5h3l1 1.5h3l1-1.5h3" /></>,
  settings: <><circle cx="8" cy="8" r="2" /><path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2" /></>,
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1" />,
  retry: <><path d="M12.5 8a4.5 4.5 0 1 1-1.3-3.2" /><path d="M12.5 2.5v2.8H9.7" /></>,
  play: <path d="M5 3.5v9l7-4.5z" />,
  terminal: <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="m4.5 6.5 2 1.75-2 1.75M8.5 10.5H11.5" /></>,
  sidebar: <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M6 3v10" /></>,
  send: <path d="M8 13V3.5M4 7.5 8 3.5l4 4" />,
  dot: <circle cx="8" cy="8" r="2.5" fill="currentColor" />,
  arrowDown: <path d="M8 3v10M4 9l4 4 4-4" />,
  /** Lucide-style marks for Settings nav. */
  sliders: <><path d="M3 5h10M3 11h10" /><circle cx="6" cy="5" r="1.5" /><circle cx="10" cy="11" r="1.5" /></>,
  bot: <><rect x="3" y="5" width="10" height="8" rx="2" /><path d="M8 5V3.5M5.5 9h.01M10.5 9h.01M6 11.5h4" /></>,
  bell: <><path d="M4.5 11.5h7l-1-1.2V7a2.5 2.5 0 0 0-5 0v3.3z" /><path d="M7 13a1 1 0 0 0 2 0" /></>,
  keyboard: <><rect x="2" y="4.5" width="12" height="7" rx="1.5" /><path d="M4.5 7h1M7.5 7h1M10.5 7h1M5.5 9.5h5" /></>,
} as const;
/** Names drawn by Lucide (ISC/MIT, lucide.dev) instead of a hand-made path: direct equivalents only. */
const LUCIDE_FOR: Record<string, LucideComponent> = {
  plus: Plus, check: Check, more: Ellipsis, chevron: ChevronRight, folder: Folder, folderOpen: FolderOpen, folderPlus: FolderPlus, close: X, blocks: Blocks, github: Github, copy: Copy, loader: LoaderCircle,
  userPlus: UserPlus, teammate: UsersRound, warning: TriangleAlert,
};
export type IconName = keyof typeof PATHS | 'plus' | 'check' | 'more' | 'chevron' | 'folder' | 'folderOpen' | 'folderPlus' | 'close' | 'blocks' | 'github' | 'copy' | 'loader' | 'userPlus' | 'teammate' | 'warning';

/** The tray mark: a green circle with L (same colour as the notification badge). */
export function AppMark({ size = 16 }: { size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="7" fill="#0D8547" />
      <path d="M5.1 3.8h1.7v6.1h3.6V11.5H5.1z" fill="#fff" />
    </svg>
  );
}

export function Icon({ name, size = 16, className, strokeWidth = 1.5 }: { name: IconName; size?: number; className?: string; strokeWidth?: number }) {
  const L = LUCIDE_FOR[name];
  // Lucide draws on a 24 px grid; scale the stroke so a 16-grid width of 1.5 keeps the same rendered weight.
  if (L) return <L className={`icon${className ? ` ${className}` : ''}`} size={size} strokeWidth={strokeWidth * 1.5} aria-hidden="true" focusable="false" />;
  return <svg className={`icon${className ? ` ${className}` : ''}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false" {...P} strokeWidth={strokeWidth}>{PATHS[name as keyof typeof PATHS]}</svg>;
}

/** The agent's mark: its official logo (CSS background, .brand-<mark>), or a neutral glyph for a generic agent. */
export function AgentMark({ mark, size = 14, title }: { mark: Mark; size?: number; title?: string }) {
  return (
    <span className={`agent-mark mark-${mark}`} title={title} data-testid="agent-mark" data-mark={mark}>
      {mark === 'generic'
        ? <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false" {...P}><circle cx="8" cy="8" r="5.5" /><circle cx="8" cy="8" r="1.75" fill="currentColor" /></svg>
        : <span className={`brand-mark brand-${mark}`} style={{ width: size, height: size }} aria-hidden="true" />}
    </span>
  );
}

/** Lucide icons (lucide-react; ISC, with Feather portions MIT) used by the agent picker, composer and browser panel. */
const LUCIDE = {
  globe: Globe, arrowLeft: ArrowLeft, arrowRight: ArrowRight, rotateCw: RotateCw, externalLink: ExternalLink, chevronDown: ChevronDown,
  chevronRight: ChevronRight, check: Check, paperclip: Paperclip, file: File, x: X, lock: Lock, triangleAlert: TriangleAlert, info: Info,
  share: Share, moreVertical: EllipsisVertical, filePen: FilePen, shieldCheck: ShieldCheck, undo: Undo2, fileDiff: FileDiff, sparkles: Sparkles,
} as const;
export function LucideIcon({ name, size = 16, className, strokeWidth = 2 }: { name: keyof typeof LUCIDE; size?: number; className?: string; strokeWidth?: number }) {
  const L = LUCIDE[name];
  return <L className={`icon${className ? ` ${className}` : ''}`} size={size} strokeWidth={strokeWidth} aria-hidden="true" focusable="false" />;
}

/** A project's monogram tile (neutral; projects have no icon of their own). */
export function ProjectTile({ name, size = 16 }: { name: string; size?: number }) {
  return <span className="project-tile" style={{ width: size, height: size, fontSize: Math.round(size * 0.5) }} aria-hidden="true">{monogram(name)}</span>;
}
