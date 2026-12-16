// Tauri only. One line out, one reply back, the same way as the secret store. Node does not save if this fails.
import type { RecordedChange, SaveClerk } from '../core/types/ports';

export function createRustSaveClerk(ask: (changes: readonly RecordedChange[]) => Promise<boolean>): SaveClerk {
  return {
    async save(changes) {
      if (!(await ask(changes))) throw new Error('failed to save');
    },
  };
}
