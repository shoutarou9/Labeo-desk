// Git sits in the rail foot as an icon to the right of Settings. Opening it shows the header (branch, a count, tools on hover),
// a branch popover above it, and Changes / Graph tabs.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { call } from '../../api';
import { t } from '../../../shared/copy/catalogue';
import type { GitChange, GitCommit, GitOpResult, GitOverview } from '../../../shared/git-overview';
import type { GitHubPullRequest } from '../../../shared/github';
import { themeIcons } from 'seti-file-icons';
import { Icon, LucideIcon } from '../../design-system/icons';

type RepoOverview = Extract<GitOverview, { kind: 'repo' }>;
type Op = 'refresh' | 'fetch' | 'pull' | 'push' | 'checkout' | 'create' | 'commit' | 'pr';
type Tab = 'changes' | 'graph';

const ROW = 24;
const COL = 14;
/** Lane colours, in order (blue, yellow, pink, green, purple, cyan, orange). */
export const LANE_COLORS = ['#5B9BF8', '#D9B86A', '#E07AAE', '#5FCB8A', '#9D8CF0', '#4FC3D6', '#E3925A'] as const;
const laneColor = (i: number) => LANE_COLORS[i % LANE_COLORS.length]!;

/** VS Code's Seti dark palette, a touch muted for the rail. */
const setiIcon = themeIcons({
  blue: '#5A97B4', grey: '#5E6A6E', 'grey-light': '#7C8B90', green: '#8CB35C', orange: '#D4834A', pink: '#D27391',
  purple: '#9F82BE', red: '#C25A5F', white: '#C6C9C8', yellow: '#C4BB5A', ignore: '#55646A',
});

export interface GraphRow {
  readonly commit: GitCommit;
  readonly column: number;
  /** Lanes entering this row from above (index = lane, value = the hash it waits for). */
  readonly lanes: readonly (string | null)[];
  /** Lanes leaving this row downwards. */
  readonly next: readonly (string | null)[];
  /** Whether a child above leads into this commit's lane. */
  readonly hasChild: boolean;
  /** Other lanes above that end in this commit (branches forked from it). */
  readonly converging: readonly number[];
  /** Lanes the second and later parents continue in. */
  readonly merges: readonly number[];
}

/** Newest-first (topo order) lane assignment from parent hashes. Lane indexes stay stable from row to row. */
export function buildGraph(commits: readonly GitCommit[]): GraphRow[] {
  let lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];
  for (const commit of commits) {
    let column = lanes.indexOf(commit.hash);
    const hasChild = column >= 0;
    if (!hasChild) {
      column = lanes.indexOf(null);
      if (column < 0) column = lanes.length;
    }
    const before = [...lanes];
    before[column] = commit.hash;
    const converging: number[] = [];
    before.forEach((h, i) => { if (h === commit.hash && i !== column) converging.push(i); });
    const next = [...before];
    for (const i of converging) next[i] = null;
    next[column] = commit.parents[0] ?? null;
    const merges: number[] = [];
    for (const parent of commit.parents.slice(1)) {
      let at = next.indexOf(parent);
      if (at < 0) {
        at = next.indexOf(null);
        if (at < 0) at = next.length;
        next[at] = parent;
      }
      merges.push(at);
    }
    while (next.length > 0 && next[next.length - 1] === null) next.pop();
    rows.push({ commit, column, lanes: before, next, hasChild, converging, merges });
    lanes = next;
  }
  return rows;
}

/** A smooth vertical S-curve between two points. */
const curve = (x1: number, y1: number, x2: number, y2: number) => {
  if (x1 === x2) return `M${x1} ${y1}L${x2} ${y2}`;
  const k = (y2 - y1) * 0.55;
  return `M${x1} ${y1}C${x1} ${y1 + k} ${x2} ${y2 - k} ${x2} ${y2}`;
};

function GraphCell({ row, width, head }: { row: GraphRow; width: number; head: boolean }) {
  const cx = (c: number) => c * COL + COL / 2;
  const mid = ROW / 2;
  const dot = cx(row.column);
  const paths: { d: string; lane: number }[] = [];
  row.lanes.forEach((h, i) => {
    if (h === null || i === row.column || row.converging.includes(i)) return;
    // A lane passing by: it keeps its index, so it is a straight line.
    paths.push({ d: `M${cx(i)} 0L${cx(i)} ${ROW}`, lane: i });
  });
  if (row.hasChild) paths.push({ d: `M${dot} 0L${dot} ${mid}`, lane: row.column });
  for (const i of row.converging) paths.push({ d: curve(cx(i), 0, dot, mid), lane: i });
  if (row.commit.parents.length > 0) paths.push({ d: `M${dot} ${mid}L${dot} ${ROW}`, lane: row.column });
  for (const m of row.merges) paths.push({ d: curve(dot, mid, cx(m), ROW), lane: m });
  const color = laneColor(row.column);
  return (
    <svg className="ai-git-graph" width={width} height={ROW} aria-hidden="true">
      {paths.map((p, i) => <path key={i} d={p.d} stroke={laneColor(p.lane)} className="ai-git-graph-line" />)}
      {head ? (
        <>
          <circle cx={dot} cy={mid} r={5.2} stroke={color} className="ai-git-graph-ring" />
          <circle cx={dot} cy={mid} r={2.3} fill={color} />
        </>
      ) : <circle cx={dot} cy={mid} r={3.6} fill={color} />}
    </svg>
  );
}

function splitPath(path: string): { name: string; dir: string } {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i >= 0 ? { name: path.slice(i + 1), dir: path.slice(0, i) } : { name: path, dir: '' };
}

const statusClass = (c: GitChange) => (c.status === '?' ? 'untracked' : c.status === '!' ? 'ignored' : c.status);

function ToolButton({ op, busy, icon, label, onClick, testId }: {
  op: Op; busy: Op | null; icon: 'cloudDownload' | 'arrowDownToLine' | 'arrowUpFromLine' | 'rotateCw'; label: string; onClick: () => void; testId: string;
}) {
  return (
    <button type="button" className="ai-git-tool" aria-label={label} title={label} disabled={busy !== null} aria-busy={busy === op || undefined} onClick={onClick} data-testid={testId}>
      <LucideIcon name={busy === op ? 'loader' : icon} size={12} strokeWidth={1.75} {...(busy === op ? { className: 'is-spin' } : {})} />
    </button>
  );
}

export function GitPanel({ projectId }: { projectId: string | null }) {
  const [open, setOpen] = useState(false);
  const [overview, setOverview] = useState<RepoOverview | null>(null);
  const [busy, setBusy] = useState<Op | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('graph');
  const [picker, setPicker] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newBranch, setNewBranch] = useState('');
  const [message, setMessage] = useState('');
  const [prOpen, setPrOpen] = useState(false);
  const [prBase, setPrBase] = useState('main');
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [prDraft, setPrDraft] = useState(false);
  const [createdPr, setCreatedPr] = useState<GitHubPullRequest | null>(null);
  const seq = useRef(0);
  const popRef = useRef<HTMLDivElement>(null);
  const branchRef = useRef<HTMLButtonElement>(null);
  const prBtnRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const closePicker = useCallback((refocus: boolean) => {
    setPicker(false);
    setCreating(false);
    setNewBranch('');
    if (refocus) branchRef.current?.focus();
  }, []);

  const closePr = useCallback((refocus: boolean) => {
    setPrOpen(false);
    if (refocus) prBtnRef.current?.focus();
  }, []);

  const load = useCallback(async (id: string | null) => {
    const n = ++seq.current;
    if (!id) { setOverview(null); return; }
    setBusy('refresh');
    try {
      const v = await call('git:overview', { projectId: id });
      if (n === seq.current) setOverview(v.kind === 'repo' ? v : null);
    } catch {
      if (n === seq.current) setOverview(null);
    } finally {
      if (n === seq.current) setBusy(null);
    }
  }, []);

  useEffect(() => {
    setOpen(false);
    closePicker(false);
    closePr(false);
    setCreatedPr(null);
    setError(null);
    void load(projectId);
  }, [projectId, load, closePicker, closePr]);

  useEffect(() => {
    if (open && projectId) void load(projectId);
  }, [open, projectId, load]);

  useEffect(() => {
    if (!picker && !prOpen) return undefined;
    const down = (e: MouseEvent) => {
      const el = e.target as Node;
      if (popRef.current?.contains(el) || branchRef.current?.contains(el) || prBtnRef.current?.contains(el)) return;
      closePicker(false);
      closePr(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (prOpen) closePr(true);
      else closePicker(true);
    };
    document.addEventListener('mousedown', down, true);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down, true); document.removeEventListener('keydown', key); };
  }, [picker, prOpen, closePicker, closePr]);

  /** Resolves true when the operation succeeded and is still the latest one. */
  const run = async (op: Op, send: (projectId: string) => Promise<GitOpResult>): Promise<boolean> => {
    if (!projectId || busy) return false;
    const n = ++seq.current;
    setBusy(op);
    setError(null);
    try {
      const r = await send(projectId);
      if (n !== seq.current) return false;
      if (r.ok) {
        setOverview(r.overview.kind === 'repo' ? r.overview : null);
        if (op === 'checkout' || op === 'create') closePicker(true);
        return true;
      }
      setError(r.error);
    } catch {
      if (n === seq.current) setError(t('common.error'));
    } finally {
      if (n === seq.current) setBusy(null);
    }
    return false;
  };

  if (!overview) return null;

  const graph = buildGraph(overview.commits);
  const graphW = Math.max(1, ...graph.map((r) => Math.max(r.lanes.length, r.next.length))) * COL;
  const local = new Set(overview.branches);
  const count = overview.changes.length;
  const create = (e: FormEvent) => {
    e.preventDefault();
    const name = newBranch.trim();
    if (name) void run('create', (id) => call('git:create-branch', { projectId: id, branch: name }));
  };
  const commit = async () => {
    const msg = message.trim();
    if (!msg) return;
    if (await run('commit', (id) => call('git:commit', { projectId: id, message: msg }))) {
      setMessage('');
      void load(projectId);
    }
  };
  const cancelCreate = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // Escape here only leaves the input; a second Escape closes the popover.
    e.preventDefault();
    e.nativeEvent.stopImmediatePropagation();
    setCreating(false);
    setNewBranch('');
  };
  const canPr = overview.githubRepo !== null && overview.branch !== overview.defaultBranch;
  const prWhy = !overview.githubRepo ? t('ws.gitPrNoGithub') : overview.branch === overview.defaultBranch ? t('ws.gitPrOnDefault') : t('ws.gitPr');
  const openPr = () => {
    if (!canPr) return;
    if (prOpen) { closePr(false); return; }
    closePicker(false);
    const base = overview.defaultBranch ?? 'main';
    setPrBase(base === overview.branch ? (overview.branches.find((b) => b !== overview.branch) ?? base) : base);
    setPrTitle(overview.commits[0]?.subject || overview.branch);
    setPrBody('');
    setPrDraft(false);
    setCreatedPr(null);
    setPrOpen(true);
  };
  const submitPr = async (e: FormEvent) => {
    e.preventDefault();
    const title = prTitle.trim();
    if (!projectId || busy || !overview.githubRepo || !title || prBase === overview.branch) return;
    const n = ++seq.current;
    setBusy('pr');
    setError(null);
    try {
      let current = overview;
      if (current.upstream === null || current.ahead > 0) {
        const pushed = await call('git:push', { projectId });
        if (n !== seq.current) return;
        if (!pushed.ok) { setError(pushed.error); return; }
        if (pushed.overview.kind === 'repo') { current = pushed.overview; setOverview(current); }
      }
      const gh = current.githubRepo ?? overview.githubRepo;
      if (!gh) { setError(t('ws.gitPrNoGithub')); return; }
      const pr = await call('github:create-pull-request', {
        owner: gh.owner, repo: gh.repo, title, head: current.branch, base: prBase,
        ...(prBody.trim() ? { body: prBody.trim() } : {}),
        ...(prDraft ? { draft: true } : {}),
      });
      if (n !== seq.current) return;
      setCreatedPr(pr);
    } catch {
      if (n === seq.current) setError(t('ws.gitPrFailed'));
    } finally {
      if (n === seq.current) setBusy(null);
    }
  };

  return (
    <div className="ai-git-host" data-testid="ai-git-panel">
      {open ? (
      <div className="ai-git is-open">
      {picker ? (
        <div ref={popRef} className="ai-git-pop" role="dialog" aria-label={t('ws.gitBranches')} data-testid="ai-git-picker">
          <ul className="ai-git-pop-list">
            {overview.branches.map((b) => (
              <li key={b}>
                <button
                  type="button"
                  className="ai-git-pop-item"
                  aria-current={b === overview.branch ? 'true' : undefined}
                  disabled={busy !== null || b === overview.branch}
                  onClick={() => void run('checkout', (id) => call('git:checkout', { projectId: id, branch: b }))}
                  title={b}
                  data-testid="ai-git-branch-item"
                >
                  <span className="ai-git-pop-mark" aria-hidden="true">{b === overview.branch ? <LucideIcon name="check" size={12} strokeWidth={2} /> : null}</span>
                  <span className="ai-git-pop-name">{b}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="ai-git-pop-foot">
            {creating ? (
              <form className="ai-git-pop-new" onSubmit={create}>
                <LucideIcon name="gitBranch" size={12} strokeWidth={1.75} className="ai-git-pop-new-icon" />
                <input
                  type="text"
                  className="ai-git-pop-input"
                  value={newBranch}
                  placeholder={t('ws.gitNewBranchPlaceholder')}
                  aria-label={t('ws.gitNewBranch')}
                  onChange={(e) => setNewBranch(e.target.value)}
                  onKeyDown={cancelCreate}
                  disabled={busy !== null}
                  autoFocus
                  spellCheck={false}
                  data-testid="ai-git-new-input"
                />
                {busy === 'create' ? <LucideIcon name="loader" size={12} className="is-spin" /> : null}
              </form>
            ) : (
              <button type="button" className="ai-git-pop-item is-new" onClick={() => setCreating(true)} disabled={busy !== null} data-testid="ai-git-new-branch">
                <span className="ai-git-pop-mark" aria-hidden="true"><Icon name="plus" size={12} /></span>
                <span className="ai-git-pop-name">{t('ws.gitNewBranch')}</span>
              </button>
            )}
          </div>
        </div>
      ) : prOpen ? (
        <div ref={popRef} className="ai-git-pop" role="dialog" aria-label={t('ws.gitPr')} data-testid="ai-git-pr-pop">
          {createdPr ? (
            <p className="ai-git-pr-done" data-testid="ai-git-pr-done">
              {/^https:\/\//i.test(createdPr.htmlUrl) ? (
                <a href={createdPr.htmlUrl} target="_blank" rel="noreferrer">{t('ws.gitPrCreated', { n: String(createdPr.number) })}</a>
              ) : t('ws.gitPrCreated', { n: String(createdPr.number) })}
            </p>
          ) : (
            <form className="ai-git-pr" onSubmit={(e) => void submitPr(e)}>
              <div className="ai-git-pr-dir">
                <span className="ai-git-pr-head" title={overview.branch}>{overview.branch}</span>
                <span aria-hidden="true">→</span>
                <select className="ai-git-pr-base" value={prBase} aria-label={t('ws.gitPrBase')} onChange={(e) => setPrBase(e.target.value)} disabled={busy !== null} data-testid="ai-git-pr-base">
                  {[...new Set([prBase, ...overview.branches])].filter((b) => b !== overview.branch).map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </div>
              <input
                type="text"
                className="ai-git-pr-input"
                value={prTitle}
                placeholder={t('ws.gitPrTitle')}
                aria-label={t('ws.gitPrTitle')}
                onChange={(e) => setPrTitle(e.target.value)}
                disabled={busy !== null}
                autoFocus
                spellCheck={false}
                data-testid="ai-git-pr-title"
              />
              <textarea
                className="ai-git-pr-body"
                value={prBody}
                placeholder={t('ws.gitPrBody')}
                aria-label={t('ws.gitPrBody')}
                rows={3}
                onChange={(e) => setPrBody(e.target.value)}
                disabled={busy !== null}
                data-testid="ai-git-pr-body"
              />
              <label className="ai-git-pr-draft">
                <input type="checkbox" checked={prDraft} onChange={(e) => setPrDraft(e.target.checked)} disabled={busy !== null} data-testid="ai-git-pr-draft" />
                {t('ws.gitPrDraft')}
              </label>
              <button type="submit" className="ai-git-pr-go" disabled={busy !== null || !prTitle.trim() || prBase === overview.branch} data-testid="ai-git-pr-create">
                {busy === 'pr' ? <LucideIcon name="loader" size={12} className="is-spin" /> : null}
                {t('ws.gitCreatePr')}
              </button>
            </form>
          )}
        </div>
      ) : null}
      <div className="ai-git-head">
        <button type="button" className="ai-git-toggle" aria-expanded={open} aria-controls={panelId} aria-label={t('ws.gitPanel')} title={t('ws.gitPanel')} onClick={() => { closePicker(false); closePr(false); setOpen(false); }}>
          <LucideIcon name="chevronRight" size={12} strokeWidth={1.75} className="ai-git-chevron" />
        </button>
        <button
          ref={branchRef}
          type="button"
          className="ai-git-branch-btn"
          aria-haspopup="dialog"
          aria-expanded={picker}
          title={t('ws.gitSwitchBranch', { branch: overview.branch })}
          onClick={() => { if (picker) closePicker(false); else { closePr(false); setPicker(true); } }}
          data-testid="ai-git-branch-btn"
        >
          <LucideIcon name="gitBranch" size={12} strokeWidth={1.75} className="ai-git-branch-icon" />
          <span className="ai-git-branch" data-testid="ai-git-branch">{overview.branch}</span>
        </button>
        {count > 0 ? <span className="ai-git-count" title={t('ws.gitChanges')}>{count}</span> : null}
        <span className="ai-git-summary">
          {overview.ahead > 0 ? <span className="ai-git-ab" title={t('ws.gitAhead', { n: String(overview.ahead) })} data-testid="ai-git-ahead">↑{overview.ahead}</span> : null}
          {overview.behind > 0 ? <span className="ai-git-ab" title={t('ws.gitBehind', { n: String(overview.behind) })} data-testid="ai-git-behind">↓{overview.behind}</span> : null}
        </span>
        <span className={`ai-git-tools${busy ? ' is-busy' : ''}`}>
          <ToolButton op="fetch" busy={busy} icon="cloudDownload" label={t('ws.gitFetch')} onClick={() => void run('fetch', (id) => call('git:fetch', { projectId: id }))} testId="ai-git-fetch" />
          <ToolButton op="pull" busy={busy} icon="arrowDownToLine" label={t('ws.gitPull')} onClick={() => void run('pull', (id) => call('git:pull', { projectId: id }))} testId="ai-git-pull" />
          <ToolButton op="push" busy={busy} icon="arrowUpFromLine" label={t('ws.gitPush')} onClick={() => void run('push', (id) => call('git:push', { projectId: id }))} testId="ai-git-push" />
          <ToolButton op="refresh" busy={busy} icon="rotateCw" label={t('ws.gitRefresh')} onClick={() => void load(projectId)} testId="ai-git-refresh" />
          <span title={prWhy}>
            <button
              ref={prBtnRef}
              type="button"
              className="ai-git-tool"
              aria-label={t('ws.gitPr')}
              aria-haspopup="dialog"
              aria-expanded={prOpen}
              title={prWhy}
              disabled={!canPr || busy !== null}
              onClick={openPr}
              data-testid="ai-git-pr"
            >
              <LucideIcon name={busy === 'pr' ? 'loader' : 'gitPullRequest'} size={12} strokeWidth={1.75} {...(busy === 'pr' ? { className: 'is-spin' } : {})} />
            </button>
          </span>
        </span>
        <span className="ai-git-views">
          {(['changes', 'graph'] as const).map((k) => {
            const label = k === 'changes' ? t('ws.gitChanges') : t('ws.gitGraph');
            return (
              <button key={k} type="button" className="ai-git-view" aria-pressed={tab === k} aria-label={label} title={label} onClick={() => { setTab(k); setOpen(true); }} data-testid={`ai-git-view-${k}`}>
                <LucideIcon name={k === 'changes' ? 'fileDiff' : 'gitGraph'} size={14} strokeWidth={1.75} />
              </button>
            );
          })}
        </span>
      </div>
      {error ? (
        <div className="ai-git-error" role="alert" data-testid="ai-git-error">
          <span className="ai-git-error-text" title={error}>{error}</span>
          <button type="button" className="ai-git-tool" aria-label={t('ws.gitDismissError')} title={t('ws.gitDismissError')} onClick={() => setError(null)} data-testid="ai-git-error-close">
            <LucideIcon name="x" size={12} strokeWidth={1.75} />
          </button>
        </div>
      ) : createdPr && !prOpen && /^https:\/\//i.test(createdPr.htmlUrl) ? (
        <div className="ai-git-notice" data-testid="ai-git-pr-notice">
          <a href={createdPr.htmlUrl} target="_blank" rel="noreferrer">{t('ws.gitPrCreated', { n: String(createdPr.number) })}</a>
        </div>
      ) : null}
      <div id={panelId} className="ai-git-body is-open" data-testid="ai-git-body">
        <div className="ai-git-inner">
          {tab === 'changes' && count > 0 ? (
            <form className="ai-git-msg" onSubmit={(e) => { e.preventDefault(); void commit(); }} data-testid="ai-git-commit-form">
              <input
                type="text"
                className="ai-git-msg-input"
                value={message}
                placeholder={t('ws.gitCommitPlaceholder')}
                aria-label={t('ws.gitCommitPlaceholder')}
                onChange={(e) => setMessage(e.target.value)}
                // Only Ctrl+Enter commits; a bare Enter must not commit by accident.
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (e.ctrlKey || e.metaKey) void commit(); } }}
                spellCheck={false}
                data-testid="ai-git-commit-input"
              />
              <button
                type="submit"
                className="ai-git-msg-btn"
                aria-label={t('ws.gitCommit')}
                title={t('ws.gitCommit')}
                disabled={busy !== null || !message.trim()}
                aria-busy={busy === 'commit' || undefined}
                data-testid="ai-git-commit-btn"
              >
                <LucideIcon name={busy === 'commit' ? 'loader' : 'cornerDownLeft'} size={13} strokeWidth={1.75} {...(busy === 'commit' ? { className: 'is-spin' } : {})} />
              </button>
            </form>
          ) : null}
          <div className="ai-git-pane" data-testid={`ai-git-pane-${tab}`}>
            {tab === 'changes' ? (
              count === 0 ? <p className="ai-git-empty">{t('ws.gitNoChanges')}</p> : (
                <ul className="ai-git-list">
                  {overview.changes.map((c) => {
                    const { name, dir } = splitPath(c.path);
                    const icon = setiIcon(name);
                    return (
                      <li key={c.path} className="ai-git-change" title={c.staged ? `${c.path} (${t('ws.gitStaged')})` : c.path} data-testid="ai-git-change">
                        {/* The SVG strings come from the bundled package, never from repo data. */}
                        <span className="ai-git-ftype" style={{ color: icon.color }} aria-hidden="true" data-testid="ai-git-ftype" dangerouslySetInnerHTML={{ __html: icon.svg }} />
                        <span className="ai-git-file">{name}</span>
                        {dir ? <span className="ai-git-dir">{dir}</span> : null}
                        <span className={`ai-git-status is-${statusClass(c)}`} data-staged={c.staged || undefined}>{c.status}</span>
                      </li>
                    );
                  })}
                </ul>
              )
            ) : graph.length === 0 ? <p className="ai-git-empty">{t('ws.gitNoCommits')}</p> : (
              <ul className="ai-git-list">
                {graph.map((row) => {
                  const head = row.commit.labels.includes('HEAD');
                  const branches = row.commit.labels.filter((l) => local.has(l));
                  const remotes = row.commit.labels.filter((l) => l !== 'HEAD' && !local.has(l) && l.includes('/'));
                  return (
                    <li key={row.commit.hash} className={`ai-git-commit${head ? ' is-head' : ''}`} data-testid="ai-git-commit">
                      <GraphCell row={row} width={graphW} head={head} />
                      <span className="ai-git-subject" title={`${row.commit.hash} ${row.commit.subject}`}>{row.commit.subject}</span>
                      {branches.map((b) => (
                        <span key={b} className={`ai-git-badge${b === overview.branch ? ' is-current' : ''}`} title={b} data-testid="ai-git-badge">{b}</span>
                      ))}
                      {remotes.length > 0 ? (
                        <span className="ai-git-remote" title={remotes.map((r) => t('ws.gitRemote', { ref: r })).join('\n')} aria-label={remotes.join(', ')} data-testid="ai-git-remote">
                          <LucideIcon name="cloud" size={11} strokeWidth={1.75} />
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
      ) : error ? (
        <div className="ai-git-error" role="alert" data-testid="ai-git-error">
          <span className="ai-git-error-text" title={error}>{error}</span>
          <button type="button" className="ai-git-tool" aria-label={t('ws.gitDismissError')} title={t('ws.gitDismissError')} onClick={() => setError(null)} data-testid="ai-git-error-close">
            <LucideIcon name="x" size={12} strokeWidth={1.75} />
          </button>
        </div>
      ) : createdPr && /^https:\/\//i.test(createdPr.htmlUrl) ? (
        <div className="ai-git-notice" data-testid="ai-git-pr-notice">
          <a href={createdPr.htmlUrl} target="_blank" rel="noreferrer">{t('ws.gitPrCreated', { n: String(createdPr.number) })}</a>
        </div>
      ) : null}
      <button
        type="button"
        className="ai-rail-item ai-git-icon"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={t('ws.gitPanel')}
        title={`${t('ws.gitPanel')} (${overview.branch})`}
        onClick={() => setOpen((o) => { if (o) { closePicker(false); closePr(false); } return !o; })}
        data-testid="ai-git-toggle"
      >
        <LucideIcon name="gitBranch" size={16} strokeWidth={1.75} />
        {count > 0 ? <span className="ai-git-count" title={t('ws.gitChanges')} data-testid="ai-git-count">{count}</span> : null}
      </button>
    </div>
  );
}
