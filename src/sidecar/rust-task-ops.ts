import type { RustSave } from '../app/orchestrator/run-orchestrator';
import type { RustTaskOps } from '../app/task-view/task-view-service';

export interface TaskReply { readonly ok: boolean; readonly failed: boolean; readonly value?: string; readonly error?: string }

export function createRustTaskOps(ask: (body: Record<string, unknown>) => Promise<TaskReply>): RustTaskOps {
  const bit = async (body: Record<string, unknown>) => (await ask(body)).ok;
  const save = async (body: Record<string, unknown>): Promise<RustSave> => {
    const r = await ask(body);
    return r.ok ? 'saved' : r.failed ? 'failed' : 'rejected';
  };
  return {
    transition: (taskId, event) => bit({ task: 'transition', taskId, event }),
    cancelIdle: (taskId) => bit({ task: 'cancel-idle', taskId }),
    remove: (taskId) => bit({ task: 'delete', taskId }),
    create: async (req) => {
      const r = await ask({
        task: 'create',
        request: {
          projectId: req.projectId, agentId: req.agentId, title: req.title, instruction: req.instruction,
          ruleSetIds: [...req.ruleSetIds], start: req.start,
          ...(req.model !== undefined ? { model: req.model } : {}),
          ...(req.effort !== undefined ? { effort: req.effort } : {}),
        },
      });
      if (r.ok && r.value) return { kind: 'saved', id: r.value };
      if (!r.failed && (r.error === 'project-not-found' || r.error === 'agent-not-found' || r.error === 'empty')) return { kind: 'rejected', error: r.error };
      return { kind: 'failed' };
    },
    setModel: (taskId, model) => save({ task: 'set-model', taskId, model }),
    setEffort: (taskId, effort) => save({ task: 'set-effort', taskId, effort }),
  };
}
