import { describe, expect, it } from 'vitest';
import type { CredentialEntry, CredentialEntryFactory } from './secret-store';
import { createKeyringEncryptor } from './keyring-encryptor';

function memory(): CredentialEntryFactory {
  const saved = new Map<string, string>();
  return (service, account) => {
    const id = `${service}\0${account}`;
    const entry: CredentialEntry = {
      setPassword: (password) => { saved.set(id, password); },
      getPassword: () => saved.get(id) ?? null,
      deletePassword: () => saved.delete(id),
    };
    return entry;
  };
}

describe('keyring encryptor', () => {
  it('creates one key, round-trips, and refuses when the credential manager cannot store it', () => {
    const creds = memory();
    const a = createKeyringEncryptor(creds);
    expect(a.isEncryptionAvailable()).toBe(true);
    const blob = a.encryptString('secret');
    expect(blob.byteLength).toBeGreaterThan(28);
    expect(a.decryptString(blob)).toBe('secret');
    expect(createKeyringEncryptor(creds).decryptString(blob)).toBe('secret');

    const broken: CredentialEntryFactory = () => ({
      setPassword: () => { throw new Error('unavailable'); },
      getPassword: () => null,
      deletePassword: () => false,
    });
    const off = createKeyringEncryptor(broken);
    expect(off.isEncryptionAvailable()).toBe(false);
    expect(() => off.encryptString('x')).toThrow(/not available/);

    const service = process.env.LABEO_KEYRING_SERVICE || 'Labeo-Tauri';
    const corrupt = memory();
    corrupt(service, 'data-key').setPassword('abc');
    expect(createKeyringEncryptor(corrupt).isEncryptionAvailable()).toBe(false);
    expect(corrupt(service, 'data-key').getPassword()).toBe('abc');
  });
});
