// "GitHub CLI detected": the exit code of `gh auth status` only. Output is discarded; gh's token is never read.
import { spawn } from 'node:child_process';

export function ghCliLoggedIn(timeoutMs = 5000): Promise<boolean> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('gh', ['auth', 'status', '--hostname', 'github.com'], { stdio: 'ignore', windowsHide: true, shell: false });
    } catch { resolve(false); return; }
    const timer = setTimeout(() => { child.kill(); resolve(false); }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('exit', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

/** Cached for a minute so Settings refreshes don't spawn gh repeatedly. */
export function cachedGhCli(probe: () => Promise<boolean> = ghCliLoggedIn, ttlMs = 60_000, now: () => number = Date.now): () => Promise<boolean> {
  let at = -Infinity;
  let value: Promise<boolean> = Promise.resolve(false);
  return () => {
    if (now() - at > ttlMs) { at = now(); value = probe(); }
    return value;
  };
}
