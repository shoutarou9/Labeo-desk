import type { Clock, IdFactory, RepoInspector, UnitOfWork, Repositories } from '../../core/types/ports';
import type { AbsolutePath, BranchName, ProjectId, Result } from '../../core/types/primitives';
import type { AddProjectError, CreateProjectError, Project } from '../../core/types/project';
export type { AddProjectError, CreateProjectError };
import type { DomainEvent } from '../../core/types/events';
import { validateProjectName } from './validate-name';


type ProjectsTx = Repositories & { appendEvent(e: DomainEvent): void };
type Uow = { transaction<T>(fn: (tx: ProjectsTx) => T): T } & UnitOfWork;

const sameRoot = (a: string, b: string) => a.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() === b.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p;

/** Reads the file system for project folders (infra/fs). */
export interface FolderPort {
  /** The real path of an existing folder, or null (missing, not a folder, unreadable). */
  resolveDir(path: string): string | null;
}

export interface CreateFolderPort {
  /** Creates parent/name as an empty folder. Never overwrites. Never runs git init. */
  createEmpty(parent: string, name: string): { ok: true; path: string } | { ok: false; error: 'exists' | 'mkdir-failed' };
}

/** Use cases for registering folders with Labeo. Never initializes git. */
export class ProjectService {
  constructor(private readonly deps: {
    readonly uow: Uow; readonly repos: RepoInspector; readonly clock: Clock; readonly ids: IdFactory;
    readonly folders: FolderPort;
    readonly createFolder?: CreateFolderPort;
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

  /**
   * Creates `<parent>/<name>` as an empty folder, then registers it. No git init.
   * Refuses existing folders.
   */
  async create(parentPath: string, name: string): Promise<Result<Project, CreateProjectError>> {
    const port = this.deps.createFolder;
    if (!port) return { ok: false, error: { kind: 'mkdir-failed' } };
    const checked = validateProjectName(name);
    if (!checked.ok) return { ok: false, error: { kind: 'bad-name' } };
    const parent = this.deps.folders.resolveDir(parentPath);
    if (!parent) return { ok: false, error: { kind: 'parent-missing' } };
    const made = port.createEmpty(parent, checked.name);
    if (!made.ok) return { ok: false, error: { kind: made.error } };
    return this.add(made.path);
  }
}
