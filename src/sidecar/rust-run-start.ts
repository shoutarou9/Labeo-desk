import type { RustRunStart, RustSave } from '../app/orchestrator/run-orchestrator';

export function createRustRunStart(ask: (body: Record<string, unknown>) => Promise<RustSave>): RustRunStart {
  const bit = async (body: Record<string, unknown>) => (await ask(body)) === 'saved';
  return {
    saveWorkspace: (workspace) => bit({ run: 'save-workspace', workspace }),
    startBlocked: (taskId, failure) => bit({ run: 'start-blocked', taskId, failure }),
    begin: (record) => bit({ run: 'begin', record }),
    prepareFailed: (taskId, runId, failure) => bit({ run: 'prepare-failed', taskId, runId, failure }),
    spawned: (runId) => bit({ run: 'spawned', runId }),
    sessionRef: (runId, sessionRef) => bit({ run: 'session-ref', runId, sessionRef }),
    openDecision: (decision) => bit({ run: 'open-decision', decision }),
    sessionEnded: (runId) => bit({ run: 'session-ended', runId }),
    stopWaiting: (runId) => ask({ run: 'stop-waiting', runId }),
    setAgent: (runId, agentId, model, failedOverFrom) => bit({ run: 'set-agent', runId, agentId, model, ...(failedOverFrom ? { failedOverFrom } : {}) }),
    finished: (runId, report) => ask({ run: 'finished', runId, report }),
    runFailed: (taskId, runId, attempt, failure) => ask({ run: 'run-failed', taskId, runId, attempt, failure }),
    cancelTask: (taskId) => ask({ run: 'cancel-task', taskId }),
    collectFailed: (runId, taskId, runFailure, taskFailure) => ask({ run: 'collect-failed', runId, taskId, runFailure, taskFailure }),
    collected: (input) => ask({ run: 'collected', ...input }),
    answerLive: (decisionId, answer) => ask({ run: 'answer-live', decisionId, answer }),
    answerTurnEnded: (decisionId, answer) => ask({ run: 'answer-turn-ended', decisionId, answer }),
    answerRecovery: (decisionId, answer) => ask({ run: 'answer-recovery', decisionId, answer }),
    mcpPending: (decisionId, runId, taskId) => bit({ run: 'mcp-pending', decisionId, runId, taskId }),
    chatUpdated: (chatId) => ask({ run: 'chat-updated', chatId }),
    releaseWorkspace: (workspaceId) => ask({ run: 'release-workspace', workspaceId }),
  };
}
