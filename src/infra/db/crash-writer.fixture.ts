// Child process for db.crash.test.ts: writes project + event pairs through the real unit of work as fast as it can
// until the parent kills it (TerminateProcess). Not a test itself.
import { randomUUID } from 'node:crypto';
import { openDatabase } from './database';
import { createUnitOfWork } from './unit-of-work';
import type { Project } from '../../core/types/project';
import type { AbsolutePath, BranchName, IsoTimestamp, ProjectId } from '../../core/types/primitives';

const file = process.argv[2];
if (!file) throw new Error('db file argument missing');
const db = openDatabase(file);
const uow = createUnitOfWork(db, { now: () => new Date().toISOString() as IsoTimestamp });
// Random prefix: Windows reuses PIDs, so a pid-based id could collide with an earlier child's.
const prefix = randomUUID().slice(0, 8);
let i = 0;
process.stdout.write('ready\n');
for (;;) {
  const id = `p-${prefix}-${i++}` as ProjectId;
  const project: Project = {
    id, name: id, repoRoot: `D:\\repos\\${id}` as AbsolutePath, hasGit: false, defaultBaseBranch: 'main' as BranchName, ruleSetIds: [],
    workspaceSetup: { copyIgnoredFiles: [], setupCommand: null }, preview: { kind: 'none' }, createdAt: new Date().toISOString() as IsoTimestamp,
  };
  uow.transaction((tx) => {
    const put = tx.projects.put(project, null);
    if (!put.ok) throw new Error(`unexpected stale put for ${id}`); // rolls back the whole transaction
    // A large-ish payload makes each transaction span several pages, so kills land mid-write more often.
    tx.appendEvent({ type: 'project.added', projectId: id });
    tx.appendEvent({ type: 'app.recovered', interruptedRunIds: Array.from({ length: 200 }, (_, k) => `${id}-run-${k}`) as never });
  });
}
