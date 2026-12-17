import type { ModelOption } from '../../core/types/adapter';

/** Sent when the chat leaves the model on the agent's default. */
export const GROK_DEFAULT_MODEL = 'grok-code-fast-1';

/** Chat model menu. First row is the default (`id: null`). Ids are passed through as `RunSpec.model`. */
export const GROK_MODELS: readonly ModelOption[] = [
  { id: null, label: 'Default', description: GROK_DEFAULT_MODEL },
  { id: 'grok-code-fast-1', label: 'grok-code-fast-1' },
  { id: 'grok-4', label: 'grok-4' },
  { id: 'grok-4-fast', label: 'grok-4-fast' },
];

export function grokModelId(model: string | null | undefined): string {
  const id = model?.trim();
  return id ? id : GROK_DEFAULT_MODEL;
}
