// Runs Vitest with an upper-case drive letter in the working directory. On Windows, a shell opened in `d:\…` makes
// Vite resolve some modules as `D:/…` and others as `d:/…`, so two copies of the Vitest runner load and every
// `describe` fails with "Cannot read properties of undefined (reading 'config')".
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const cwd = process.cwd().replace(/^([a-z]):/, (_, d) => `${d.toUpperCase()}:`);
const require = createRequire(path.join(cwd, 'package.json'));
const bin = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
const r = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
process.exit(r.status ?? 1);
