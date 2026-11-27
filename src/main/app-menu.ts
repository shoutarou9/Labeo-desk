// The application menu. Same roles and accelerators as Electron's default menu (undo, copy, reload, zoom, quit, …).
// Setting it as the application menu keeps those accelerators working when no menu is open. On Windows the native
// bar is hidden and the renderer draws the dropdown from describeBar(). On macOS this stays the native menu bar.
// File menu follows the agent-workspace model: chats and folders only — no New file / Save / Close file.
import { BrowserWindow, Menu, type MenuItem, type MenuItemConstructorOptions, shell, type WebContents } from 'electron';
import type { RecentFolder } from '../core/types/ports';
import type { MenuDesc, MenuItemDesc } from '../shared/chrome';
import { MENU_COMMAND_CHANNEL, NAVIGATE_CHANNEL, type MenuCommand, type MenuContext } from '../shared/ipc/contract';
import { buildFileMenuSpec } from './file-menu-spec';
import { t } from '../shared/copy/catalogue';

export const MENU_IDS = ['file', 'edit', 'view', 'window', 'help'] as const;
export type MenuId = (typeof MENU_IDS)[number];

const sep = (id: string): MenuItemConstructorOptions => ({ id, type: 'separator' });

export function isMenuId(v: unknown): v is MenuId {
  return typeof v === 'string' && (MENU_IDS as readonly string[]).includes(v);
}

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

const FILE_HIDE_ACCEL = new Set([
  'file.new-chat', 'file.new-project', 'file.open-folder', 'file.open-recent', 'file.close-chat',
  'file.close-folder', 'file.settings', 'file.exit', 'file.clear-recent',
]);

function fileSubmenu(deps: AppMenuDeps): MenuItemConstructorOptions[] {
  const recent = deps.getRecent();
  const send = (cmd: MenuCommand) => (_i: unknown, bw: unknown) => {
    deps.send(cmd, bw instanceof BrowserWindow ? bw : null);
  };
  const clickFor = (id: string): MenuItemConstructorOptions['click'] | undefined => {
    if (id === 'file.new-chat') return send({ kind: 'new-chat' });
    if (id === 'file.new-project') return send({ kind: 'new-project' });
    if (id === 'file.open-folder') return send({ kind: 'open-folder' });
    if (id === 'file.close-chat') return send({ kind: 'close-chat' });
    if (id === 'file.close-folder') return send({ kind: 'close-folder' });
    if (id === 'file.settings') return send({ kind: 'settings' });
    if (id === 'file.clear-recent') return () => deps.clearRecent();
    const m = /^file\.recent\.(\d+)$/.exec(id);
    if (m) {
      const row = recent[Number(m[1])];
      if (!row) return undefined;
      return (_i, bw) => {
        if (!row.exists) return;
        deps.send({ kind: 'open-recent', path: row.path }, bw instanceof BrowserWindow ? bw : null);
      };
    }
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

const MODS = ['Ctrl', 'Shift', 'Alt'] as const;

/** Windows labels: modifier order Ctrl, Shift, Alt, and Zoom In as Ctrl+= rather than Ctrl++. */
export function acceleratorText(accelerator: string): string {
  const mods = new Set<string>();
  const keys: string[] = [];
  for (const part of accelerator.split('+')) {
    if (!part) continue;
    if (/^(CommandOrControl|CmdOrCtrl|Control|Ctrl|Cmd|Command|Super|Meta)$/.test(part)) mods.add('Ctrl');
    else if (part === 'Shift') mods.add('Shift');
    else if (part === 'Alt' || part === 'Option' || part === 'AltGr') mods.add('Alt');
    else if (part === 'Plus' || part === '=') keys.push('=');
    else keys.push(part);
  }
  return [...MODS.filter((m) => mods.has(m)), ...keys].join('+');
}

/** Reload and DevTools stay registered for accelerators, and show in the dropdown only during dev. */
const DEV_ONLY = new Set(['view.reload', 'view.force-reload', 'view.dev-tools', 'view.sep1']);

function describeItem(item: MenuItem, hideAccel: boolean): MenuItemDesc {
  const type = item.type === 'separator' || item.type === 'submenu' || item.type === 'checkbox' || item.type === 'radio' ? item.type : 'normal';
  const fileRow = item.id.startsWith('file.') || FILE_HIDE_ACCEL.has(item.id);
  return {
    id: item.id,
    type,
    label: item.label,
    accelerator: hideAccel || fileRow || !item.accelerator ? null : acceleratorText(item.accelerator),
    enabled: item.enabled,
    checked: item.checked,
    submenu: item.submenu ? [...item.submenu.items].map((child) => describeItem(child, hideAccel || fileRow)) : [],
  };
}

/** Top-level menus the custom bar shows, in menu order. `dev` keeps Reload and DevTools in View. */
export function describeBar(menu: Menu, dev: boolean): MenuDesc[] {
  return menu.items.filter((item) => item.submenu && isMenuId(item.id)).map((item) => ({
    id: item.id,
    label: item.label,
    items: [...item.submenu!.items].map((row) => describeItem(row, false)).filter((row) => dev || !DEV_ONLY.has(row.id)),
  }));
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
