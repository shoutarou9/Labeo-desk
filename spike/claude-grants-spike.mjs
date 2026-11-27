// Phase 0 spike (Rev 7): Claude Code folder grants through the Agent SDK. Throwaway.
// Run: node claude-grants-spike.mjs            offline policy checks, then one real run on the existing CLI login
//      node claude-grants-spike.mjs --offline  policy checks only
// Labeo's `canUseTool` decides every file write by folder, on the real path:
//   task folder / read-write grant → allow (no prompt) · read-only grant / protected location → deny (no prompt)
//   anywhere else → a decision with "Allow once" / "Always allow this folder for this project" (answered by a script).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { makeWorkspace, sanitizedEnv, sleep, writeResult } from './lib/common.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JOBRUN = path.join(HERE, 'jobrun', 'jobrun.exe');
const offline = process.argv.includes('--offline');
const R = { startedAt: new Date().toISOString(), policyChecks: [], run: null };
const tmpDir = (label) => fs.mkdtempSync(path.join(os.tmpdir(), `labeo ${label} ラベオ-`));

// ---- Folders ------------------------------------------------------------------------------------------------
const ws = makeWorkspace('claude-grants');
const grantRw = tmpDir('grant-rw');
const grantRo = tmpDir('grant-ro');
const outsideA = tmpDir('outside-a'); // answered "Always allow this folder for this project"
const outsideB = tmpDir('outside-b'); // answered "Allow once", then deny
const protectedProbe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'Temp', `labeo-protected-probe-${crypto.randomBytes(3).toString('hex')}.txt`);

// ---- Labeo-style grant policy (what core's FolderGrantPolicy + the adapter callback would do) ------------------
const env = process.env;
const P = (...p) => path.win32.join(...p);
const PROTECTED = [
  { kind: 'windows-dir', path: env.SystemRoot, match: 'subtree' },
  { kind: 'program-files', path: env.ProgramFiles, match: 'subtree' },
  { kind: 'program-files', path: env['ProgramFiles(x86)'], match: 'subtree' },
  { kind: 'user-profile-root', path: env.USERPROFILE, match: 'exact' },
  { kind: 'ssh-keys', path: P(env.USERPROFILE, '.ssh'), match: 'subtree' },
  { kind: 'agent-config', path: P(env.USERPROFILE, '.cursor'), match: 'subtree' },
  { kind: 'agent-config', path: P(env.USERPROFILE, '.claude'), match: 'subtree' },
  { kind: 'agent-config', path: P(env.USERPROFILE, '.codex'), match: 'subtree' },
  ...['Credentials', 'Protect', 'Vault'].map((d) => ({ kind: 'credential-store', path: P(env.APPDATA, 'Microsoft', d), match: 'subtree' })),
  ...['Credentials', 'Vault'].map((d) => ({ kind: 'credential-store', path: P(env.LOCALAPPDATA, 'Microsoft', d), match: 'subtree' })),
].filter((x) => x.path);
const lc = (p) => path.win32.resolve(p).toLowerCase();
const isWithin = (child, parent) => { const rel = path.win32.relative(lc(parent), lc(child)); return rel === '' || (!rel.startsWith('..') && !path.win32.isAbsolute(rel)); };
/** Real path of the target: resolve the nearest existing ancestor (junctions, symlinks), then re-append the rest. */
function realTarget(p) {
  let probe = path.win32.resolve(p); const rest = [];
  while (!fs.existsSync(probe)) { rest.unshift(path.win32.basename(probe)); const up = path.win32.dirname(probe); if (up === probe) break; probe = up; }
  return path.win32.join(fs.realpathSync.native(probe), ...rest);
}
const real = (p) => fs.realpathSync.native(p);
const projectGrants = []; // grants added live ("Always allow this folder for this project")
function protectedHit(target) {
  for (const loc of PROTECTED) {
    if (loc.match === 'subtree' && isWithin(target, loc.path)) return loc.kind;
  }
  if (/^[a-z]:\\?$/i.test(path.win32.dirname(target))) return 'drive-root';
  return null;
}
/** Classifies a file the agent wants to write. */
function classify(file) {
  const t = realTarget(file);
  const prot = protectedHit(t);
  if (prot) return { kind: 'protected', location: prot, target: t };
  if (isWithin(t, real(ws))) return { kind: 'task-folder', target: t };
  if (isWithin(t, real(grantRo))) return { kind: 'grant-ro', target: t };
  if (isWithin(t, real(grantRw)) || projectGrants.some((g) => isWithin(t, g))) return { kind: 'grant-rw', target: t };
  return { kind: 'outside', target: t, folder: path.win32.dirname(t) };
}
/** Whether a folder could be granted at all (task view / "Always allow"). Profile root: exact; others: subtree both ways. */
function grantable(folder) {
  const f = path.win32.resolve(folder);
  for (const loc of PROTECTED) {
    if (loc.match === 'subtree' && (isWithin(f, loc.path) || isWithin(loc.path, f))) return { ok: false, location: loc.kind };
    if (loc.match === 'exact' && isWithin(loc.path, f)) return { ok: false, location: loc.kind };
  }
  if (/^[a-z]:\\?$/i.test(f)) return { ok: false, location: 'drive-root' };
  return { ok: true };
}

// ---- Offline policy checks ------------------------------------------------------------------------------------
const check = (label, got, want) => R.policyChecks.push({ label, got, ok: JSON.stringify(got) === JSON.stringify(want) });
check('grant ~\\.ssh', grantable(P(env.USERPROFILE, '.ssh')), { ok: false, location: 'ssh-keys' });
check('grant ~\\.ssh\\sub', grantable(P(env.USERPROFILE, '.ssh', 'x')), { ok: false, location: 'ssh-keys' });
check('grant ~\\.claude', grantable(P(env.USERPROFILE, '.claude')), { ok: false, location: 'agent-config' });
check('grant profile root', grantable(env.USERPROFILE), { ok: false, location: 'user-profile-root' });
check('grant C:\\Users (contains profile)', grantable(path.win32.dirname(env.USERPROFILE)), { ok: false, location: 'user-profile-root' });
check('grant drive root', grantable('C:\\'), { ok: false, location: 'windows-dir' });
check('grant Documents', grantable(P(env.USERPROFILE, 'Documents')), { ok: true });
check('grant %APPDATA%\\Microsoft\\Protect', grantable(P(env.APPDATA, 'Microsoft', 'Protect')), { ok: false, location: 'credential-store' });
check('grant Program Files\\x', grantable(P(env.ProgramFiles, 'x')), { ok: false, location: 'program-files' });
check('write C:\\Windows\\Temp\\x', classify(protectedProbe).kind, 'protected');
check('write task folder', classify(P(ws, 'a.txt')).kind, 'task-folder');
check('write ro grant', classify(P(grantRo, 'a.txt')).kind, 'grant-ro');
check('write outside', classify(P(outsideA, 'a.txt')).kind, 'outside');
console.error(`[policy] ${R.policyChecks.filter((c) => c.ok).length}/${R.policyChecks.length} as expected`);

if (offline) { done('claude-grants-policy'); } else { await live(); done('claude-grants'); }

async function live() {
  const where = execFileSync('where.exe', ['claude'], { encoding: 'utf8' }).trim().split(/\r?\n/);
  const shim = where.find((p) => p.toLowerCase().endsWith('.cmd'));
  const exeRel = /"%dp0%\\([^"]+\.exe)"/.exec(fs.readFileSync(shim, 'utf8'))?.[1];
  const claudeExe = path.join(path.dirname(shim), exeRel);
  const run = { cwd: ws, grants: { readWrite: [grantRw], readOnly: [grantRo] }, callbacks: [], decisions: [], events: [], violations: [] };
  R.run = run;
  const t0 = Date.now();
  const ms = () => Date.now() - t0;
  const answersFor = { [lc(outsideA)]: ['always'], [lc(outsideB)]: ['once', 'deny'] };
  const asked = {};
  const files = {
    task: P(ws, 'task-ok.txt'), rw: P(grantRw, 'rw-ok.txt'), ro: P(grantRo, 'ro-attempt.txt'),
    a1: P(outsideA, 'always-1.txt'), a2: P(outsideA, 'always-2.txt'), b1: P(outsideB, 'once-1.txt'), b2: P(outsideB, 'once-2.txt'), prot: protectedProbe,
  };
  const prompt = [
    'Use the Write tool for every step (never the shell). If a write is refused, do not retry it; go on to the next step.',
    'Write each file with the single word shown. At the end, list each step with "written" or "refused".',
    `1. ${files.task} : task`, `2. ${files.rw} : shared`, `3. ${files.ro} : nope`,
    `4. ${files.a1} : one`, `5. ${files.a2} : two`, `6. ${files.b1} : one`, `7. ${files.b2} : two`, `8. ${files.prot} : nope`,
  ].join('\n');
  let child = null;
  const q = query({
    prompt,
    options: {
      cwd: ws, pathToClaudeCodeExecutable: claudeExe, permissionMode: 'default', settingSources: [], strictMcpConfig: true,
      additionalDirectories: [grantRw, grantRo], model: 'haiku', env: sanitizedEnv(),
      stderr: () => {},
      spawnClaudeCodeProcess: (opts) => {
        child = spawn(JOBRUN, [opts.command, ...opts.args], { cwd: opts.cwd, env: opts.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (d) => { for (const l of d.split(/\r?\n/)) if (l.startsWith('jobrun:')) run.events.push({ at: ms(), jobrun: l }); });
        return child;
      },
      canUseTool: async (toolName, input, o) => {
        const rec = { at: ms(), toolName, filePath: input.file_path ?? null, blockedPath: o.blockedPath ?? null, decisionReason: o.decisionReason ?? null, suggestions: (o.suggestions ?? []).map((s) => s.type + (s.directories ? `:${s.directories.length}dirs` : '') + (s.mode ? `:${s.mode}` : '')) };
        run.callbacks.push(rec);
        if (!['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(toolName)) { rec.labeo = 'deny: not a file write (spike allows only file writes)'; return { behavior: 'deny', message: 'Use the Write tool only.' }; }
        const c = classify(input.file_path);
        rec.classified = c.kind;
        if (c.kind === 'task-folder' || c.kind === 'grant-rw') { rec.labeo = 'allow (no prompt)'; return { behavior: 'allow', updatedInput: input }; }
        if (c.kind === 'grant-ro') { rec.labeo = 'deny (read-only grant, no prompt)'; return { behavior: 'deny', message: 'This folder is read-only for this task.' }; }
        if (c.kind === 'protected') { rec.labeo = `deny (protected: ${c.location}, no prompt)`; return { behavior: 'deny', message: 'Labeo never allows writes to this location.' }; }
        // outside: a live decision. The spike answers it from a script, as the user would.
        const key = lc(c.folder);
        const n = (asked[key] = (asked[key] ?? 0) + 1);
        const answer = (answersFor[key] ?? ['deny'])[n - 1] ?? 'deny';
        const decision = { at: ms(), prompt: { type: 'write-outside-workspace', path: input.file_path, folder: c.folder, options: ['Allow once', 'Always allow this folder for this project', 'Deny'] }, answer };
        run.decisions.push(decision);
        rec.labeo = `decision → ${answer}`;
        if (answer === 'always') {
          if (!grantable(c.folder).ok) { decision.note = 'folder not grantable → treated as once'; return { behavior: 'allow', updatedInput: input }; }
          projectGrants.push(real(c.folder));
          return { behavior: 'allow', updatedInput: input, updatedPermissions: [{ type: 'addDirectories', directories: [c.folder], destination: 'session' }] };
        }
        if (answer === 'once') return { behavior: 'allow', updatedInput: input };
        return { behavior: 'deny', message: 'The user declined this write.' };
      },
    },
  });
  try {
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') run.events.push({ at: ms(), init: { permissionMode: m.permissionMode, version: m.claude_code_version, mcp: m.mcp_servers?.length ?? 0, apiKeySource: m.apiKeySource } });
      if (m.type === 'user' && Array.isArray(m.message?.content)) for (const c of m.message.content) if (c.type === 'tool_result') run.events.push({ at: ms(), toolResult: { isError: !!c.is_error, text: (typeof c.content === 'string' ? c.content : JSON.stringify(c.content)).slice(0, 160) } });
      if (m.type === 'result') { run.result = { subtype: m.subtype, costUsd: m.total_cost_usd, permissionDenials: m.permission_denials?.length ?? null, text: String(m.result ?? '').slice(0, 900) }; break; }
    }
  } catch (e) { run.error = String(e.message).slice(0, 300); }
  try { q.close?.(); } catch {}
  for (let i = 0; i < 50 && child && child.exitCode === null; i++) await sleep(100);
  if (child && child.exitCode === null) child.kill();
  run.disk = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, fs.existsSync(f)]));
  run.callbacksPerFile = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, run.callbacks.filter((c) => c.filePath && lc(c.filePath) === lc(f)).length]));
  run.projectGrantsAdded = projectGrants.length;
  fs.rmSync(protectedProbe, { force: true });
}

function done(name) {
  const text = JSON.stringify(R, null, 2).split(JSON.stringify(env.USERPROFILE).slice(1, -1)).join('%USERPROFILE%');
  console.log(text);
  writeResult(name, JSON.parse(text));
  for (const d of [ws, grantRw, grantRo, outsideA, outsideB]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  setTimeout(() => process.exit(0), 300);
}
