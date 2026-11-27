import path from 'node:path';

/** Source paths of the Cursor worker and the fake SDK, for the unpackaged E2E build's zero-cost agents (M6). */
export function cursorDevPaths(appRoot: string): { readonly worker: string; readonly fakeSdk: string } {
  const dir = path.join(appRoot, 'src', 'adapters', 'cursor-cli');
  return { worker: path.join(dir, 'worker.ts'), fakeSdk: path.join(dir, 'fake-sdk.fixture.ts') };
}
