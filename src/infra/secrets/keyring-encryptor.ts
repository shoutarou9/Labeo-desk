// AES-256-GCM key kept in Windows Credential Manager. Unavailable means refuse to store, never store plaintext.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { credentialManager } from './credential-manager';
import type { CredentialEntryFactory, Encryptor } from './secret-store';

const SERVICE = 'Labeo-Tauri';
const ACCOUNT = 'data-key';

function loadKey(credentials: CredentialEntryFactory): Buffer | null {
  try {
    const entry = credentials(SERVICE, ACCOUNT);
    const existing = entry.getPassword();
    if (existing) {
      const key = Buffer.from(existing, 'base64');
      return key.length === 32 ? key : null;
    }
    const key = randomBytes(32);
    entry.setPassword(key.toString('base64'));
    return key;
  } catch {
    return null;
  }
}

/** Encryptor for the Tauri sidecar. The key name is not the Electron app's. */
export function createKeyringEncryptor(credentials: CredentialEntryFactory = credentialManager): Encryptor {
  const key = loadKey(credentials);
  return {
    isEncryptionAvailable: () => key !== null,
    encryptString(plain) {
      if (!key) throw new Error('encryption is not available');
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), body]);
    },
    decryptString(blob) {
      if (!key) throw new Error('encryption is not available');
      const nonce = blob.subarray(0, 12);
      const tag = blob.subarray(12, 28);
      const body = blob.subarray(28);
      const decipher = createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
    },
  };
}
