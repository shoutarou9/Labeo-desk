import { spawn, type SpawnOptions } from 'node:child_process';

/** A console the user can see. Labeo does not read its output. */
export interface ConsoleLaunch {
  readonly file: string;
  readonly args: readonly string[];
  readonly windowsHide: boolean;
}

function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/**
 * Windows: a hidden PowerShell runs `Start-Process -Wait`, which opens a real console for a console program
 * and returns when that program exits. The login's stdout never comes back to Labeo.
 */
export function windowsConsoleLaunch(exe: string, args: readonly string[]): ConsoleLaunch {
  const argumentList = args.length === 0 ? '' : ` -ArgumentList ${args.map(psQuote).join(',')}`;
  const command = `Start-Process -FilePath ${psQuote(exe)}${argumentList} -Wait -WindowStyle Normal`;
  return { file: 'powershell.exe', args: ['-NoProfile', '-Command', command], windowsHide: true };
}

export function consoleLaunch(exe: string, args: readonly string[], platform = process.platform): ConsoleLaunch | null {
  if (platform === 'win32') return windowsConsoleLaunch(exe, args);
  return null;
}

export function openConsoleWindow(
  launch: ConsoleLaunch,
  opts: { readonly cwd: string; readonly env: Record<string, string> },
  spawnImpl: typeof spawn = spawn,
): Promise<boolean> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      const options: SpawnOptions = { cwd: opts.cwd, env: opts.env, windowsHide: launch.windowsHide, stdio: 'ignore' };
      child = spawnImpl(launch.file, [...launch.args], options);
    } catch {
      resolve(false);
      return;
    }
    child.once('error', () => resolve(false));
    child.once('exit', (code) => resolve(code === 0));
  });
}
