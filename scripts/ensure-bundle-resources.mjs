// tauri-build refuses to compile unless every bundled resource path exists.
// Debug runs from the repo; these files only have to be present. bundle:stage replaces the dependency tree.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSupervisor } from './build-supervisor.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const deps = path.join(root, 'build', 'sidecar-deps');
mkdirSync(path.join(deps, 'node_modules'), { recursive: true });
const manifest = path.join(deps, 'package.json');
if (!existsSync(manifest)) {
  writeFileSync(manifest, `${JSON.stringify({ name: 'labeo', private: true, type: 'module' })}\n`);
}
if (!existsSync(path.join(root, 'build', 'icon.ico'))) {
  console.error('build/icon.ico is missing. Run npm run icon.');
  process.exit(1);
}
if (!existsSync(path.join(root, 'build', 'bin', 'labeo-supervisor.exe'))) buildSupervisor();
if (!existsSync(path.join(root, 'out', 'sidecar', 'index.js'))) {
  console.error('out/sidecar is missing. Run npm run sidecar:build.');
  process.exit(1);
}
