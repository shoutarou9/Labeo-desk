import type { RustRunStart } from '../app/orchestrator/run-orchestrator';

export function createRustRunStart(ask: (body: Record<string, unknown>) => Promise<boolean>): RustRunStart {
  return {
    saveWorkspace: (workspace) => ask({ run: 'save-workspace', workspace }),
    startBlocked: (taskId, failure) => ask({ run: 'start-blocked', taskId, failure }),
    begin: (record) => ask({ run: 'begin', record }),
    prepareFailed: (taskId, runId, failure) => ask({ run: 'prepare-failed', taskId, runId, failure }),
  };
}
