// Credentials for agent git push/pull: handed only to the spawned git process through environment-scoped config
// (GIT_CONFIG_COUNT/KEY/VALUE → http.<github>.extraHeader). Nothing is written to .git/config, remote URLs or disk,
// and the token is never logged. Applies to github.com HTTPS remotes only.
import { git, type GitResult } from '../../../infra/git/git';

const GITHUB_HTTP = 'http.https://github.com/.extraHeader';

/** Env vars that give one git process a GitHub Authorization header. Never log or persist the result. */
export function gitHubAuthEnv(token: string): Record<string, string> {
  if (!token || /[\r\n]/.test(token)) throw new Error('invalid token');
  const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
  return {
    GIT_CONFIG_COUNT: '2',
    // An empty value first resets any extraHeader inherited from other config, then ours is added.
    GIT_CONFIG_KEY_0: GITHUB_HTTP, GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: GITHUB_HTTP, GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${basic}`,
    // No interactive prompts and no credential helpers that could store what we send.
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never',
  };
}

export const NETWORK_GIT_COMMANDS = new Set(['push', 'pull', 'fetch', 'clone', 'ls-remote']);

export type GitRunner = (cwd: string, args: readonly string[], opts: { readonly env?: Readonly<Record<string, string>> }) => Promise<GitResult>;

/**
 * Runs a network git command (push/pull/fetch/clone/ls-remote) with the GitHub token when connected.
 * Output is scrubbed of the header value before it is returned.
 */
export async function runGitWithGitHub(loadToken: () => string | null, cwd: string, args: readonly string[], run: GitRunner = git): Promise<GitResult> {
  if (!NETWORK_GIT_COMMANDS.has(args[0] ?? '')) throw new Error('only network git commands take GitHub credentials');
  const token = loadToken();
  const env = token ? gitHubAuthEnv(token) : {};
  const r = await run(cwd, ['-c', 'credential.helper=', ...args], { env });
  if (!token) return r;
  const scrub = (s: string) => s.split(token).join('***').split(env.GIT_CONFIG_VALUE_1!).join('***');
  return { code: r.code, stdout: scrub(r.stdout), stderr: scrub(r.stderr) };
}
