/**
 * The minimal environment every child starts from (docs/07 "Credentials"): an allowlist of Windows basics and proxy
 * settings. Labeo's own environment is never inherited wholesale, so no vendor key, token or editor variable
 * (ELECTRON_RUN_AS_NODE, CLAUDECODE, …) leaks into an agent. Run secrets are added on top at spawn.
 */
const ALLOW = [
  'PATH', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'SystemDrive', 'SYSTEMDRIVE', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC',
  'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'ProgramData', 'CommonProgramFiles', 'CommonProgramFiles(x86)',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'COMPUTERNAME', 'LANG', 'TZ',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  // Where agent CLIs keep their own login/config (paths, not secrets). Without them a CLI signed in with a custom config
  // folder, or one that reads HOME, looks in the wrong place and reports "not logged in" during a run.
  'HOME', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME',
] as const;

export function sanitizedEnv(source: Readonly<Record<string, string | undefined>>, extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  // Windows env names are case-insensitive: match the allowlist that way and keep the source's spelling, once.
  const byUpper = new Map(Object.keys(source).map((k) => [k.toUpperCase(), k]));
  const seen = new Set<string>();
  for (const name of ALLOW) {
    const upper = name.toUpperCase();
    if (seen.has(upper)) continue;
    seen.add(upper);
    const key = byUpper.get(upper);
    const v = key === undefined ? undefined : source[key];
    if (key !== undefined && v !== undefined) out[key] = v;
  }
  return { ...out, ...extra };
}
