// Usage log (the Overview page). Rows hold counts, ids and the chat title only — never a prompt,
// message, file content, credential or account detail. Stored in the app's database, in its data folder.
import { randomUUID } from 'node:crypto';
import type { ModelTokenUsage } from '../../core/types/adapter';
import type { UsageRecord, UsageRunInput } from '../../core/types/usage';

export type { UsageRunInput };
import { deltaOf } from '../../core/usage/usage-stats';
import type { Db } from './database';

export interface UsageStore {
  /** Writes the run's rows (one per model) and returns them. Nothing is written for a run with no usage at all. */
  recordRun(input: UsageRunInput): readonly UsageRecord[];
  list(): readonly UsageRecord[];
}

const MAX_TITLE = 200;

export function createUsageStore(db: Db, newId: () => string = randomUUID): UsageStore {
  const insert = db.prepare('INSERT INTO usage_log (id, run_id, at, agent_id, model, chat_id, session_ref, cumulative, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const previous = db.prepare('SELECT cumulative FROM usage_log WHERE agent_id = ? AND session_ref = ? AND model = ? AND cumulative IS NOT NULL ORDER BY at DESC, rowid DESC LIMIT 1');
  const all = db.prepare('SELECT doc FROM usage_log ORDER BY at');

  return {
    recordRun(input) {
      const u = input.usage;
      const readings: { reading: ModelTokenUsage; cumulative: boolean }[] = u.byModel && u.byModel.length > 0
        ? u.byModel.map((reading) => ({ reading, cumulative: u.byModelCumulative === true }))
        // An SDK without a per-model breakdown: its run totals under the chosen model (input here includes cache).
        : u.inputTokens !== null || u.outputTokens !== null
          ? [{ reading: { model: input.requestedModel ?? 'default', inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, cacheReadTokens: null, cacheWriteTokens: null, estCostUsd: u.costUsd }, cumulative: false }]
          : [];
      const rows: UsageRecord[] = [];
      const title = input.chatTitle.slice(0, MAX_TITLE);
      db.transaction(() => {
        readings.forEach(({ reading, cumulative }, i) => {
          let own = reading;
          if (cumulative && input.sessionRef) {
            const prev = previous.get(input.agentId, input.sessionRef, reading.model) as { cumulative: string } | undefined;
            own = deltaOf(reading, prev ? JSON.parse(prev.cumulative) as ModelTokenUsage : null);
          }
          const rec: UsageRecord = {
            id: newId(), runId: input.runId, at: input.at, agentId: input.agentId, model: reading.model,
            chatId: input.chatId, chatTitle: title,
            inputTokens: own.inputTokens, outputTokens: own.outputTokens, cacheReadTokens: own.cacheReadTokens, cacheWriteTokens: own.cacheWriteTokens,
            estCostUsd: own.estCostUsd,
            // Run-level values go on the run's first row only, so sums over models stay right.
            durationMs: i === 0 ? u.durationMs ?? null : null,
            linesAdded: i === 0 ? input.lines?.add ?? null : null,
            linesRemoved: i === 0 ? input.lines?.del ?? null : null,
            mode: input.mode ?? null,
            // Agent, model and duration are the row's own fields; tier/source/step/escalated/failover ride along.
            ...(input.routing ? { routing: { tier: input.routing.tier, source: input.routing.source, step: input.routing.step, escalated: input.routing.escalated, failover: input.routing.failover, ...(input.routing.classifierMs !== undefined ? { classifierMs: input.routing.classifierMs } : {}) } } : {}),
          };
          insert.run(rec.id, rec.runId, rec.at, rec.agentId, rec.model, rec.chatId, input.sessionRef, cumulative && input.sessionRef ? JSON.stringify(reading) : null, JSON.stringify(rec));
          rows.push(rec);
        });
      })();
      return rows;
    },
    list() {
      return all.all().map((r) => JSON.parse((r as { doc: string }).doc) as UsageRecord);
    },
  };
}
