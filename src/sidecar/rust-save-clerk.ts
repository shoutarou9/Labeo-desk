// Tauri only. One line out, one reply back, the same way as the secret store. Node does not save if this fails.
import { StaleSave, type RecordedChange, type SaveClerk } from '../core/types/ports';

export function createRustSaveClerk(ask: (changes: readonly RecordedChange[]) => Promise<'ok' | 'stale' | 'fail'>): SaveClerk {
  return {
    async save(changes) {
      const saved = await ask(changes);
      if (saved === 'stale') throw new StaleSave();
      if (saved !== 'ok') throw new Error('failed to save');
    },
  };
}
