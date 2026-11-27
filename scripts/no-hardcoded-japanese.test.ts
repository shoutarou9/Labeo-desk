// Guard: UI text lives in src/shared/copy/catalogue.ts (en + ja) and is rendered through t(), so every screen follows
// the UI language. A Japanese string hard-coded in the renderer or the main process (menus, dialogs, notifications)
// would show Japanese in an English UI. Tests and test utilities are allowed: they hold sample user content.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOTS = ['src/renderer', 'src/main'];
const JAPANESE = /[　-〿぀-ヿㇰ-ㇿ㐀-䶿一-鿿ｦ-ﾟ]/u;
const ALLOW = [/\.test\.tsx?$/, /\.test-util\.tsx?$/, /[\\/]__fixtures__[\\/]/];

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name) && !ALLOW.some((re) => re.test(p))) out.push(p);
  }
  return out;
}

describe('UI copy goes through the catalogue', () => {
  it('no hard-coded Japanese text in renderer or main source outside catalogue.ts', () => {
    const hits: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(path.resolve(root))) {
        fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
          // Comment lines are not shown to anyone (e.g. a note about the "。" chunk filter).
          if (/^\s*(\*|\/\/|\/\*)/.test(line)) return;
          if (JAPANESE.test(line)) hits.push(`${path.relative(process.cwd(), file)}:${i + 1}: ${line.trim()}`);
        });
      }
    }
    expect(hits, 'Move these strings into src/shared/copy/catalogue.ts (en + ja) and render them with t()').toEqual([]);
  });

  it('the guard catches Japanese text', () => {
    expect(JAPANESE.test("label: '既定の説明'")).toBe(true);
    expect(JAPANESE.test("label: 'Default description'")).toBe(false);
  });
});
