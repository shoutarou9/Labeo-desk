// The sidebar row's right slot, checked in the stylesheet the app ships (a DOM test cannot evaluate :hover).
// At rest: time + status dot. On hover / focus-within / open menu: the "..." in the same slot. Never both.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = fs.readFileSync(path.resolve(__dirname, '../src/renderer/design-system/base.css'), 'utf8').replace(/\s+/g, ' ');

describe('sidebar row right slot (CSS)', () => {
  it('hover / focus-within / open menu hide the time slot and show the "..."; nothing else paints over the time', () => {
    expect(css).toContain('.task-row:is(:hover, :focus-within, .menu-open) .row-right { opacity: 0; }');
    expect(css).toMatch(/\.row-actions \{[^}]*opacity: 0; visibility: hidden;/);
    expect(css).toContain('.task-row:is(:hover, :focus-within, .menu-open) .row-actions { opacity: 1; visibility: visible;');
    expect(css).not.toMatch(/\.row-actions \{[^}]*background/);
  });

  it('one fixed right slot (min width, right-aligned) so the title never shifts; a short fade, none with reduced motion', () => {
    expect(css).toMatch(/\.row-right \{[^}]*flex: none; min-width: var\(--row-right-w\);[^}]*justify-content: flex-end;[^}]*transition: opacity 120ms/);
    expect(css).toMatch(/\.row-actions \{[^}]*width: var\(--row-right-w\);[^}]*justify-content: flex-end;/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.row-right, \.row-actions[^}]*transition: none; \}/);
  });
});
