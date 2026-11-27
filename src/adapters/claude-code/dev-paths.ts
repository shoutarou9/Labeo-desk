import path from 'node:path';

/** Source path of the Claude replay CLI, for the unpackaged E2E build's zero-cost agents (M6). */
export function claudeReplayPath(appRoot: string): string { return path.join(appRoot, 'src', 'adapters', 'claude-code', 'replay-cli.fixture.ts'); }
