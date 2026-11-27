// Builds native/labeo-supervisor (Rust, MSVC target) and copies the exe to build/bin for packaging.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './tokens-lib.mjs';

export const SUPERVISOR_EXE = path.join(ROOT, 'native', 'labeo-supervisor', 'target', 'release', 'labeo-supervisor.exe');
export const PACKAGED_EXE = path.join(ROOT, 'build', 'bin', 'labeo-supervisor.exe');

export function buildSupervisor() {
  execFileSync('cargo', ['build', '--release', '--quiet', '--manifest-path', path.join(ROOT, 'native', 'labeo-supervisor', 'Cargo.toml')], { stdio: 'inherit' });
  fs.mkdirSync(path.dirname(PACKAGED_EXE), { recursive: true });
  // Skip when unchanged: a running supervisor (a sign-in, another test run) holds the file open.
  const same = fs.existsSync(PACKAGED_EXE) && fs.readFileSync(PACKAGED_EXE).equals(fs.readFileSync(SUPERVISOR_EXE));
  if (!same) fs.copyFileSync(SUPERVISOR_EXE, PACKAGED_EXE);
  return PACKAGED_EXE;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  console.log(`built ${path.relative(ROOT, buildSupervisor())}`);
}
