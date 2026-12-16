// Tauri only. Refs are minted here, the same way as createSecretStore. Values travel on the protocol line and nowhere else.
import { randomUUID } from 'node:crypto';
import type { SecretStore } from '../core/types/ports';
import type { SecretRef } from '../core/types/primitives';

export type SecretReply = { ok: boolean; value: string | null };

export function createRustSecretStore(ask: (body: Record<string, unknown>) => Promise<SecretReply>): SecretStore {
  return {
    async put(label, value, backing) {
      const ref = `${backing === 'safe-storage' ? 'ss' : 'cm'}:${randomUUID()}` as SecretRef;
      const reply = await ask({ secret: 'put', ref, label, value, createdAt: new Date().toISOString() });
      if (!reply.ok) {
        throw new Error(backing === 'safe-storage'
          ? 'safeStorage encryption is not available; refusing to store the secret'
          : 'failed to store the secret');
      }
      return ref;
    },
    async reveal(ref) {
      const reply = await ask({ secret: 'reveal', ref });
      return typeof reply.value === 'string' ? reply.value : null;
    },
    async remove(ref) {
      const reply = await ask({ secret: 'remove', ref });
      if (!reply.ok) throw new Error('failed to remove the secret');
    },
  };
}
