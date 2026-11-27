// Paths tests need to start the Cursor worker (the TypeScript source, run with tsx) and the fake SDK. Test code only.
import path from 'node:path';

const HERE = path.join(process.cwd(), 'src', 'adapters', 'cursor-cli');
export const CURSOR_WORKER = path.join(HERE, 'worker.ts');
export const CURSOR_FAKE_SDK = path.join(HERE, 'fake-sdk.fixture.ts');
