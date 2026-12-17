import type { EffortOption, ModelOption } from '../../core/types/adapter';

/** Shown when `model/list` cannot be read. First row is Codex's own default. */
export const CODEX_MODELS: readonly ModelOption[] = [{ id: null, label: 'Default' }];

const EFFORT_LABEL: Record<string, string> = {
  none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra',
};

export interface CodexModelRow {
  readonly id?: unknown;
  readonly model?: unknown;
  readonly displayName?: unknown;
  readonly description?: unknown;
  readonly hidden?: unknown;
  readonly isDefault?: unknown;
  readonly supportedReasoningEfforts?: unknown;
}

function effortsOf(raw: unknown): EffortOption[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: EffortOption[] = [];
  for (const e of raw) {
    const id = e && typeof e === 'object' && 'reasoningEffort' in e && typeof e.reasoningEffort === 'string' ? e.reasoningEffort : null;
    if (!id || out.some((x) => x.id === id)) continue;
    out.push({ id, label: EFFORT_LABEL[id] ?? id });
  }
  return out.length > 0 ? out : undefined;
}

/** `model/list` rows. Default stays first (`id: null`); hidden rows are left out. */
export function codexModelOptions(rows: readonly CodexModelRow[]): ModelOption[] {
  const def = rows.find((r) => r.isDefault === true && r.hidden !== true);
  const out: ModelOption[] = [{ id: null, label: 'Default', description: typeof def?.description === 'string' ? def.description : undefined, efforts: def ? effortsOf(def.supportedReasoningEfforts) : undefined }];
  for (const r of rows) {
    if (r.hidden === true) continue;
    const id = typeof r.id === 'string' && r.id ? r.id : typeof r.model === 'string' ? r.model : '';
    if (!id || out.some((o) => o.id === id)) continue;
    const label = typeof r.displayName === 'string' && r.displayName.trim() ? r.displayName.trim() : id;
    out.push({
      id, label,
      description: typeof r.description === 'string' && r.description ? r.description : undefined,
      efforts: effortsOf(r.supportedReasoningEfforts),
    });
  }
  return out;
}
