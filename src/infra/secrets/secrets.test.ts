import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database';
import { createSecretStore, type Encryptor } from './secret-store';
import { credentialManager } from './credential-manager';

/** Stand-in for safeStorage in Node tests: reversible but not plaintext. The Electron self-test covers real DPAPI. */
const fakeDpapi: Encryptor = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(Buffer.from(s, 'utf8').map((b) => b ^ 0x5a)),
  decryptString: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8'),
};
const now = () => new Date().toISOString();

describe('SecretStore', () => {
  it('safe-storage: round trip, never stores plaintext, remove deletes', async () => {
    const db = openDatabase(':memory:');
    const store = createSecretStore({ db, encryptor: fakeDpapi, credentials: credentialManager, now });
    const key = 'sk-ant-api03-test-value-0123456789';
    const ref = await store.put('Anthropic API key', key, 'safe-storage');
    expect(ref.startsWith('ss:')).toBe(true);
    const raw = db.prepare('SELECT blob FROM secrets WHERE ref = ?').get(ref) as { blob: Buffer };
    expect(raw.blob.toString('utf8')).not.toContain(key);
    expect(await store.reveal(ref)).toBe(key);
    await store.remove(ref);
    expect(await store.reveal(ref)).toBe(null);
  });

  it('refuses to store when encryption is unavailable', async () => {
    const store = createSecretStore({ db: openDatabase(':memory:'), encryptor: { ...fakeDpapi, isEncryptionAvailable: () => false }, credentials: credentialManager, now });
    await expect(store.put('k', 'secret-value-123', 'safe-storage')).rejects.toThrow(/not available/);
  });

  it('credential-manager: real Windows Credential Manager round trip (test service, removed afterwards)', async () => {
    const db = openDatabase(':memory:');
    const store = createSecretStore({ db, encryptor: fakeDpapi, credentials: credentialManager, service: 'Labeo (test)', now });
    const value = `key_labeo_test_${Date.now()}_not_a_real_key`;
    const ref = await store.put('Cursor sign-in key', value, 'credential-manager');
    try {
      expect(ref.startsWith('cm:')).toBe(true);
      expect(await store.reveal(ref)).toBe(value);
      expect(db.prepare('SELECT count(*) AS c FROM secrets').get()).toEqual({ c: 0 }); // nothing in SQLite
    } finally {
      await store.remove(ref);
    }
    expect(await store.reveal(ref)).toBe(null);
  });
});
