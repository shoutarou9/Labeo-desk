// Test harness for the Claude Code adapter: the shared recording RunHost, plus optional recording of the CLI's wire
// traffic as a replay fixture. Test code only.
import fs from 'node:fs';
import path from 'node:path';
import type { SpawnSpec, SupervisedProcess } from '../../core/types/adapter';
import type { AbsolutePath } from '../../core/types/primitives';
import { RecordingRunHost } from '../../infra/process/recording-host.test-util';
import { ROOT } from '../../infra/process/test-host.test-util';
import { scrubClaudeLine } from './scrub';

export const REPLAY_CLI = path.join(ROOT, 'src', 'adapters', 'claude-code', 'replay-cli.fixture.ts');
export const FIXTURES = path.join(ROOT, 'src', 'adapters', 'claude-code', 'fixtures');

export interface ClaudeHostOptions {
  readonly secrets?: Record<string, string>;
  /** Path of the `claude` the host resolves (default: PATH lookup, i.e. the user's installed CLI). */
  readonly claude?: string;
  /** Record the CLI's stdin/stdout lines (JSON lines `{ "dir": "in" | "out", "line": … }`) to this file. */
  readonly recordTo?: string;
  readonly runId?: string;
  /** Extra values the redactor must hide (e.g. the Labeo MCP token). */
  readonly redact?: readonly string[];
}

export class ClaudeTestHost extends RecordingRunHost {
  constructor(private readonly o: ClaudeHostOptions = {}) {
    super({
      ...(o.secrets ? { secrets: o.secrets } : {}), ...(o.runId ? { runId: o.runId } : {}), ...(o.redact ? { redact: o.redact } : {}),
      ...(o.claude ? { knownExecutables: { claude: o.claude } } : {}),
    });
  }

  override spawnNodeWorker(): SupervisedProcess { throw new Error('the Claude adapter does not use workers'); }

  override spawn(spec: SpawnSpec): SupervisedProcess {
    const p = super.spawn(spec);
    if (!this.o.recordTo) return p;
    const file = this.o.recordTo;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Recorded lines go through the adapter's scrubber, like transcript lines: no account details in a fixture.
    const rec = (dir: 'in' | 'out', line: string) => { const kept = line.trim() ? scrubClaudeLine(line) : null; if (kept) fs.appendFileSync(file, JSON.stringify({ dir, line: kept }) + '\n'); };
    return {
      ...p,
      stdoutLines: (async function* () { for await (const l of p.stdoutLines) { rec('out', l); yield l; } })(),
      write: async (data) => { for (const l of data.split('\n')) rec('in', l); await p.write(data); },
    };
  }
}

export const asPath = (p: string) => p as AbsolutePath;
