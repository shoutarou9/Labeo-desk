import path from 'node:path';

/**
 * Per-Windows-user locations (docs/01 "Data locations"), never hardcoded user paths.
 * `LABEO_DATA_ROOT` redirects everything to one folder; tests and the E2E suite use it to run in isolation.
 */
export function labeoPaths(env: NodeJS.ProcessEnv = process.env, packaged = false) {
  const local = env.LOCALAPPDATA;
  if (!env.LABEO_DATA_ROOT && !local) throw new Error('LOCALAPPDATA is not set');
  // The installed app keeps its own data (%LOCALAPPDATA%\Labeo-App); development keeps %LOCALAPPDATA%\Labeo.
  const root = env.LABEO_DATA_ROOT ?? path.join(local as string, packaged ? 'Labeo-App' : 'Labeo');
  return {
    root,
    database: path.join(root, 'data', 'labeo.db'),
    logs: path.join(root, 'logs'),
    checkpoints: path.join(root, 'checkpoints'),
    runs: path.join(root, 'runs'),
    /** User-wide skill vault. Dev: %LOCALAPPDATA%\Labeo\skills. Installed: %LOCALAPPDATA%\Labeo-App\skills. */
    skills: path.join(root, 'skills'),
  } as const;
}
