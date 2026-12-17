// Stages the sidecar's production node_modules for the installer, and checks that a release tag
// matches package.json, tauri.conf.json, and src-tauri/Cargo.toml.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function readVersions(dir) {
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
  const tauri = JSON.parse(readFileSync(path.join(dir, 'src-tauri', 'tauri.conf.json'), 'utf8')).version;
  const cargoText = readFileSync(path.join(dir, 'src-tauri', 'Cargo.toml'), 'utf8');
  const section = /\[package\][\s\S]*?(?=\n\[|$)/.exec(cargoText)?.[0] ?? '';
  const cargo = /^version = "([^"]+)"/m.exec(section)?.[1] ?? '';
  return { pkg, tauri, cargo };
}

export function versionsMatch(v) {
  return Boolean(v.pkg) && v.pkg === v.tauri && v.pkg === v.cargo;
}

/** `v0.1.9` or `0.1.9` → `0.1.9`. */
export function tagVersion(tag) {
  return String(tag).replace(/^v/, '');
}

export function versionsMatchTag(v, tag) {
  return versionsMatch(v) && v.pkg === tagVersion(tag);
}

export function fitsWindows(pkg) {
  const os = pkg?.os;
  return !Array.isArray(os) || os.length === 0 || os.includes('win32');
}

/** Drops other operating systems. Windows arm64 and x64 both stay. */
export function keepPackagedFile(rel) {
  const parts = rel.split(/[/\\]/);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (part === 'prebuilds') {
      const next = parts[i + 1];
      if (next && !next.startsWith('win32')) return false;
    }
    if (/(^|-)(darwin|linux|linuxmusl|android|freebsd|openbsd|netbsd|sunos)(-|$)/.test(part) && !part.includes('win32')) return false;
  }
  return true;
}

function findPkg(packages, name) {
  const direct = `node_modules/${name}`;
  if (packages[direct]) return direct;
  const suffix = `/node_modules/${name}`;
  return Object.keys(packages).find((k) => k.endsWith(suffix)) ?? null;
}

/** Production dependency folders, including peers and Windows-only optional packages. */
export function productionPackages(packages, rootDeps) {
  const out = [];
  const seen = new Set();
  const queue = rootDeps.map((name) => ({ name, optional: false }));
  while (queue.length) {
    const item = queue.pop();
    const key = findPkg(packages, item.name);
    if (!key) {
      if (item.optional) continue;
      throw new Error(`missing production dependency ${item.name}`);
    }
    if (seen.has(key)) continue;
    seen.add(key);
    const pkg = packages[key];
    if (!fitsWindows(pkg)) continue;
    out.push(key);
    queue.push(
      ...Object.keys(pkg.dependencies ?? {}).map((name) => ({ name, optional: false })),
      ...Object.keys(pkg.optionalDependencies ?? {}).map((name) => ({ name, optional: true })),
      ...Object.keys(pkg.peerDependencies ?? {}).map((name) => ({ name, optional: pkg.peerDependenciesMeta?.[name]?.optional === true })),
    );
  }
  return out;
}

export function stageSidecarDeps(dir) {
  const lock = JSON.parse(readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
  const rootPkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const keys = productionPackages(lock.packages, Object.keys(rootPkg.dependencies ?? {}));
  const destRoot = path.join(dir, 'build', 'sidecar-deps');
  rmSync(destRoot, { recursive: true, force: true });
  mkdirSync(destRoot, { recursive: true });
  writeFileSync(path.join(destRoot, 'package.json'), `${JSON.stringify({ name: 'labeo', private: true, type: 'module' })}\n`);
  for (const key of keys) {
    const src = path.join(dir, key);
    const pkg = lock.packages[key];
    if (!existsSync(src)) {
      if (pkg?.optional) continue;
      throw new Error(`missing ${key}`);
    }
    cpSync(src, path.join(destRoot, key), {
      recursive: true,
      dereference: true,
      filter: (source) => keepPackagedFile(path.relative(src, source)),
    });
  }
  return destRoot;
}

function main() {
  const check = process.argv.indexOf('--check');
  if (check !== -1) {
    const tag = process.argv[check + 1] ?? '';
    const versions = readVersions(root);
    if (!versionsMatchTag(versions, tag)) {
      console.error(`version mismatch: tag ${tag}, package.json ${versions.pkg}, tauri.conf.json ${versions.tauri}, Cargo.toml ${versions.cargo}`);
      process.exit(1);
    }
    return;
  }
  const dest = stageSidecarDeps(root);
  console.log(`staged ${dest}`);
}

const invoked = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (invoked) main();
