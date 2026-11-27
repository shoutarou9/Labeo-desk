import type { Db } from './database';
import type { Repositories, Repository } from '../../core/types/ports';
import type { Result } from '../../core/types/primitives';
import type { Project } from '../../core/types/project';
import type { Task, Run, TerminalRunStatus } from '../../core/types/task';
import type { AnyDecisionRequest } from '../../core/types/decision';
import type { RunExplanation } from '../../core/types/explanation';

type Columns<T> = (entity: T) => Record<string, string>;

/**
 * Generic JSON-document repository. `put` is optimistic: `expectedRevision` null means "must not exist yet";
 * a number must match the stored revision. The stored revision then increments.
 */
class JsonRepository<Id extends string, T> implements Repository<Id, T> {
  constructor(
    protected readonly db: Db,
    protected readonly table: string,
    private readonly idOf: (e: T) => Id,
    private readonly columns: Columns<T> = () => ({}),
  ) {}

  get(id: Id): T | null {
    const row = this.db.prepare(`SELECT doc FROM ${this.table} WHERE id = ?`).get(id) as { doc: string } | undefined;
    return row ? (JSON.parse(row.doc) as T) : null;
  }

  revisionOf(id: Id): number | null {
    const row = this.db.prepare(`SELECT revision FROM ${this.table} WHERE id = ?`).get(id) as { revision: number } | undefined;
    return row?.revision ?? null;
  }

  put(entity: T, expectedRevision: number | null): Result<void, { readonly kind: 'stale' }> {
    const id = this.idOf(entity);
    const current = this.revisionOf(id);
    if (current !== expectedRevision) return { ok: false, error: { kind: 'stale' } };
    const cols = this.columns(entity);
    const names = Object.keys(cols);
    const doc = JSON.stringify(entity);
    if (current === null) {
      this.db.prepare(`INSERT INTO ${this.table} (id, revision, doc${names.map((n) => `, ${n}`).join('')}) VALUES (?, 1, ?${names.map(() => ', ?').join('')})`)
        .run(id, doc, ...names.map((n) => cols[n]));
    } else {
      this.db.prepare(`UPDATE ${this.table} SET revision = revision + 1, doc = ?${names.map((n) => `, ${n} = ?`).join('')} WHERE id = ? AND revision = ?`)
        .run(doc, ...names.map((n) => cols[n]), id, current);
    }
    return { ok: true, value: undefined };
  }

  remove(id: Id): void {
    this.db.prepare(`DELETE FROM ${this.table} WHERE id = ?`).run(id);
  }

  protected listWhere(where: string, ...params: unknown[]): T[] {
    return (this.db.prepare(`SELECT doc FROM ${this.table} ${where}`).all(...params) as { doc: string }[]).map((r) => JSON.parse(r.doc) as T);
  }
}

/** Case-insensitive key for a Windows repo root, so the same repository can't be added twice. */
export const repoRootKey = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

/** Older saves may omit `hasGit` (pre direct-edit model); treat missing as true when a defaultBaseBranch looks set. */
function normalizeProject(p: Project): Project {
  if (typeof (p as { hasGit?: unknown }).hasGit === 'boolean') return p;
  return { ...p, hasGit: true };
}

class ProjectRepository extends JsonRepository<Project['id'], Project> {
  constructor(db: Db) { super(db, 'projects', (p) => p.id, (p) => ({ repo_root_key: repoRootKey(p.repoRoot) })); }
  override get(id: Project['id']): Project | null {
    const p = super.get(id);
    return p ? normalizeProject(p) : null;
  }
  list(): readonly Project[] { return this.listWhere('ORDER BY json_extract(doc, \'$.createdAt\'), id').map(normalizeProject); }
  findByRepoRoot(root: string): Project | null {
    const p = this.listWhere('WHERE repo_root_key = ?', repoRootKey(root))[0] ?? null;
    return p ? normalizeProject(p) : null;
  }
}

const TERMINAL_TASK = ['done', 'cancelled'];
class TaskRepository extends JsonRepository<Task['id'], Task> {
  constructor(db: Db) { super(db, 'tasks', (t) => t.id, (t) => ({ project_id: t.projectId, status: t.state.status })); }
  listActive(): readonly Task[] { return this.listWhere(`WHERE status NOT IN (${TERMINAL_TASK.map(() => '?').join(',')})`, ...TERMINAL_TASK); }
  listByProject(id: Task['projectId']): readonly Task[] { return this.listWhere('WHERE project_id = ? ORDER BY json_extract(doc, \'$.createdAt\')', id); }
}

const TERMINAL_RUN: readonly TerminalRunStatus[] = ['succeeded', 'failed', 'cancelled', 'interrupted'];
class RunRepository extends JsonRepository<Run['id'], Run> {
  constructor(db: Db) { super(db, 'runs', (r) => r.id, (r) => ({ task_id: r.taskId, status: r.state.status })); }
  listNonTerminal(): readonly Run[] { return this.listWhere(`WHERE status NOT IN (${TERMINAL_RUN.map(() => '?').join(',')})`, ...TERMINAL_RUN); }
}

class DecisionRepository extends JsonRepository<AnyDecisionRequest['id'], AnyDecisionRequest> {
  constructor(db: Db) { super(db, 'decisions', (d) => d.id, (d) => ({ state: d.status.state })); }
  listOpen(): readonly AnyDecisionRequest[] { return this.listWhere('WHERE state = ?', 'open'); }
  listByTask(id: AnyDecisionRequest['taskId']): readonly AnyDecisionRequest[] { return this.listWhere("WHERE json_extract(doc, '$.taskId') = ?", id); }
}

class ExplanationRepository extends JsonRepository<RunExplanation['runId'], RunExplanation> {
  constructor(db: Db) { super(db, 'explanations', (e) => e.runId, (e) => ({ task_id: e.taskId })); }
  listByTask(id: RunExplanation['taskId']): readonly RunExplanation[] { return this.listWhere('WHERE task_id = ?', id); }
}

export type SqliteRepositories = Repositories & { readonly projects: ProjectRepository };

export function createRepositories(db: Db): SqliteRepositories {
  return {
    projects: new ProjectRepository(db),
    tasks: new TaskRepository(db),
    runs: new RunRepository(db),
    workspaces: new JsonRepository(db, 'workspaces', (w) => w.id),
    changeSets: new JsonRepository(db, 'change_sets', (c) => c.id),
    decisions: new DecisionRepository(db),
    ruleSets: new JsonRepository(db, 'rule_sets', (r) => r.id),
    explanations: new ExplanationRepository(db),
  };
}
