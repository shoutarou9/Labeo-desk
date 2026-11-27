import { Entry } from '@napi-rs/keyring';
import type { CredentialEntryFactory } from './secret-store';

/**
 * Windows Credential Manager generic credentials through `@napi-rs/keyring` (N-API, prebuilt, no rebuild for Electron).
 * DPAPI-protected and scoped to the Windows user by the OS.
 */
export const credentialManager: CredentialEntryFactory = (service, account) => {
  const e = new Entry(service, account);
  return {
    setPassword: (p) => e.setPassword(p),
    getPassword: () => { try { return e.getPassword() ?? null; } catch { return null; } },
    deletePassword: () => { try { return e.deletePassword(); } catch { return false; } },
  };
};
