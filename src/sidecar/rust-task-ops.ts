import type { RustTaskOps } from '../app/task-view/task-view-service';

export function createRustTaskOps(ask: (body: Record<string, unknown>) => Promise<boolean>): RustTaskOps {
  return {
    transition: (taskId, event) => ask({ task: 'transition', taskId, event }),
    cancelIdle: (taskId) => ask({ task: 'cancel-idle', taskId }),
    remove: (taskId) => ask({ task: 'delete', taskId }),
  };
}
