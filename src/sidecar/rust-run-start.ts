import type { RustRunStart } from '../app/orchestrator/run-orchestrator';

export function createRustRunStart(ask: (body: Record<string, unknown>) => Promise<boolean>): RustRunStart {
  return {
    saveWorkspace: (workspace) => ask({ run: 'save-workspace', workspace }),
    startBlocked: (taskId, failure) => ask({ run: 'start-blocked', taskId, failure }),
    begin: (record) => ask({ run: 'begin', record }),
    prepareFailed: (taskId, runId, failure) => ask({ run: 'prepare-failed', taskId, runId, failure }),
    spawned: (runId) => ask({ run: 'spawned', runId }),
    sessionRef: (runId, sessionRef) => ask({ run: 'session-ref', runId, sessionRef }),
    openDecision: (decision) => ask({ run: 'open-decision', decision }),
    sessionEnded: (runId) => ask({ run: 'session-ended', runId }),
    stopWaiting: (runId) => ask({ run: 'stop-waiting', runId }),
    setAgent: (runId, agentId, model, failedOverFrom) => ask({ run: 'set-agent', runId, agentId, model, ...(failedOverFrom ? { failedOverFrom } : {}) }),
    finished: (runId, report) => ask({ run: 'finished', runId, report }),
    runFailed: (taskId, runId, attempt, failure) => ask({ run: 'run-failed', taskId, runId, attempt, failure }),
    cancelTask: (taskId) => ask({ run: 'cancel-task', taskId }),
    collectFailed: (runId, taskId, runFailure, taskFailure) => ask({ run: 'collect-failed', runId, taskId, runFailure, taskFailure }),
    collected: (input) => ask({ run: 'collected', ...input }),
    answerLive: (decisionId, answer) => ask({ run: 'answer-live', decisionId, answer }),
    answerTurnEnded: (decisionId, answer) => ask({ run: 'answer-turn-ended', decisionId, answer }),
    answerRecovery: (decisionId, answer) => ask({ run: 'answer-recovery', decisionId, answer }),
    mcpPending: (decisionId, runId, taskId) => ask({ run: 'mcp-pending', decisionId, runId, taskId }),
  };
}
