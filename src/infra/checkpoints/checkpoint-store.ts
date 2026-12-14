/**
 * Per-task, per-turn file checkpoints: originals saved before an agent's first write in a turn.
 * Stored under Labeo's app data (not in the project). Replaces git worktree snapshots as the safety net.
 *
 * In a git project each turn also takes a git snapshot of the working tree under a hidden ref
 * (`refs/labeo/checkpoints/<taskId>/<turnId>`): a temporary index, `write-tree` and `commit-tree`, so nothing is added
 * to the user's branch, index or HEAD. When a turn ends, files that changed without a write hook (Cursor's own
 * filesystem, shell commands) get their original from that snapshot, so they can still be reviewed and undone.
 */
import { removeInside } from '../fs/remove-inside';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { FileChange, LineStats } from '../../core/types/changeset';
import type { CheckpointFileEntry, CheckpointFileKind, CheckpointStore, TurnCheckpoint } from '../../core/types/checkpoint';
import type { AbsolutePath, IsoTimestamp, RelativePath, RunId, TaskId } from '../../core/types/primitives';

export const MAX_CHECKPOINT_BYTES = 5 * 1024 * 1024;
export const KEEP_TURNS = 20;
export const KEEP_DAYS = 7;

/** Directory / file name segments that are never checkpointed. */
const IGNORE_SEGMENTS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', '.next', 'coverage', '.turbo', '.cache',
]);

export type { CheckpointFileEntry, CheckpointFileKind, CheckpointStore, TurnCheckpoint } from '../../core/types/checkpoint';

interface Manifest {
  readonly taskId: string;
  readonly turnId: string;
  readonly runId: string | null;
  readonly createdAt: string;
  readonly files: Array<{
    path: string;
    kind: CheckpointFileKind;
    reason?: string;
    from?: string;
    to?: string;
    /** Relative path under the turn dir for the saved original (or absent when did-not-exist / not-checkpointed). */
    blob?: string | null;
    /** True when the file did not exist before the write. */
    didNotExist?: boolean;
  }>;
}

const okRel = (p: string): string | null => {
  const n = p.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!n || n.startsWith('/') || /^[a-z]:/i.test(n) || n.split('/').some((s) => s === '..' || s === '')) return null;
  return n;
};

const ignored = (rel: string): boolean => rel.split('/').some((s) => IGNORE_SEGMENTS.has(s));

/** Hidden ref for a turn's git snapshot. Never a branch or tag: `git log`, `git push` and the branch list skip it. */
export const snapshotRef = (taskId: string, turnId: string) => `refs/labeo/checkpoints/${taskId}/${turnId}`;

interface Snapshot { readonly root: string; readonly commit: string; readonly prefix: string }

function git(root: string, args: readonly string[], env: Record<string, string> = {}): Buffer {
  return execFileSync('git', ['-C', root, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env }, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
}

/**
 * Snapshot of the working tree (tracked and untracked files, minus .gitignore'd ones) as a commit under a hidden ref.
 * Uses its own temporary index, so the user's index, HEAD and branches are untouched. Null outside git or on error.
 */
function takeSnapshot(root: string, indexFile: string, ref: string): Snapshot | null {
  try {
    const prefix = git(root, ['rev-parse', '--show-prefix']).toString().trim();
    const env = { GIT_INDEX_FILE: indexFile };
    try { git(root, ['read-tree', 'HEAD'], env); } catch { /* no commits yet: start empty */ }
    git(root, ['add', '-A', '--', '.'], env);
    const tree = git(root, ['write-tree'], env).toString().trim();
    const who = { GIT_AUTHOR_NAME: 'Labeo', GIT_AUTHOR_EMAIL: 'checkpoint@labeo.invalid', GIT_COMMITTER_NAME: 'Labeo', GIT_COMMITTER_EMAIL: 'checkpoint@labeo.invalid' };
    const commit = git(root, ['commit-tree', tree, '-m', 'Labeo checkpoint'], { ...env, ...who }).toString().trim();
    git(root, ['update-ref', ref, commit]);
    return { root, commit, prefix };
  } catch {
    return null;
  } finally {
    try { fs.rmSync(indexFile, { force: true }); } catch { /* */ }
  }
}

/** A file's content in the snapshot, as it was on disk (`--filters` applies eol / smudge). Null when absent. */
function snapshotFile(s: Snapshot, rel: string): Buffer | null {
  try { return git(s.root, ['cat-file', '--filters', `${s.commit}:${s.prefix}${rel}`]); } catch { return null; }
}

function dropSnapshotRef(s: Snapshot, ref: string): void {
  try { git(s.root, ['update-ref', '-d', ref]); } catch { /* already gone */ }
}

export function createCheckpointStore(opts: { readonly root: string; readonly now?: () => IsoTimestamp }): CheckpointStore {
  const now = opts.now ?? (() => new Date().toISOString() as IsoTimestamp);
  const taskDir = (taskId: string) => path.join(opts.root, taskId);
  const turnDir = (taskId: string, turnId: string) => path.join(taskDir(taskId), turnId);
  const manifestPath = (taskId: string, turnId: string) => path.join(turnDir(taskId, turnId), 'manifest.json');

  const readManifest = (taskId: string, turnId: string): Manifest | null => {
    try { return JSON.parse(fs.readFileSync(manifestPath(taskId, turnId), 'utf8')) as Manifest; }
    catch { return null; }
  };
  const writeManifest = (m: Manifest) => {
    const dir = turnDir(m.taskId, m.turnId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(manifestPath(m.taskId, m.turnId), JSON.stringify(m, null, 0));
  };
  const toTurn = (m: Manifest): TurnCheckpoint => ({
    taskId: m.taskId as TaskId,
    turnId: m.turnId,
    runId: m.runId as RunId | null,
    createdAt: m.createdAt as IsoTimestamp,
    files: m.files.map((f) => ({
      path: f.path as RelativePath,
      kind: f.kind,
      ...(f.reason ? { reason: f.reason } : {}),
      ...(f.from ? { from: f.from as RelativePath } : {}),
      ...(f.to ? { to: f.to as RelativePath } : {}),
    })),
  });

  const ensureTurn = (taskId: TaskId, turnId: string, runId: RunId | null = null): Manifest => {
    const existing = readManifest(taskId, turnId);
    if (existing) return existing;
    const m: Manifest = { taskId, turnId, runId, createdAt: now(), files: [] };
    writeManifest(m);
    return m;
  };

  const saveOriginal = async (taskId: string, turnId: string, projectRoot: string, rel: string): Promise<{
    kind: CheckpointFileKind; blob: string | null; didNotExist: boolean; reason?: string;
  }> => {
    if (ignored(rel)) return { kind: 'not-checkpointed', blob: null, didNotExist: false, reason: 'ignored path' };
    const abs = path.join(projectRoot, ...rel.split('/'));
    let st: fs.Stats | null = null;
    try { st = await fsp.stat(abs); } catch { /* missing */ }
    if (!st) return { kind: 'created', blob: null, didNotExist: true };
    if (!st.isFile()) return { kind: 'not-checkpointed', blob: null, didNotExist: false, reason: 'not a file' };
    if (st.size > MAX_CHECKPOINT_BYTES) return { kind: 'not-checkpointed', blob: null, didNotExist: false, reason: `over ${MAX_CHECKPOINT_BYTES} bytes` };
    const blobName = `blob-${Buffer.from(rel).toString('base64url')}`;
    const blobPath = path.join(turnDir(taskId, turnId), blobName);
    fs.mkdirSync(path.dirname(blobPath), { recursive: true });
    await fsp.copyFile(abs, blobPath);
    return { kind: 'modified', blob: blobName, didNotExist: false };
  };

  const baselinePath = (taskId: string, turnId: string) => path.join(turnDir(taskId, turnId), 'baseline.json');
  const snapshotPath = (taskId: string, turnId: string) => path.join(turnDir(taskId, turnId), 'snapshot.json');
  const readSnapshot = (taskId: string, turnId: string): Snapshot | null => {
    try { return JSON.parse(fs.readFileSync(snapshotPath(taskId, turnId), 'utf8')) as Snapshot; } catch { return null; }
  };
  const dropTurnSnapshot = (taskId: string, turnId: string) => {
    const s = readSnapshot(taskId, turnId);
    if (s) dropSnapshotRef(s, snapshotRef(taskId, turnId));
  };

  async function walkHashes(root: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const walk = async (dir: string, prefix: string) => {
      let ents: fs.Dirent[];
      try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (IGNORE_SEGMENTS.has(e.name)) continue;
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) { await walk(abs, rel); continue; }
        if (!e.isFile()) continue;
        try {
          const st = await fsp.stat(abs);
          if (st.size > MAX_CHECKPOINT_BYTES) { out[rel.replace(/\\/g, '/')] = `size:${st.size}`; continue; }
          const buf = await fsp.readFile(abs);
          out[rel.replace(/\\/g, '/')] = crypto.createHash('sha256').update(buf).digest('hex');
        } catch { /* skip */ }
      }
    };
    await walk(root, '');
    return out;
  }

  const lineStats = (before: string, after: string): LineStats => {
    if (before.includes('\0') || after.includes('\0')) return { binary: true };
    const b = before === '' ? [] : before.split('\n');
    const a = after === '' ? [] : after.split('\n');
    // Cheap approximate stats for the ChangeSet panel.
    return { binary: false, additions: a.length, deletions: b.length };
  };

  const store: CheckpointStore = {
    turnDir: (taskId, turnId) => turnDir(taskId, turnId) as AbsolutePath,

    async beginTurn(taskId, runId, projectRoot) {
      const turnId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      ensureTurn(taskId, turnId, runId);
      const hashes = await walkHashes(projectRoot);
      fs.writeFileSync(baselinePath(taskId, turnId), JSON.stringify(hashes));
      const snap = takeSnapshot(projectRoot, path.join(turnDir(taskId, turnId), 'snapshot.index'), snapshotRef(taskId, turnId));
      if (snap) fs.writeFileSync(snapshotPath(taskId, turnId), JSON.stringify(snap));
      return turnId;
    },

    async beforeWrite(taskId, turnId, projectRoot, relativePath) {
      const rel = okRel(relativePath);
      if (!rel) return { path: relativePath as RelativePath, kind: 'not-checkpointed', reason: 'unsafe path' };
      const m = ensureTurn(taskId, turnId);
      if (m.files.some((f) => f.path === rel)) {
        const ex = m.files.find((f) => f.path === rel)!;
        return { path: rel as RelativePath, kind: ex.kind, ...(ex.reason ? { reason: ex.reason } : {}) };
      }
      const saved = await saveOriginal(taskId, turnId, projectRoot, rel);
      m.files.push({
        path: rel, kind: saved.kind, blob: saved.blob, didNotExist: saved.didNotExist,
        ...(saved.reason ? { reason: saved.reason } : {}),
      });
      writeManifest(m);
      return { path: rel as RelativePath, kind: saved.kind, ...(saved.reason ? { reason: saved.reason } : {}) };
    },

    async beforeDelete(taskId, turnId, projectRoot, relativePath) {
      const rel = okRel(relativePath);
      if (!rel) return { path: relativePath as RelativePath, kind: 'not-checkpointed', reason: 'unsafe path' };
      const m = ensureTurn(taskId, turnId);
      if (m.files.some((f) => f.path === rel)) {
        const ex = m.files.find((f) => f.path === rel)!;
        return { path: rel as RelativePath, kind: ex.kind === 'created' ? 'created' : 'deleted', ...(ex.reason ? { reason: ex.reason } : {}) };
      }
      const saved = await saveOriginal(taskId, turnId, projectRoot, rel);
      const kind: CheckpointFileKind = saved.didNotExist ? 'not-checkpointed' : saved.kind === 'not-checkpointed' ? 'not-checkpointed' : 'deleted';
      m.files.push({
        path: rel, kind, blob: saved.blob, didNotExist: saved.didNotExist,
        ...(saved.reason ? { reason: saved.reason } : {}),
      });
      writeManifest(m);
      return { path: rel as RelativePath, kind, ...(saved.reason ? { reason: saved.reason } : {}) };
    },

    async beforeRename(taskId, turnId, projectRoot, from, to) {
      const fromRel = okRel(from);
      const toRel = okRel(to);
      if (!fromRel || !toRel) return { path: (to || from) as RelativePath, kind: 'not-checkpointed', reason: 'unsafe path' };
      const m = ensureTurn(taskId, turnId);
      if (m.files.some((f) => f.path === fromRel || f.path === toRel)) {
        return { path: toRel as RelativePath, kind: 'renamed', from: fromRel as RelativePath, to: toRel as RelativePath };
      }
      const saved = await saveOriginal(taskId, turnId, projectRoot, fromRel);
      m.files.push({
        path: toRel, kind: saved.kind === 'not-checkpointed' ? 'not-checkpointed' : 'renamed',
        from: fromRel, to: toRel, blob: saved.blob, didNotExist: saved.didNotExist,
        ...(saved.reason ? { reason: saved.reason } : {}),
      });
      writeManifest(m);
      return { path: toRel as RelativePath, kind: 'renamed', from: fromRel as RelativePath, to: toRel as RelativePath, ...(saved.reason ? { reason: saved.reason } : {}) };
    },

    async endTurn(taskId, turnId, projectRoot) {
      const m = readManifest(taskId, turnId);
      if (!m) return null;
      const dir = turnDir(taskId, turnId);
      // Fold baseline-detected changes into the manifest so turns without write hooks still show up.
      let baseline: Record<string, string> = {};
      try { baseline = JSON.parse(fs.readFileSync(baselinePath(taskId, turnId), 'utf8')) as Record<string, string>; } catch { /* */ }
      const after = await walkHashes(projectRoot);
      const known = new Set(m.files.map((f) => f.path));
      const snap = readSnapshot(taskId, turnId);
      /** The original from the turn's git snapshot, saved as a blob like a write-hook checkpoint. */
      const fromSnapshot = (rel: string): string | null => {
        if (!snap) return null;
        const buf = snapshotFile(snap, rel);
        if (!buf || buf.length > MAX_CHECKPOINT_BYTES) return null;
        const blobName = `blob-${Buffer.from(rel).toString('base64url')}`;
        fs.writeFileSync(path.join(dir, blobName), buf);
        return blobName;
      };
      for (const rel of new Set([...Object.keys(baseline), ...Object.keys(after)])) {
        if (known.has(rel) || ignored(rel)) continue;
        const b = baseline[rel];
        const a = after[rel];
        if (b === a) continue;
        // Baseline-only detections: creations can still be undone (delete). Modifications without a blob cannot.
        // Originals come from the git snapshot when there is one.
        if (b && !a) {
          const blob = fromSnapshot(rel);
          m.files.push(blob ? { path: rel, kind: 'deleted', blob, didNotExist: false } : { path: rel, kind: 'deleted', reason: 'deleted without write-hook checkpoint', didNotExist: false });
        } else if (!b && a) m.files.push({ path: rel, kind: 'created', reason: 'created without write-hook checkpoint', didNotExist: true });
        else {
          const blob = fromSnapshot(rel);
          m.files.push(blob ? { path: rel, kind: 'modified', blob, didNotExist: false } : { path: rel, kind: 'not-checkpointed', reason: 'modified without checkpoint', didNotExist: false });
        }
      }
      writeManifest(m);
      store.prune(taskId);
      return toTurn(m);
    },

    changesOf(taskId, turnId, projectRoot) {
      const m = readManifest(taskId, turnId);
      if (!m) return [];
      const out: FileChange[] = [];
      for (const f of m.files) {
        const abs = path.join(projectRoot, ...f.path.split('/'));
        let after = '';
        try { after = fs.readFileSync(abs, 'utf8'); } catch { after = ''; }
        let before = '';
        if (f.blob) {
          try { before = fs.readFileSync(path.join(turnDir(taskId, turnId), f.blob), 'utf8'); } catch { before = ''; }
        }
        const stats = lineStats(before, after);
        if (f.kind === 'renamed' && f.from && f.to) {
          out.push({ kind: 'renamed', from: f.from as RelativePath, to: f.to as RelativePath, lines: stats });
        } else if (f.kind === 'created' || f.didNotExist) {
          out.push({ kind: 'added', path: f.path as RelativePath, lines: stats });
        } else if (f.kind === 'deleted' || (!fs.existsSync(abs) && (f.blob || f.kind === 'not-checkpointed'))) {
          out.push({ kind: 'deleted', path: f.path as RelativePath, lines: stats });
        } else {
          out.push({ kind: 'modified', path: f.path as RelativePath, lines: stats });
        }
      }
      return out;
    },

    listTurns(taskId) {
      const dir = taskDir(taskId);
      if (!fs.existsSync(dir)) return [];
      const turns = fs.readdirSync(dir).filter((n) => fs.existsSync(manifestPath(taskId, n)));
      return turns.map((id) => readManifest(taskId, id)).filter((m): m is Manifest => m !== null)
        .map(toTurn)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    },

    getTurn(taskId, turnId) {
      const m = readManifest(taskId, turnId);
      return m ? toTurn(m) : null;
    },

    async restoreFrom(taskId, turnId, projectRoot) { return restore(taskId, turnId, projectRoot, null); },
    async restoreFile(taskId, turnId, projectRoot, relativePath) {
      const rel = okRel(relativePath);
      return rel ? restore(taskId, turnId, projectRoot, rel) : { restored: 0, skipped: [] };
    },

    fileDiff(taskId, turnId, projectRoot, relativePath) {
      const rel = okRel(relativePath);
      if (!rel) return null;
      const m = readManifest(taskId, turnId);
      const f = m?.files.find((x) => x.path === rel || x.to === rel || x.from === rel);
      if (!f) return null;
      if (f.kind === 'not-checkpointed' && !f.didNotExist && !f.blob) return null;
      const abs = path.join(projectRoot, ...(f.to ?? f.path).split('/'));
      let after = '';
      try { after = fs.readFileSync(abs, 'utf8'); } catch { after = ''; }
      let before = '';
      if (f.didNotExist || f.kind === 'created') before = '';
      else if (f.blob) {
        try { before = fs.readFileSync(path.join(turnDir(taskId, turnId), f.blob), 'utf8'); } catch { return null; }
      } else if (f.kind === 'not-checkpointed') {
        return null;
      }
      const header = `--- a/${rel}\n+++ b/${rel}\n`;
      const bLines = before === '' ? [] : before.split('\n');
      const aLines = after === '' ? [] : after.split('\n');
      // Minimal line diff for the UI Diff component.
      const lines: string[] = [header, `@@ -1,${Math.max(bLines.length, 1)} +1,${Math.max(aLines.length, 1)} @@`];
      for (const l of bLines) lines.push(`-${l}`);
      for (const l of aLines) lines.push(`+${l}`);
      return lines.join('\n');
    },

    removeTask(taskId) {
      for (const t of store.listTurns(taskId)) dropTurnSnapshot(taskId, t.turnId);
      removeInside(opts.root, taskId);
    },

    prune(taskId) {
      const turns = store.listTurns(taskId);
      if (turns.length === 0) return;
      const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
      // Keep the last KEEP_TURNS or anything newer than KEEP_DAYS, whichever retains more.
      const byCount = new Set(turns.slice(-KEEP_TURNS).map((t) => t.turnId));
      const byAge = new Set(turns.filter((t) => Date.parse(t.createdAt) >= cutoff).map((t) => t.turnId));
      const keep = byCount.size >= byAge.size ? byCount : new Set([...byCount, ...byAge]);
      // Actually: "last 20 turns OR 7 days, whichever is larger"
      const keepFinal = byCount.size > byAge.size ? byCount : byAge;
      // If age set is larger, still ensure we keep at least the last 20
      for (const id of byCount) keepFinal.add(id);
      for (const id of byAge) keepFinal.add(id);
      void keep;
      for (const t of turns) {
        if (keepFinal.has(t.turnId)) continue;
        dropTurnSnapshot(taskId, t.turnId);
        try { fs.rmSync(turnDir(taskId, t.turnId), { recursive: true, force: true }); } catch { /* best effort */ }
      }
    },
  };
  const restore = async (taskId: TaskId, turnId: string, projectRoot: AbsolutePath, only: string | null): Promise<{ restored: number; skipped: string[] }> => {
    const turns = store.listTurns(taskId);
    const start = turns.findIndex((t) => t.turnId === turnId);
    if (start < 0) return { restored: 0, skipped: [] };
    // Restore turnId and every later turn, newest first so earlier originals win.
    const slice = turns.slice(start).reverse();
    let restored = 0;
    const skipped: string[] = [];
    for (const t of slice) {
      const m = readManifest(taskId, t.turnId);
      if (!m) continue;
      for (const f of [...m.files].reverse()) {
        if (only !== null && f.path !== only && f.from !== only && f.to !== only) continue;
        const abs = path.join(projectRoot, ...f.path.split('/'));
        if (f.kind === 'not-checkpointed') {
          // Creations recorded without a blob can still be undone by deleting the new file.
          if (f.didNotExist) {
            try { await fsp.unlink(abs); restored++; } catch { /* already gone */ }
          } else skipped.push(f.path);
          continue;
        }
        if (f.kind === 'created' || f.didNotExist) {
          try { await fsp.unlink(abs); restored++; } catch { /* already gone */ }
          continue;
        }
        if (f.kind === 'renamed' && f.from) {
          // Remove the new name, restore the old.
          try { await fsp.unlink(abs); } catch { /* */ }
          if (f.blob) {
            const blob = path.join(turnDir(taskId, t.turnId), f.blob);
            const dest = path.join(projectRoot, ...f.from.split('/'));
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            await fsp.copyFile(blob, dest);
            restored++;
          }
          continue;
        }
        if (f.blob) {
          const blob = path.join(turnDir(taskId, t.turnId), f.blob);
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          await fsp.copyFile(blob, abs);
          restored++;
        }
      }
  }
    return { restored, skipped: [...new Set(skipped)] };
  };

  return store;
}
