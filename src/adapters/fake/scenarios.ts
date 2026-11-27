import type { AdapterLine, AgentLine } from './protocol';

/** What a scenario can do: write a line, wait for the next stdin line (null = stdin closed), exit. */
export interface ScenarioIo {
  emit(line: AgentLine | string): void;
  next(): Promise<AdapterLine | null>;
  exit(code: number): void;
}

/** Instruction text that selects a scenario, e.g. "scenario:approval". Anything else runs `simple`. */
export const scenarioOf = (instruction: string): ScenarioName => {
  const m = /^scenario:([a-z0-9-]+)/.exec(instruction);
  return m && m[1] && m[1] in SCENARIOS ? (m[1] as ScenarioName) : 'simple';
};

const INTERRUPTED = Symbol('interrupted');
async function waitFor(io: ScenarioIo, id: string): Promise<Extract<AdapterLine, { t: 'answer' }> | typeof INTERRUPTED> {
  for (;;) {
    const l = await io.next();
    if (l === null || l.t === 'interrupt') return INTERRUPTED;
    if (l.t === 'answer' && l.id === id) return l;
  }
}
const cancelled = (io: ScenarioIo) => { io.emit({ t: 'result', outcome: 'cancelled' }); io.exit(0); };
const start = (io: ScenarioIo) => io.emit({ t: 'session', ref: 'fake-session-1' });

export const SCENARIOS = {
  async simple(io: ScenarioIo) {
    start(io);
    io.emit({ t: 'text', text: 'Working on it.' });
    io.emit({ t: 'activity', label: 'Editing src/app.ts', paths: ['src/app.ts'] });
    io.emit({ t: 'usage', input: 120, output: 40 });
    io.emit({ t: 'result', outcome: 'completed', final: 'Done.' });
    io.exit(0);
  },
  async approval(io: ScenarioIo) {
    start(io);
    io.emit({ t: 'permission', id: 'p1', action: { type: 'run-command', command: 'pnpm install', cwd: '' as never } });
    const a = await waitFor(io, 'p1');
    if (a === INTERRUPTED) return cancelled(io);
    io.emit({ t: 'text', text: a.allow ? 'ran pnpm install' : 'pnpm install was denied' });
    io.emit({ t: 'result', outcome: 'completed', final: a.allow ? 'allowed' : 'denied' });
    io.exit(0);
  },
  /** Two identical requests: with a session-scoped allow the agent does not ask again (contract test 10). */
  async 'approval-twice'(io: ScenarioIo) {
    start(io);
    io.emit({ t: 'permission', id: 'p1', action: { type: 'run-command', command: 'pnpm install', cwd: '' as never } });
    const a = await waitFor(io, 'p1');
    if (a === INTERRUPTED) return cancelled(io);
    if (!(a.allow && a.remember !== 'once')) {
      io.emit({ t: 'permission', id: 'p2', action: { type: 'run-command', command: 'pnpm install', cwd: '' as never } });
      const b = await waitFor(io, 'p2');
      if (b === INTERRUPTED) return cancelled(io);
    }
    io.emit({ t: 'result', outcome: 'completed', final: 'ok' });
    io.exit(0);
  },
  async question(io: ScenarioIo) {
    start(io);
    io.emit({ t: 'question', id: 'q1', text: 'Which greeting?', options: ['hi', 'hello'] });
    const a = await waitFor(io, 'q1');
    if (a === INTERRUPTED) return cancelled(io);
    io.emit({ t: 'result', outcome: 'completed', final: `chose ${a.choice ?? '?'}` });
    io.exit(0);
  },
  async 'labeo-tool'(io: ScenarioIo) {
    start(io);
    io.emit({ t: 'permission', id: 'm1', labeoTool: 'labeo_report_progress', action: { type: 'mcp-tool', server: 'labeo', tool: 'labeo_report_progress' } });
    const a = await waitFor(io, 'm1');
    if (a === INTERRUPTED) return cancelled(io);
    io.emit({ t: 'result', outcome: 'completed', final: a.allow ? 'progress reported' : 'blocked' });
    io.exit(0);
  },
  async 'unknown-lines'(io: ScenarioIo) {
    start(io);
    io.emit('this is not json');
    io.emit('{"t":"from-the-future","x":1}');
    io.emit({ t: 'result', outcome: 'completed', final: 'ok' });
    io.exit(0);
  },
  async crash(io: ScenarioIo) {
    start(io);
    io.emit({ t: 'text', text: 'about to crash' });
    io.exit(3);
  },
  async 'after-finished'(io: ScenarioIo) {
    start(io);
    io.emit({ t: 'result', outcome: 'completed', final: 'first' });
    io.emit({ t: 'text', text: 'a second turn the user never asked for' });
    io.emit({ t: 'result', outcome: 'completed', final: 'second' });
    io.exit(0);
  },
  /** Waits until interrupted, then reports cancelled. */
  async hang(io: ScenarioIo) {
    start(io);
    for (;;) { const l = await io.next(); if (l === null || l.t === 'interrupt') return cancelled(io); }
  },
  /** Ignores the interrupt: only the forced kill ends it (contract test 3, grace period). */
  async 'hang-ignore-interrupt'(io: ScenarioIo) {
    start(io);
    for (;;) { const l = await io.next(); if (l === null) return; }
  },
} as const satisfies Record<string, (io: ScenarioIo) => Promise<void>>;

export type ScenarioName = keyof typeof SCENARIOS;
