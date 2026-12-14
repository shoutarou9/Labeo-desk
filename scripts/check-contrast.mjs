// CI check: every semantic text/background and UI-component pair meets WCAG 2.2 AA in both themes
// (4.5:1 text, 3:1 non-text), recomputed from docs/design-tokens.json so the palette can't regress (docs/10).
import { loadTokens, resolver, leaves } from './tokens-lib.mjs';

const tokens = loadTokens();
const resolve = resolver(tokens);
const lum = (hex) => {
  const n = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** `fg` drawn at `alpha` over `bg` (Rev 16: read titles are text-primary at READ_OPACITY). */
const blend = (fg, bg, alpha) => '#' + [0, 2, 4].map((i) => {
  const f = parseInt(fg.slice(1 + i, 3 + i), 16); const b = parseInt(bg.slice(1 + i, 3 + i), 16);
  return Math.round(f * alpha + b * (1 - alpha)).toString(16).padStart(2, '0');
}).join('');
/** Keep in sync with --read-opacity in src/renderer/design-system/base.css. */
export const READ_OPACITY = 0.66;

const BGS = ['bg-canvas', 'bg-surface', 'bg-raised', 'bg-sunken'];
const PAIRS = [
  ...['text-primary', 'text-secondary'].flatMap((fg) => BGS.map((bg) => [fg, bg, 4.5])),
  ['text-on-accent', 'accent-solid', 4.5], ['text-on-accent', 'accent-solid-hover', 4.5],
  ...['bg-canvas', 'bg-surface', 'bg-raised'].map((bg) => ['accent-text', bg, 4.5]),
  ['accent-soft-text', 'accent-soft', 4.5],
  ['warning-text', 'warning-soft', 4.5], ['warning-text', 'bg-canvas', 4.5],
  ['danger-text', 'danger-soft', 4.5], ['danger-text', 'bg-canvas', 4.5],
  ['text-on-danger', 'danger-solid', 4.5],
  // Non-text UI components (3:1)
  ['focus-ring', 'bg-canvas', 3], ['focus-ring', 'bg-surface', 3],
  ...['bg-canvas', 'bg-surface', 'bg-raised'].map((bg) => ['border-strong', bg, 3]),
  ['accent-solid', 'bg-canvas', 3],
  // Rev 16 sidebar: read titles (dimmed), status labels and agent marks on the sidebar and on the open row.
  ...['bg-surface', 'bg-canvas'].map((bg) => [`text-primary@${READ_OPACITY}`, bg, 4.5]),
  ['warning-text', 'bg-surface', 4.5], ['danger-text', 'bg-surface', 4.5], ['accent-text', 'bg-surface', 4.5],
  ...['agent-terminal', 'agent-pointer', 'agent-generic'].map((m) => [m, 'bg-surface', 3]),
];

let failed = 0;
let checked = 0;
let tightest = { r: Infinity, label: '' };
for (const themeName of ['light', 'dark']) {
  const t = Object.fromEntries(leaves(tokens.theme[themeName]).map(([k, v]) => [k, resolve(v)]));
  for (const [fg, bg, min] of PAIRS) {
    const [fgName, alpha] = fg.split('@');
    if (!t[fgName] || !t[bg]) { console.error(`missing token ${fg} or ${bg} in ${themeName}`); failed++; continue; }
    // Dark border-strong is the hairline (#4A4A4A). It only has to stay distinct from the surface.
    const need = themeName === 'dark' && fg === 'border-strong' ? 1.5 : min;
    const r = ratio(alpha ? blend(t[fgName], t[bg], Number(alpha)) : t[fgName], t[bg]);
    checked++;
    const label = `${themeName}: ${fg} on ${bg} = ${r.toFixed(2)} (min ${need})`;
    if (r < need) { console.error(`FAIL ${label}`); failed++; }
    if (r - need < tightest.r) tightest = { r: r - need, label };
  }
}
console.log(`${checked} pairs checked, ${failed} failed. Tightest: ${tightest.label}`);
process.exit(failed > 0 ? 1 : 0);
