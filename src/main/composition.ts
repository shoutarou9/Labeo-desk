// Composition root: the only place that knows every concrete class (docs/04 rule 5). Builds on the headless
// composition (shared with the orchestration tests) and adds what only the Electron app has.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { pathToFileURL } from 'node:url';
import type { AgentId } from '../core/types/primitives';
import type { VendorSignInState } from '../core/types/signin';
import { createFileLogger, type Logger } from '../infra/log/logger';
import type { Encryptor } from '../infra/secrets/secret-store';
import type { AgentAdapter } from '../core/types/adapter';
import { createClaudeCodeAdapter } from '../adapters/claude-code';
import { createCursorAdapter } from '../adapters/cursor-cli';
import { cursorDevPaths } from '../adapters/cursor-cli/dev-paths';
import { claudeReplayPath } from '../adapters/claude-code/dev-paths';
import { composeHeadless, type AdapterContext, type NotifyShell } from './headless';
import { allowPendingAuthModes } from './build-channel';
import type { labeoPaths } from './paths';

export type Services = ReturnType<typeof composeHeadless> & {
  readonly logger: Logger;
  readonly supervisorExe: string;
  /** Sign-in state changes (the login URL is live only: pushed to the window, never stored or logged). */
  onSignInState(listener: (agentId: AgentId, state: VendorSignInState) => void): () => void;
  readonly testAgents: boolean;
};

/**
 * Zero-cost agents for the E2E suite (M6): the Claude replay CLI and the Cursor worker with the fake SDK, run with
 * Node + tsx. Honoured only by an unpackaged build (`npm run build` + `electron out/main/index.js`) with
 * `LABEO_TEST_AGENTS=1` and `LABEO_TEST_NODE` set: an installed Labeo can never load them.
 */
export function testAgentsFrom(env: NodeJS.ProcessEnv): { node: string; root: string } | null {
  if (app.isPackaged || env.LABEO_TEST_AGENTS !== '1' || !env.LABEO_TEST_NODE) return null;
  return { node: env.LABEO_TEST_NODE, root: appRoot() };
}

/**
 * The app's root: inside app.asar when packaged; in development the project folder (the nearest folder with a
 * package.json above the entry, since `electron out/main/index.js` reports out\main as the app path).
 */
export function appRoot(): string {
  if (app.isPackaged) return app.getAppPath();
  let dir = app.getAppPath();
  for (let i = 0; i < 6 && !fs.existsSync(path.join(dir, 'package.json')); i++) dir = path.dirname(dir);
  return dir;
}

/** labeo-supervisor.exe: shipped under resources\bin in the installed app, built into build\bin during development. */
export function supervisorPath(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'bin', 'labeo-supervisor.exe') : path.join(appRoot(), 'build', 'bin', 'labeo-supervisor.exe');
}

/** The Cursor worker entry, built next to main (`out/main/cursor-worker.js`, inside app.asar when packaged). */
export function cursorWorkerPath(): string { return path.join(appRoot(), 'out', 'main', 'cursor-worker.js'); }

/** Every agent this build ships. */
export const shippedAdapters = (ctx: AdapterContext): readonly AgentAdapter[] => [
  createClaudeCodeAdapter(),
  createCursorAdapter({ workerModule: cursorWorkerPath() }),
];

export function compose(paths: ReturnType<typeof labeoPaths>, encryptor: Encryptor, opts: { readonly adapters?: (ctx: AdapterContext) => readonly AgentAdapter[]; readonly notify?: NotifyShell } = {}): Services {
  const adapters = opts.adapters ?? shippedAdapters;
  const supervisorExe = supervisorPath();
  const signInBus = new EventEmitter();
  let logger: Logger | undefined;
  const test = testAgentsFrom(process.env);
  const headless = composeHeadless({
    dataRoot: paths.root,
    supervisorExe,
    // JS entry points (npm shims, the Cursor worker) run on Labeo's own Electron binary in Node mode.
    scriptRunner: test
      ? { exe: test.node, args: ['--import', pathToFileURL(path.join(test.root, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href], env: {} }
      : { exe: process.execPath, args: [], env: { ELECTRON_RUN_AS_NODE: '1' } },
    encryptor,
    adapters: test
      ? (ctx) => [
        createClaudeCodeAdapter({ graceMs: 2000 }),
        createCursorAdapter({ workerModule: cursorDevPaths(test.root).worker, fakeSdkModule: cursorDevPaths(test.root).fakeSdk, graceMs: 2000 }),
      ]
      : adapters,
    ...(test ? { knownExecutables: { claude: claudeReplayPath(test.root) } } : {}),
    allowPendingAuthModes,
    autoSchedule: true,
    onSignInState: (agentId, state) => { signInBus.emit('state', agentId, state); },
    // The logger needs the headless redactor, so it is bound after composition.
    onSignInWarning: (message, data) => { logger?.log('warn', 'sign-in', message, data); },
    ...(opts.notify ? { notify: opts.notify } : {}),
  });
  logger = createFileLogger({ dir: paths.logs, redactor: headless.redactor });
  return {
    ...headless, logger, supervisorExe, testAgents: test !== null,
    onSignInState(listener) { signInBus.on('state', listener); return () => { signInBus.off('state', listener); }; },
  };
}
