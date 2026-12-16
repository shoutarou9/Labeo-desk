// Tauri sidecar: the Electron-free Node process. stdout is JSON lines only.
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AgentId } from '../core/types/primitives';
import { createClaudeCodeAdapter } from '../adapters/claude-code';
import { createCursorAdapter } from '../adapters/cursor-cli';
import { createFileLogger, type Logger } from '../infra/log/logger';
import { createKeyringEncryptor } from '../infra/secrets/keyring-encryptor';
import { relativeInside } from '../infra/fs/relative-inside';
import { allowPendingAuthModes } from '../main/build-channel';
import { composeHeadless } from '../main/headless';
import { buildHandlers } from '../main/ipc-handlers';
import { createIntegrations } from '../main/integrations';
import { labeoPaths } from '../main/paths';
import { ATTACH_EXTENSIONS } from '../shared/attachments';
import { ACTIVITY_CHANNEL, dispatch, EVENTS_CHANNEL, NOTIFICATIONS_CHANNEL, SIGN_IN_CHANNEL } from '../shared/ipc/contract';

const B64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** `attachments:stage` bytes arrive as base64. Anything else is left for dispatch to reject. */
export function stageRequest(channel: string, request: unknown): unknown {
  if (channel !== 'attachments:stage' || !request || typeof request !== 'object') return request;
  const bytes = (request as { bytes?: unknown }).bytes;
  if (typeof bytes !== 'string' || !B64.test(bytes)) return request;
  return { ...(request as Record<string, unknown>), bytes: new Uint8Array(Buffer.from(bytes, 'base64')) };
}

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');

function write(msg: unknown) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function explorer(target: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('explorer.exe', [target], { windowsHide: true, stdio: 'ignore' });
    child.once('error', () => resolve(false));
    child.once('spawn', () => resolve(true));
  });
}

/** One argv, no shell: explorer.exe splits a URL on ? and &. */
function openInBrowser(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, stdio: 'ignore' });
    child.once('error', () => resolve(false));
    child.once('spawn', () => resolve(true));
  });
}

async function main(): Promise<void> {
  let logger: Logger | undefined;
  const onFatal = (kind: string) => (e: unknown) => {
    try { logger?.log('error', 'sidecar', kind, { error: e }); } catch { /* logging must not throw here */ }
    if (!logger) console.error(kind, e instanceof Error ? e.message : String(e));
  };
  process.on('uncaughtException', onFatal('uncaught exception'));
  process.on('unhandledRejection', onFatal('unhandled rejection'));

  const local = process.env.LOCALAPPDATA;
  if (!process.env.LABEO_DATA_ROOT && !local) throw new Error('LOCALAPPDATA is not set');
  const paths = labeoPaths({
    ...process.env,
    ...(process.env.LABEO_DATA_ROOT ? {} : { LABEO_DATA_ROOT: path.join(local as string, 'Labeo-Tauri') }),
  });
  const encryptor = createKeyringEncryptor();
  const services = composeHeadless({
    dataRoot: paths.root,
    supervisorExe: path.join(repo, 'build', 'bin', 'labeo-supervisor.exe'),
    scriptRunner: { exe: process.execPath, args: [], env: {} },
    encryptor,
    adapters: [
      createClaudeCodeAdapter(),
      createCursorAdapter({ workerModule: path.join(repo, 'out', 'sidecar', 'cursor-worker.js') }),
    ],
    allowPendingAuthModes,
    autoSchedule: true,
    onSignInState: (agentId, state) => { write({ channel: SIGN_IN_CHANNEL, payload: { agentId, state } }); },
    onSignInWarning: (message, data) => { logger?.log('warn', 'sign-in', message, data); },
    notify: { onChange: (counts) => { write({ channel: NOTIFICATIONS_CHANNEL, payload: counts }); } },
  });
  logger = createFileLogger({ dir: paths.logs, redactor: services.redactor });
  const log = logger.child('sidecar');

  try {
    const rec = await services.recovery.recover();
    if (rec.interrupted.length > 0) log.info('recovered', { interrupted: rec.interrupted.length, orphans: rec.orphans.length });
  } catch (e) { log.error('recovery failed', { error: e }); }

  const integrations = createIntegrations({ dataRoot: paths.root, encryptor, log: (m, d) => log.warn(m, d) });
  let seq = 0;
  const waiters = new Map<number, (paths: readonly string[]) => void>();
  const ask = (dialog: string, extra: Record<string, unknown> = {}) => new Promise<readonly string[]>((resolve) => {
    const id = ++seq;
    waiters.set(id, resolve);
    write({ id, dialog, ...extra });
  });
  const handlers = buildHandlers(services, {
    version: process.env.LABEO_VERSION ?? '',
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    testAgents: false,
    pickFolder: async () => (await ask('pick-folder'))[0] ?? null,
    pickCreateParent: async () => (await ask('pick-create-parent'))[0] ?? null,
    pickFiles: () => ask('pick-files', { extensions: [...ATTACH_EXTENSIONS] }),
    pickProjectFiles: async (root) => {
      const rels: string[] = [];
      for (const folder of await ask('pick-project-files', { root })) {
        const rel = relativeInside(root, folder, 'directory');
        if (rel && !rels.includes(rel)) rels.push(rel);
      }
      return rels;
    },
    openPath: (p) => explorer(p),
    openExternal: (url) => /^https:\/\//i.test(url) ? openInBrowser(url) : Promise.resolve(false),
  }, integrations);

  services.outbox.subscribe('renderer', async (env) => { write({ channel: EVENTS_CHANNEL, payload: env }); });
  services.onActivity((e) => { write({ channel: ACTIVITY_CHANNEL, payload: e }); });

  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    let msg: unknown;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    const o = msg as Record<string, unknown>;
    if (typeof o.id === 'number' && typeof o.channel === 'string' && 'request' in o) {
      const id = o.id;
      void dispatch(handlers, o.channel, stageRequest(o.channel, o.request), (e) => log.error(`ipc ${o.channel} failed`, { error: e }))
        .then((reply) => write({ id, reply }));
      return;
    }
    if (typeof o.id === 'number' && Array.isArray(o.paths)) {
      const done = waiters.get(o.id);
      waiters.delete(o.id);
      done?.(o.paths.filter((p): p is string => typeof p === 'string'));
    }
  });
  rl.on('close', () => {
    for (const done of waiters.values()) done([]);
    waiters.clear();
    try { services.close(); } catch (e) { log.error('close failed', { error: e }); }
    process.exit(0);
  });

  void services.orchestrator.warmUp('claude-code' as AgentId).catch(() => {});
  void services.agentPanel.refresh();
  void services.agentPanel.refreshAccounts().catch(() => {});
  services.scheduler.kick();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // stdout carries protocol lines only; anything else goes to stderr.
  for (const k of ['log', 'info', 'warn', 'debug'] as const) console[k] = (...a: unknown[]) => { process.stderr.write(`${a.map(String).join(' ')}\n`); };
  main().catch((e: unknown) => { console.error('startup failed', e instanceof Error ? e.message : String(e)); });
}
