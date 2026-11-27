import path from 'node:path';

/** Folder name of the installed app's data. Development (`npm run dev`) keeps the default `Labeo` folders. */
export const PACKAGED_DATA_DIR = 'Labeo-App';

interface PathApp {
  readonly isPackaged: boolean;
  getPath(name: 'appData'): string;
  setPath(name: 'userData', value: string): void;
}

/**
 * Keeps the installed app's Electron userData (%APPDATA%\Labeo-App) apart from development's (%APPDATA%\Labeo).
 * Must run before anything reads `app.getPath('userData')` (stores, logs, session partitions, app ready).
 * Nothing is migrated: the installed app starts fresh.
 */
export function applyUserDataPath(app: PathApp): string | null {
  if (!app.isPackaged) return null;
  const dir = path.join(app.getPath('appData'), PACKAGED_DATA_DIR);
  app.setPath('userData', dir);
  return dir;
}
