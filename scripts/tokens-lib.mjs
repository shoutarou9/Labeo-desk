// Shared helpers for the design-token scripts: load docs/design-tokens.json and resolve "{a.b.c}" references.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const loadTokens = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'design-tokens.json'), 'utf8'));

export function resolver(tokens) {
  const lookup = (ref) => {
    let node = tokens;
    for (const k of ref.split('.')) { node = node?.[k]; if (node === undefined) throw new Error(`unknown token reference {${ref}}`); }
    return resolve(node.$value ?? node);
  };
  const resolve = (v) => {
    if (typeof v === 'string') { const m = /^\{([^}]+)\}$/.exec(v); return m ? lookup(m[1]) : v; }
    if (Array.isArray(v)) return v.map(resolve);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x)]));
    return v;
  };
  return resolve;
}

/** Leaf tokens of a group: [name, $value] pairs, skipping $-prefixed metadata. */
export const leaves = (group) => Object.entries(group).filter(([k, v]) => !k.startsWith('$') && v && typeof v === 'object' && '$value' in v).map(([k, v]) => [k, v.$value]);
