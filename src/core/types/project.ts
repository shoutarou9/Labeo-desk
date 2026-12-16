import type {
  AbsolutePath,
  BranchName,
  IsoTimestamp,
  NonEmptyArray,
  ProjectId,
  RelativePath,
  RuleSetId,
} from './primitives';

/**
 * A local folder the user has registered with Labeo.
 * Agents edit files directly in this folder. Git is optional (`hasGit`); Labeo never auto-inits or commits.
 */
export interface Project {
  readonly id: ProjectId;
  readonly name: string;
  /** The project folder. Agents work here directly (no worktree). */
  readonly repoRoot: AbsolutePath;
  /**
   * Whether this folder is inside a git repository (detected on add / refresh). Informational only:
   * Labeo never initializes git itself.
   */
  readonly hasGit: boolean;
  /** Branch new tasks record as base when hasGit; otherwise a placeholder. */
  readonly defaultBaseBranch: BranchName;
  /** Rule sets applied to every task in this project (in addition to the user's global rule sets). */
  readonly ruleSetIds: readonly RuleSetId[];
  readonly workspaceSetup: WorkspaceSetup;
  readonly preview: PreviewConfig;
  readonly createdAt: IsoTimestamp;
  /** The data-folder `chats` project, used when no user folder is open. Absent on a normal project. */
  readonly loose?: true;
}

/** Why a folder could not be added as a project. */
export type AddProjectError =
  | { readonly kind: 'not-found' }
  | { readonly kind: 'already-added'; readonly projectId: ProjectId };

/** Why a new project folder could not be created. */
export type CreateProjectError =
  | { readonly kind: 'bad-name' }
  | { readonly kind: 'parent-missing' }
  | { readonly kind: 'exists' }
  | { readonly kind: 'mkdir-failed' }
  | AddProjectError;

/**
 * Optional setup when a task first touches the project folder (install deps, copy env files).
 */
export interface WorkspaceSetup {
  /** Ignored files the user explicitly allows to be copied at task start, e.g. ".env.local". Empty by default. */
  readonly copyIgnoredFiles: readonly RelativePath[];
  /** Command run once at the start of the first run, e.g. "pnpm install --frozen-lockfile". */
  readonly setupCommand: string | null;
}

/**
 * How to render a visual preview of the project. `none` is the default.
 * Being a union, a `web` preview cannot exist without a start command and at least one route.
 */
export type PreviewConfig =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'web-dev-server';
      /** Run inside the project folder, e.g. "pnpm dev --port {port}". `{port}` is replaced with a free port. */
      readonly startCommand: string;
      /** URL template, e.g. "http://localhost:{port}". Only loopback hosts are accepted. */
      readonly baseUrl: string;
      /** Output line that signals the server is ready. Without it Labeo polls the URL. */
      readonly readyPattern: string | null;
      readonly routes: NonEmptyArray<PreviewRoute>;
      readonly viewport: Viewport;
    }
  | {
      readonly kind: 'static-file';
      /** e.g. "dist/index.html" after an optional build command. */
      readonly buildCommand: string | null;
      readonly entryFile: RelativePath;
      readonly viewport: Viewport;
    };

export interface PreviewRoute {
  readonly path: string; // "/", "/settings"
  readonly label: string;
}

export interface Viewport {
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: number;
}
