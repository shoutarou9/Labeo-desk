// docs/04 rule 7: product code outside src/adapters/ does not name an agent id.
// Tests may: they build fixtures. A test file is `*.test.ts`, `*.test.tsx`, or `*.test-util.ts`.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './tokens-lib.mjs';

const IDS = ['claude-code', 'codex-cli', 'cursor-cli', 'grok-api'];
const literal = new RegExp(`['"\`](${IDS.join('|')})['"\`]`);
const hits = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (path.relative(ROOT, p) !== path.join('src', 'adapters')) walk(p); continue; }
    if (!/\.(ts|tsx)$/.test(e.name) || /\.test(-util)?\.tsx?$/.test(e.name)) continue;
    fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => { if (/^\s*(\*|\/\/|\/\*)/.test(line)) return; if (literal.test(line)) hits.push(`${path.relative(ROOT, p)}:${i + 1}: ${line.trim()}`); });
  }
};
walk(path.join(ROOT, 'src'));
if (hits.length) { console.error(`Agent id literals outside src/adapters/ (docs/04 rule 7):\n${hits.join('\n')}`); process.exit(1); }
console.log('no agent id literals outside src/adapters/');
