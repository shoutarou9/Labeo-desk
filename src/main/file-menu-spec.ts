// Pure File menu shape for the agent-workspace model (no Electron). Used by app-menu and unit tests.
import type { RecentFolder } from '../core/types/ports';
import type { MenuContext } from '../shared/ipc/contract';

export interface FileMenuRow {
  readonly id: string;
  readonly type: 'normal' | 'separator' | 'submenu';
  readonly label?: string;
  readonly accelerator?: string;
  readonly enabled?: boolean;
  readonly role?: 'quit';
  readonly submenu?: readonly FileMenuRow[];
}

export function buildFileMenuSpec(ctx: MenuContext, recent: readonly RecentFolder[]): readonly FileMenuRow[] {
  const recentRows: FileMenuRow[] = recent.map((r, i) => ({
    id: `file.recent.${i}`,
    type: 'normal',
    label: r.label,
    enabled: r.exists,
  }));
  if (recentRows.length > 0) recentRows.push({ id: 'file.recent.sep', type: 'separator' });
  recentRows.push({ id: 'file.clear-recent', type: 'normal', label: 'Clear recent', enabled: recent.length > 0 });

  return [
    { id: 'file.new-chat', type: 'normal', label: 'New chat', accelerator: 'CmdOrCtrl+N', enabled: ctx.hasFolder },
    { id: 'file.new-project', type: 'normal', label: 'New project…' },
    { id: 'file.sep-create', type: 'separator' },
    { id: 'file.open-folder', type: 'normal', label: 'Open folder…', accelerator: 'CmdOrCtrl+O' },
    { id: 'file.open-recent', type: 'submenu', label: 'Open recent', submenu: recentRows },
    { id: 'file.sep-open', type: 'separator' },
    { id: 'file.close-chat', type: 'normal', label: 'Close chat', accelerator: 'CmdOrCtrl+W', enabled: ctx.hasChat },
    { id: 'file.close-folder', type: 'normal', label: 'Close folder', enabled: ctx.hasFolder },
    { id: 'file.sep-close', type: 'separator' },
    { id: 'file.settings', type: 'normal', label: 'Settings…', accelerator: 'CmdOrCtrl+,' },
    { id: 'file.exit', type: 'normal', label: 'Exit', role: 'quit' },
  ];
}
