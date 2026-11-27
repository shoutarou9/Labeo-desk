// "Sign in with Cursor" for the M4 live suites, through Labeo's real flow (adapter sign-in driver in a supervised
// worker, Cursor.auth.login with store: null, key saved to Windows Credential Manager, index in Labeo's settings).
// Prints the login URL for the user to open; never prints the key or the account email.
//   node --import tsx scripts/cursor-sign-in.ts [--minutes=20] [--sign-out]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { composeHeadless } from '../src/main/headless';
import { createCursorAdapter, CURSOR_AGENT_ID } from '../src/adapters/cursor-cli';
import { ROOT, SUPERVISOR, TSX_RUNNER } from '../src/infra/process/test-host.test-util';

export const LIVE_DATA = process.env.LABEO_LIVE_CURSOR_DATA ?? path.join(os.tmpdir(), 'labeo-m4-live');
const minutes = Number(process.argv.find((a) => a.startsWith('--minutes='))?.split('=')[1]) || 20;
const authFile = path.join(os.homedir(), '.cursor', 'sdk', 'auth.json');
const enc = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString('utf8') };
const a = composeHeadless({
  dataRoot: LIVE_DATA, supervisorExe: SUPERVISOR, scriptRunner: TSX_RUNNER, encryptor: enc,
  adapters: [createCursorAdapter({ workerModule: path.join(ROOT, 'src', 'adapters', 'cursor-cli', 'worker.ts'), mintedKeyTtlMs: 24 * 3600_000 })],
  onSignInState: (_id, s) => {
    if (s.status === 'waiting-for-browser') console.log(`LOGIN_URL ${s.loginUrl}`);
    else console.log(`STATE ${s.status}${s.status === 'failed' ? ` (${s.reason})` : ''}`);
  },
});
if (process.argv.includes('--sign-out')) {
  await a.signIn.signOut(CURSOR_AGENT_ID);
  console.log('signed out: the key was removed from Credential Manager (it stays valid at Cursor until it expires)');
} else {
  const before = fs.existsSync(authFile); // existence only, never read
  const r = await a.signIn.start(CURSOR_AGENT_ID, { timeoutMs: minutes * 60_000 });
  const s = a.signIn.state(CURSOR_AGENT_ID);
  console.log(JSON.stringify({
    result: r.ok ? 'signed-in' : r.error, sdkAuthFileBefore: before, sdkAuthFileAfter: fs.existsSync(authFile),
    keyName: s.status === 'succeeded' ? s.credential.keyName : null,
    expiresInHours: s.status === 'succeeded' && s.credential.expiresAt ? Math.round((Date.parse(s.credential.expiresAt) - Date.now()) / 360_000) / 10 : null,
    storedIn: s.status === 'succeeded' ? (s.credential.ref.startsWith('cm:') ? 'Windows Credential Manager' : 'other') : null,
  }));
}
a.close();
