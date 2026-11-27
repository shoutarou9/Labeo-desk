// The Cursor model menu, from @cursor/sdk itself: `Cursor.models.list()` run in the worker with the run's own key.
// No agent is created and nothing is sent to a model. The key travels in the worker's environment only.
import os from 'node:os';
import type { AdapterHost, EffortOption, ModelListContext, ModelOption } from '../../core/types/adapter';
import type { AbsolutePath } from '../../core/types/primitives';
import { CURSOR_API_KEY } from './capabilities';
import { scrubWorkerLine, type CursorModelRow, type WorkerLine } from './protocol';

const TIMEOUT_MS = 30_000;
/** A model parameter that is a reasoning-effort / thinking setting (the SDK names them per model). */
const EFFORT_PARAM = /effort|reasoning|thinking/i;
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A model's effort levels as the SDK reports them: the reasoning/effort/thinking entry of `parameters`, else the same
 * parameter as it appears across the model's `variants` (one id with "Low" / "High" presets). Ids are
 * `<parameterId>=<value>`, sent back to the SDK as `model.params`. Empty: the model has no effort setting.
 */
export function cursorEfforts(m: CursorModelRow): EffortOption[] {
  const p = m.parameters?.find((x) => EFFORT_PARAM.test(x.id) && x.values.length > 0);
  if (p) return p.values.map((v) => ({ id: `${p.id}=${v.value}`, label: v.displayName || title(v.value) }));
  const out: EffortOption[] = [];
  for (const v of m.variants ?? []) {
    const e = v.params.find((x) => EFFORT_PARAM.test(x.id));
    if (!e) continue;
    const id = `${e.id}=${e.value}`;
    if (out.some((o) => o.id === id)) continue;
    // A variant that only sets effort carries the level's own name; otherwise fall back to the value.
    out.push({ id, label: v.params.length === 1 && v.displayName ? levelLabel(v.displayName, m.displayName, e.value) : title(e.value) });
  }
  // Two or more distinct levels make a choice; one alone is just the model.
  return out.length > 1 && new Set(out.map((o) => o.id.split('=')[0])).size === 1 ? out : [];
}

/** "GPT-9 High" for model "GPT-9" → "High"; a name that is not prefixed by the model's keeps the value. */
function levelLabel(variantName: string, modelName: string, value: string): string {
  const rest = modelName && variantName.startsWith(modelName) ? variantName.slice(modelName.length).trim() : '';
  return rest || title(value);
}

/** SDK rows → menu rows. "Default" first (Labeo's pick: Composer 2 → Composer 1 → Auto), then the SDK's list in order. */
export function cursorModelOptions(rows: readonly CursorModelRow[]): ModelOption[] {
  // Default resolves to a model only at run time, so it has no effort levels of its own.
  const out: ModelOption[] = [{ id: null, label: 'Default', effortUnsupported: true }];
  for (const m of rows) {
    if (out.some((o) => o.id === m.id)) continue;
    const efforts = cursorEfforts(m);
    out.push({
      id: m.id, label: m.displayName || m.id, description: m.description || undefined,
      ...(efforts.length > 0 ? { efforts } : { effortUnsupported: true }),
    });
  }
  return out;
}

export async function listCursorModels(host: AdapterHost, ctx: ModelListContext, workerModule: string, env: Record<string, string> = {}): Promise<readonly ModelOption[]> {
  const secretEnv = ctx.secretEnv.filter((s) => s.envVar === CURSOR_API_KEY);
  if (secretEnv.length === 0) throw new Error('no Cursor key');
  const proc = host.spawnNodeWorker({
    module: workerModule as AbsolutePath, args: ['--mode', 'models'], cwd: os.tmpdir() as AbsolutePath, env, secretEnv, scrubLine: scrubWorkerLine,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await proc.write(`${JSON.stringify({ t: 'models' })}\n`);
    const read = (async () => {
      for await (const raw of proc.stdoutLines) {
        let l: WorkerLine;
        try { l = JSON.parse(raw) as WorkerLine; } catch { continue; }
        if (l.t === 'models') return cursorModelOptions(l.models);
        if (l.t === 'fatal') throw new Error(`Cursor model list failed (${l.code ?? 'error'})`);
      }
      throw new Error('the Cursor worker ended without a model list');
    })();
    return await Promise.race([read, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('timed out listing Cursor models')), TIMEOUT_MS); })]);
  } finally {
    if (timer) clearTimeout(timer);
    void proc.kill('force').catch(() => { /* already gone */ });
  }
}
