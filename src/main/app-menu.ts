// The application menu. Same roles and accelerators as Electron's default menu (undo, copy, reload, zoom, quit, …).
// Setting it as the application menu keeps those accelerators working when the bar is hidden.
// File menu follows the agent-workspace model: chats and folders only — no New file / Save / Close file.
import { BrowserWindow, Menu, type MenuItemConstructorOptions, shell, type WebContents } from 'electron';
import type { RecentFolder } from '../core/types/ports';
import { MENU_COMMAND_CHANNEL, NAVIGATE_CHANNEL, type MenuCommand, type MenuContext } from '../shared/ipc/contract';
import { buildFileMenuSpec } from './file-menu-spec';
import { t } from '../shared/copy/catalogue';

const sep = (id: string): MenuItemConstructorOptions => ({ id, type: 'separator' });

export interface AppMenuDeps {
  getContext(): MenuContext;
  getRecent(): readonly RecentFolder[];
  clearRecent(): void;
  send(cmd: MenuCommand, bw?: BrowserWindow | null): void;
  /** Help → updates and About. Absent in tests that only cover the other menus. */
  help?: HelpMenuDeps;
}

export interface HelpMenuDeps {
  /** Newer version found by the background check, or null. */
  availableVersion(): string | null;
  checkForUpdates(): void;
  showAbout(): void;
}

export function helpSubmenu(help: HelpMenuDeps | undefined): MenuItemConstructorOptions[] {
  const rows: MenuItemConstructorOptions[] = [];
  const version = help?.availableVersion() ?? null;
  if (help && version) rows.push({ id: 'help.update-available', label: t('update.availableMenu', { version }), click: () => help.checkForUpdates() }, sep('help.sep-update'));
  if (help) rows.push({ id: 'help.check-updates', label: t('update.checkMenu'), click: () => help.checkForUpdates() });
  rows.push({ id: 'help.learn-more', label: 'Learn More', click: () => { void shell.openExternal('https://www.electronjs.org'); } });
  if (help) rows.push(sep('help.sep-about'), { id: 'help.about', label: t('update.aboutMenu'), click: () => help.showAbout() });
  return rows;
}

function goHome(bw?: BrowserWindow | null) {
  const w = bw && !bw.isDestroyed() ? bw : BrowserWindow.getFocusedWindow();
  w?.webContents.send(NAVIGATE_CHANNEL, { taskId: null, focus: 'home' });
}

export function sendMenuCommand(cmd: MenuCommand, bw?: BrowserWindow | null) {
  const w = bw && !bw.isDestroyed() ? bw : BrowserWindow.getFocusedWindow();
  w?.webContents.send(MENU_COMMAND_CHANNEL, cmd);
}

function fileSubmenu(deps: AppMenuDeps): MenuItemConstructorOptions[] {
  const recent = deps.getRecent();
  const send = (cmd: MenuCommand) => (_i: unknown, bw: unknown) => {
    deps.send(cmd, bw instanceof BrowserWindow ? bw : null);
  };
  const clickFor = (id: string): MenuItemConstructorOptions['click'] | undefined => {
    if (id === 'file.new-chat') return send({ kind: 'new-chat' });
    if (id === 'file.open-folder') return send({ kind: 'open-folder' });
    if (id === 'file.close-chat') return send({ kind: 'close-chat' });
    if (id === 'file.settings') return send({ kind: 'settings' });
    if (id === 'file.clear-recent') return () => deps.clearRecent();
    return undefined;
  };

  const toOpts = (row: ReturnType<typeof buildFileMenuSpec>[number]): MenuItemConstructorOptions => {
    if (row.type === 'separator') return sep(row.id);
    if (row.type === 'submenu') {
      return {
        id: row.id,
        label: row.label ?? '',
        submenu: (row.submenu ?? []).map(toOpts),
      };
    }
    if (row.role === 'quit') return { id: row.id, label: row.label ?? 'Exit', role: 'quit' };
    const click = clickFor(row.id);
    const opt: MenuItemConstructorOptions = {
      id: row.id,
      label: row.label ?? '',
    };
    if (row.accelerator) opt.accelerator = row.accelerator;
    if (row.enabled !== undefined) opt.enabled = row.enabled;
    if (click) opt.click = click;
    return opt;
  };

  return buildFileMenuSpec(deps.getContext(), recent).map(toOpts);
}

export function buildAppMenu(deps: AppMenuDeps): Menu {
  const mac = process.platform === 'darwin';
  const edit: MenuItemConstructorOptions[] = [
    { id: 'edit.undo', role: 'undo' }, { id: 'edit.redo', role: 'redo' }, sep('edit.sep1'),
    { id: 'edit.cut', role: 'cut' }, { id: 'edit.copy', role: 'copy' }, { id: 'edit.paste', role: 'paste' },
  ];
  if (mac) edit.push({ id: 'edit.paste-match', role: 'pasteAndMatchStyle' });
  edit.push({ id: 'edit.delete', role: 'delete' }, sep('edit.sep2'), { id: 'edit.select-all', role: 'selectAll' });
  if (mac) edit.push({ id: 'edit.speech', label: 'Speech', submenu: [{ id: 'edit.speech.start', role: 'startSpeaking' }, { id: 'edit.speech.stop', role: 'stopSpeaking' }] });

  const windowMenu: MenuItemConstructorOptions[] = [
    { id: 'window.minimize', role: 'minimize' }, { id: 'window.zoom', role: 'zoom' },
  ];
  if (mac) windowMenu.push(sep('window.sep1'), { id: 'window.front', role: 'front' }, sep('window.sep2'), { id: 'window.list', role: 'window' });
  else windowMenu.push({ id: 'window.close', role: 'close' });

  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{ role: 'appMenu' as const }] : []),
    { id: 'file', label: 'File', submenu: fileSubmenu(deps) },
    { id: 'edit', label: 'Edit', submenu: edit },
    {
      id: 'view', label: 'View',
      submenu: [
        { id: 'view.home', label: 'Home', accelerator: 'CmdOrCtrl+Shift+H', click: (_i, bw) => goHome(bw instanceof BrowserWindow ? bw : null) },
        sep('view.sep-home'),
        { id: 'view.reload', role: 'reload' }, { id: 'view.force-reload', role: 'forceReload' }, { id: 'view.dev-tools', role: 'toggleDevTools' }, sep('view.sep1'),
        { id: 'view.reset-zoom', role: 'resetZoom' }, { id: 'view.zoom-in', role: 'zoomIn' }, { id: 'view.zoom-out', role: 'zoomOut' }, sep('view.sep2'),
        { id: 'view.full-screen', role: 'togglefullscreen' },
      ],
    },
    { id: 'window', label: 'Window', submenu: windowMenu },
    { id: 'help', label: 'Help', submenu: helpSubmenu(deps.help) },
  ];
  return Menu.buildFromTemplate(template);
}

const EDIT: Record<string, (wc: WebContents) => void> = {
  undo: (wc) => wc.undo(),
  redo: (wc) => wc.redo(),
  cut: (wc) => wc.cut(),
  copy: (wc) => wc.copy(),
  paste: (wc) => wc.paste(),
  pasteandmatchstyle: (wc) => wc.pasteAndMatchStyle(),
  delete: (wc) => wc.delete(),
  selectall: (wc) => wc.selectAll(),
};

/** Run a menu item that belongs to this menu. Edit roles hit the page so the focused field keeps the command. */
export function invokeMenuItem(menu: Menu, id: string, wc: WebContents): boolean {
  if (!/^[\w.-]{1,80}$/.test(id)) return false;
  const item = menu.getMenuItemById(id);
  if (!item || item.type === 'separator' || !item.enabled) return false;
  if (id === 'view.home') { goHome(BrowserWindow.fromWebContents(wc)); return true; }
  const edit = item.role ? EDIT[item.role.toLowerCase()] : undefined;
  if (edit) { edit(wc); return true; }
  item.click();
  return true;
}
