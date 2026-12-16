import type { Clock, IdFactory, RepoInspector, UnitOfWork, Repositories } from '../../core/types/ports';
import type { AbsolutePath, BranchName, ProjectId, Result } from '../../core/types/primitives';
import type { AddProjectError, Project } from '../../core/types/project';
export type { AddProjectError };
import type { DomainEvent } from '../../core/types/events';


type ProjectsTx = Repositories & { appendEvent(e: DomainEvent): void };
type Uow = { transaction<T>(fn: (tx: ProjectsTx) => T): T } & UnitOfWork;

const sameRoot = (a: string, b: string) => a.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() === b.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

/** Reads the file system for project folders (infra/fs). */
export interface FolderPort {
  /** The real path of an existing folder, or null (missing, not a folder, unreadable). */
  resolveDir(path: string): string | null;
}

/** Use cases for registering folders with Labeo. Never initializes git. */
export class ProjectService {
  constructor(private readonly deps: {
    readonly uow: Uow; readonly repos: RepoInspector; readonly clock: Clock; readonly ids: IdFactory;
    readonly folders: FolderPort;
  }) {}

  list(): readonly Project[] {
    return this.deps.uow.transaction((tx) => tx.projects.list());
  }

  async add(path: string, loose = false): Promise<Result<Project, AddProjectError>> {
    const folder = this.deps.folders.resolveDir(path);
    if (!folder) return { ok: false, error: { kind: 'not-found' } };

    const git = await this.deps.repos.inspect(folder);
    const hasGit = git.kind === 'repo';
    const headBranch = hasGit ? (git.headBranch ?? ('main' as BranchName)) : ('main' as BranchName);
    const projectRoot = folder as AbsolutePath;

    return this.deps.uow.transaction((tx) => {
      const existing = tx.projects.list().find((p) => sameRoot(p.repoRoot, projectRoot));
      if (existing) {
        if (loose && existing.loose !== true) tx.projects.put({ ...existing, loose: true }, tx.projects.revisionOf(existing.id));
        return { ok: false, error: { kind: 'already-added', projectId: existing.id } };
      }
      const project: Project = {
        id: this.deps.ids.next<ProjectId>(),
        name: baseName(projectRoot),
        repoRoot: projectRoot,
        hasGit,
        defaultBaseBranch: headBranch,
        ruleSetIds: [],
        workspaceSetup: { copyIgnoredFiles: [], setupCommand: null },
        preview: { kind: 'none' },
        createdAt: this.deps.clock.now(),
        ...(loose ? { loose: true as const } : {}),
      };
      const put = tx.projects.put(project, null);
      if (!put.ok) return { ok: false, error: { kind: 'already-added', projectId: project.id } };
      tx.appendEvent({ type: 'project.added', projectId: project.id });
      return { ok: true, value: project };
    });
  }
}
