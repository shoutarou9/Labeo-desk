// A stand-in for Labeo's main process, for the M2 crash tests (not a test itself). The test kills it with
// TerminateProcess at a chosen run point, then starts it again in `recover` mode.
//   run <dataRoot> <repo> <instruction> [pauseAt]   → prints "PAUSED <point> <runId>" (then idles) or "DONE <json>"
//   recover <dataRoot> [autoResume]                  → prints "RECOVERED <json>"
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { composeHeadless } from './headless';
import { createFakeAdapter } from '../adapters/fake/fake-adapter';
import type { AgentId } from '../core/types/primitives';
import type { RunPoint } from '../app/orchestrator/run-orchestrator';

const [mode, dataRoot, a3, a4, a5] = process.argv.slice(2);
if (!mode || !dataRoot) throw new Error('usage');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const fakeEncryptor = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const pauseAt = (mode === 'run' ? a5 : undefined) as RunPoint | undefined;
const app = composeHeadless({
  dataRoot,
  supervisorExe: path.join(ROOT, 'build', 'bin', 'labeo-supervisor.exe'),
  scriptRunner: { exe: process.execPath, args: ['--import', pathToFileURL(path.join(ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href], env: {} },
  encryptor: fakeEncryptor,
  adapters: [createFakeAdapter({ profile: 'live', graceMs: 1000 })],
  knownExecutables: { 'fake-agent': path.join(ROOT, 'src', 'adapters', 'fake', 'fake-agent.ts') },
  autoResume: mode === 'recover' && a3 === 'auto',
  hooks: {
    async reached(point, runId) {
      process.stdout.write(`POINT ${point} ${runId}\n`);
      if (point !== pauseAt) return;
      if (point === 'before-spawn' || point === 'collecting') {
        // Hold the orchestrator here until the test kills this process.
        process.stdout.write(`PAUSED ${point} ${runId}\n`);
        await new Promise(() => {});
      }
      // running / awaiting-input: keep the orchestrator reading events (it records the session id); the agent is
      // either working or waiting for an answer. Report once the session id is recorded (a busy machine can be slow)
      // and the agent has had time to write partial work.
      void (async () => {
        const t0 = Date.now();
        const hasSession = () => { const r = app.uow.transaction((tx) => tx.runs.get(runId)); return !!r && 'sessionRef' in r.state && r.state.sessionRef !== null; };
        while (!hasSession() && Date.now() - t0 < 15_000) await new Promise((r) => setTimeout(r, 100));
        await new Promise((r) => setTimeout(r, 1500));
        process.stdout.write(`PAUSED ${point} ${runId}\n`);
      })();
    },
  },
});
const agentId = 'fake-live' as AgentId;

if (mode === 'run') {
  const repo = a3 as string;
  const instruction = a4 as string;
  await app.setApiKey(agentId, 'sk-fake-standin-key-0123456789');
  const added = await app.projects.add(repo);
  const project = added.ok ? added.value : app.projects.list()[0];
  if (!project) throw new Error('no project');
  const t = await app.tasks.create({ projectId: project.id, agentId, instruction });
  if (!t.ok) throw new Error(t.error);
  process.stdout.write(`TASK ${t.value.id}\n`);
  const runId = await app.orchestrator.run(t.value.id);
  const run = app.uow.transaction((tx) => tx.runs.get(runId));
  const task = app.uow.transaction((tx) => tx.tasks.get(t.value.id));
  process.stdout.write(`DONE ${JSON.stringify({ runId, run: run?.state.status, task: task?.state.status })}\n`);
  app.close();
} else if (mode === 'recover') {
  const report = await app.recovery.recover();
  const tasks = app.uow.transaction((tx) => tx.tasks.listActive().map((t) => ({ id: t.id, status: t.state.status, next: t.state.status === 'queued' ? t.state.next.kind : null })));
  const runs = report.interrupted.map((id) => app.uow.transaction((tx) => tx.runs.get(id))).map((r) => ({ id: r?.id, status: r?.state.status, lastActive: r?.state.status === 'interrupted' ? r.state.lastActiveStatus : null }));
  const decisions = app.uow.transaction((tx) => tx.decisions.listOpen().map((d) => ({ kind: d.prompt.kind, origin: d.origin.kind })));
  process.stdout.write(`RECOVERED ${JSON.stringify({ report, tasks, runs, decisions })}\n`);
  app.close();
}
