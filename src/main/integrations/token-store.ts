// One encrypted token per integration, in userData. Electron safeStorage only: if encryption is unavailable, refuse.
import fs from 'node:fs';
import path from 'node:path';
import type { Encryptor } from '../../infra/secrets/secret-store';

export class StorageUnavailableError extends Error {
  constructor() { super('safeStorage encryption is not available; refusing to store the token'); }
}

export interface TokenStore {
  save(token: string): void;
  /** Main-process use only. Never send the result over IPC, log it or put it in agent context. */
  load(): string | null;
  has(): boolean;
  remove(): void;
}

export function createTokenStore(dir: string, name: string, encryptor: Encryptor): TokenStore {
  const file = path.join(dir, `${name}.token`);
  return {
    save(token) {
      if (!encryptor.isEncryptionAvailable()) throw new StorageUnavailableError();
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, encryptor.encryptString(token), { mode: 0o600 });
      fs.renameSync(tmp, file);
    },
    load() {
      if (!fs.existsSync(file) || !encryptor.isEncryptionAvailable()) return null;
      try { return encryptor.decryptString(fs.readFileSync(file)); } catch { return null; }
    },
    has: () => fs.existsSync(file),
    remove() { fs.rmSync(file, { force: true }); fs.rmSync(`${file}.tmp`, { force: true }); },
  };
}
