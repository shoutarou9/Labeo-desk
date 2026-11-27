import { randomUUID } from 'node:crypto';
import type { Db } from '../db/database';
import type { SecretStore } from '../../core/types/ports';
import type { SecretRef } from '../../core/types/primitives';

/** Electron `safeStorage` (DPAPI) in production; tests pass their own. Never a no-op: unavailable = refuse to store. */
export interface Encryptor {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(blob: Buffer): string;
}

/** The subset of `@napi-rs/keyring` Entry used here (Windows Credential Manager generic credentials). */
export interface CredentialEntry {
  setPassword(password: string): void;
  getPassword(): string | null;
  deletePassword(): boolean;
}
export type CredentialEntryFactory = (service: string, account: string) => CredentialEntry;

export const CREDENTIAL_SERVICE = 'Labeo';

/**
 * Secret store with two backings (docs/07): `safe-storage` blobs in SQLite for pasted keys, Windows Credential
 * Manager for keys minted by "Sign in with Cursor". The ref encodes the backing (`ss:` / `cm:`).
 * `reveal` is for the process supervisor only and is never exposed over IPC.
 */
export function createSecretStore(deps: { readonly db: Db; readonly encryptor: Encryptor; readonly credentials: CredentialEntryFactory; readonly service?: string; readonly now: () => string }): SecretStore {
  const service = deps.service ?? CREDENTIAL_SERVICE;
  return {
    async put(label, value, backing) {
      if (backing === 'safe-storage') {
        if (!deps.encryptor.isEncryptionAvailable()) throw new Error('safeStorage encryption is not available; refusing to store the secret');
        const ref = `ss:${randomUUID()}` as SecretRef;
        deps.db.prepare('INSERT INTO secrets (ref, label, blob, created_at) VALUES (?, ?, ?, ?)').run(ref, label, deps.encryptor.encryptString(value), deps.now());
        return ref;
      }
      const ref = `cm:${randomUUID()}` as SecretRef;
      deps.credentials(service, ref).setPassword(value);
      return ref;
    },
    async reveal(ref) {
      if (ref.startsWith('ss:')) {
        const row = deps.db.prepare('SELECT blob FROM secrets WHERE ref = ?').get(ref) as { blob: Buffer } | undefined;
        return row ? deps.encryptor.decryptString(row.blob) : null;
      }
      if (ref.startsWith('cm:')) return deps.credentials(service, ref).getPassword();
      return null;
    },
    async remove(ref) {
      if (ref.startsWith('ss:')) deps.db.prepare('DELETE FROM secrets WHERE ref = ?').run(ref);
      else if (ref.startsWith('cm:')) deps.credentials(service, ref).deletePassword();
    },
  };
}
