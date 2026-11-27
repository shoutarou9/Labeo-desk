// The fake agent as a real process (M2). Runs a scenario over its own stdio, speaking protocol.ts. Test and demo
// code only; it is never shipped. The pure scenarios come from scenarios.ts; the ones below need a real OS
// (writing files, starting grandchildren) and exist only here.
//   fake-agent --workdir <dir> --instruction "scenario:<name>[ marker=<m>]" [--shell on|off] ...
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { AdapterLine, AgentLine } from './protocol';
import { SCENARIOS, type ScenarioIo } from './scenarios';

const argv = process.argv.slice(2);
if (argv[0] === '--version') { process.stdout.write('1.0.0-fake\n'); process.exit(0); }
const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const workdir = arg('--workdir') ?? process.cwd();
const instruction = arg('--instruction') ?? '';
const scenario = /^scenario:([a-z0-9-]+)/.exec(instruction)?.[1] ?? 'simple';
const marker = /marker=([A-Za-z0-9-]+)/.exec(instruction)?.[1] ?? 'labeo-fake';

const stdin = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const queue: (AdapterLine | null)[] = [];
const waiters: ((l: AdapterLine | null) => void)[] = [];
stdin.on('line', (l) => { let v: AdapterLine | null = null; try { v = JSON.parse(l) as AdapterLine; } catch { return; } const w = waiters.shift(); if (w) w(v); else queue.push(v); });
stdin.on('close', () => { for (const w of waiters.splice(0)) w(null); queue.push(null); });

const io: ScenarioIo = {
  emit: (line: AgentLine | string) => { process.stdout.write((typeof line === 'string' ? line : JSON.stringify(line)) + '\n'); },
  next: () => (queue.length > 0 ? Promise.resolve(queue.shift() ?? null) : new Promise((r) => waiters.push(r))),
  exit: (code) => { process.stdout.write('', () => process.exit(code)); },
};

/** A long-lived process whose command line carries the marker, so tests can find it anywhere on the machine. */
const sleeper = (opts: { detached?: boolean } = {}) => {
  const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)', marker], { detached: opts.detached ?? false, stdio: 'ignore', windowsHide: true });
  c.unref();
  return c.pid;
};
const write = (rel: string, content: string) => { const f = path.join(workdir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
const waitInterrupt = async () => { for (;;) { const l = await io.next(); if (l === null || l.t === 'interrupt') return; } };

const REAL: Record<string, () => Promise<void>> = {
  /** Changes files in the worktree, then finishes. */
  async 'write-files'() {
    io.emit({ t: 'session', ref: 'fake-session-1' });
    write('src/feature.ts', 'export const feature = true;\n');
    fs.appendFileSync(path.join(workdir, 'README.md'), '\nEdited by the fake agent.\n');
    io.emit({ t: 'activity', label: 'Editing src/feature.ts', paths: ['src/feature.ts', 'README.md'] });
    io.emit({ t: 'result', outcome: 'completed', final: 'Added a feature flag.' });
    io.exit(0);
  },
  /** Leaves grandchildren running (one detached, one through `cmd /c start /b`) and exits: the job must kill them. */
  async 'background-grandchild'() {
    io.emit({ t: 'session', ref: 'fake-session-1' });
    sleeper();
    sleeper({ detached: true });
    spawn('cmd.exe', ['/d', '/c', 'start', '/b', process.execPath, '-e', 'setTimeout(() => {}, 600000)', marker], { stdio: 'ignore', windowsHide: true }).unref();
    await new Promise((r) => setTimeout(r, 500));
    io.emit({ t: 'result', outcome: 'completed', final: 'started background work' });
    io.exit(0);
  },
  /** Starts grandchildren, writes partial work, then runs until interrupted or killed. */
  async 'hang-with-tree'() {
    io.emit({ t: 'session', ref: 'fake-session-1' });
    write('src/partial.ts', 'export const partial = 1;\n');
    sleeper();
    sleeper({ detached: true });
    io.emit({ t: 'activity', label: 'Working', paths: ['src/partial.ts'] });
    io.emit({ t: 'text', text: 'ready' });
    await waitInterrupt();
    io.emit({ t: 'result', outcome: 'cancelled' });
    io.exit(0);
  },
  /** Writes partial work, then waits on a permission answer (run → awaiting-input). */
  async 'approval-with-work'() {
    io.emit({ t: 'session', ref: 'fake-session-1' });
    write('src/partial.ts', 'export const partial = 2;\n');
    sleeper();
    io.emit({ t: 'permission', id: 'p1', action: { type: 'run-command', command: 'pnpm install', cwd: '' as never } });
    for (;;) {
      const l = await io.next();
      if (l === null || l.t === 'interrupt') { io.emit({ t: 'result', outcome: 'cancelled' }); return io.exit(0); }
      if (l.t === 'answer' && l.id === 'p1') break;
    }
    io.emit({ t: 'result', outcome: 'completed', final: 'done after approval' });
    io.exit(0);
  },
  /** 120 short-lived processes through the job (containment and accounting). */
  async 'many-processes'() {
    io.emit({ t: 'session', ref: 'fake-session-1' });
    for (let i = 0; i < 120; i++) await new Promise((r) => spawn('cmd.exe', ['/d', '/c', 'exit', '0'], { stdio: 'ignore', windowsHide: true }).once('exit', r));
    io.emit({ t: 'result', outcome: 'completed', final: 'spawned 120' });
    io.exit(0);
  },
  /** Reports cleanly, then exits non-zero (the Cursor SDK worker does this on Windows): not a crash. */
  async 'exit-9-after-result'() {
    io.emit({ t: 'session', ref: 'fake-session-1' });
    io.emit({ t: 'result', outcome: 'completed', final: 'ok' });
    io.exit(9);
  },
  /** Names (never values) of environment variables present, for env checks. */
  async 'env-names'() {
    io.emit({ t: 'session', ref: 'fake-session-1' });
    io.emit({ t: 'text', text: JSON.stringify(Object.keys(process.env).sort()) });
    io.emit({ t: 'result', outcome: 'completed', final: 'env listed' });
    io.exit(0);
  },
};

const run = REAL[scenario] ?? (SCENARIOS as Record<string, (io: ScenarioIo) => Promise<void>>)[scenario] ?? SCENARIOS.simple;
void (REAL[scenario] ? (run as () => Promise<void>)() : (run as (io: ScenarioIo) => Promise<void>)(io));
