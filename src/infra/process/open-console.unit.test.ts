import { describe, expect, it } from 'vitest';
import { openConsoleWindow, windowsConsoleLaunch } from './open-console';

describe('windows console launch', () => {
  it('opens the program in its own window and waits, without taking its output', () => {
    expect(windowsConsoleLaunch('C:\\Program Files\\claude.exe', ['auth', 'login'])).toEqual({
      file: 'powershell.exe',
      args: ['-NoProfile', '-Command', "Start-Process -FilePath 'C:\\Program Files\\claude.exe' -ArgumentList 'auth','login' -Wait -WindowStyle Normal"],
      windowsHide: true,
    });
  });

  it('quotes a single quote in the path', () => {
    expect(windowsConsoleLaunch("C:\\o'brien\\claude.exe", ['auth', 'login']).args[2]).toContain("C:\\o''brien\\claude.exe");
  });

  it('resolves true only when the window process exits 0', async () => {
    const seen: { file?: string; args?: readonly string[]; stdio?: unknown } = {};
    const ok = await openConsoleWindow(
      windowsConsoleLaunch('C:\\claude.exe', ['auth', 'login']),
      { cwd: 'C:\\', env: { PATH: 'C:\\Windows' } },
      ((file: string, args: readonly string[], options: { stdio?: unknown }) => {
        seen.file = file;
        seen.args = args;
        seen.stdio = options.stdio;
        const handlers = new Map<string, (code?: number | null) => void>();
        queueMicrotask(() => handlers.get('exit')?.(0));
        return { once: (ev: string, fn: (code?: number | null) => void) => { handlers.set(ev, fn); } };
      }) as never,
    );
    expect(ok).toBe(true);
    expect(seen.file).toBe('powershell.exe');
    expect(seen.stdio).toBe('ignore');
    expect(seen.args?.join(' ')).toContain('auth');
    expect(seen.args?.join(' ')).not.toContain('stdout');
  });
});
