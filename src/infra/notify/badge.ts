// Taskbar overlay and tray bitmaps (M7), drawn in code: no image assets (the app icon is a release gate, M1-5).
// Returns raw BGRA pixels for Electron's nativeImage.createFromBitmap.

// 3×5 digits, one row per string ('#' = on).
const DIGITS: Record<string, readonly string[]> = {
  '0': ['###', '#.#', '#.#', '#.#', '###'], '1': ['.#.', '##.', '.#.', '.#.', '###'], '2': ['###', '..#', '###', '#..', '###'],
  '3': ['###', '..#', '###', '..#', '###'], '4': ['#.#', '#.#', '###', '..#', '..#'], '5': ['###', '#..', '###', '..#', '###'],
  '6': ['###', '#..', '###', '#.#', '###'], '7': ['###', '..#', '.#.', '.#.', '.#.'], '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '###'], '+': ['...', '.#.', '###', '.#.', '...'], L: ['#..', '#..', '#..', '#..', '###'],
};

type Rgb = readonly [number, number, number];
export const BRAND: Rgb = [0x0d, 0x85, 0x47]; // color.green.600, the accent (docs/design-tokens.json)
export const ATTENTION: Rgb = [0x93, 0x37, 0x0d]; // color.status.warning-700: "needs you" (white text on it)

/** A filled circle with up to two glyphs in white, `size`×`size`, BGRA. */
export function drawBadge(text: string, size: number, color: Rgb): Buffer {
  const buf = Buffer.alloc(size * size * 4);
  const r = size / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = x + 0.5 - r; const dy = y + 0.5 - r;
    const d = Math.sqrt(dx * dx + dy * dy);
    const a = Math.max(0, Math.min(1, r - d)); // anti-aliased edge
    const i = (y * size + x) * 4;
    buf[i] = color[2]; buf[i + 1] = color[1]; buf[i + 2] = color[0]; buf[i + 3] = Math.round(a * 255);
  }
  const glyphs = [...text].slice(0, 2).map((c) => DIGITS[c] ?? DIGITS['+']!);
  const scale = Math.max(1, Math.floor(size / (glyphs.length === 1 ? 8 : 10)));
  const w = glyphs.length * 3 * scale + (glyphs.length - 1) * scale;
  const h = 5 * scale;
  const ox = Math.round((size - w) / 2); const oy = Math.round((size - h) / 2);
  glyphs.forEach((g, gi) => g.forEach((row, ry) => [...row].forEach((c, rx) => {
    if (c !== '#') return;
    for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) {
      const x = ox + gi * 4 * scale + rx * scale + sx; const y = oy + ry * scale + sy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const i = (y * size + x) * 4;
      buf[i] = 255; buf[i + 1] = 255; buf[i + 2] = 255; buf[i + 3] = 255;
    }
  })));
  return buf;
}

/** The overlay text for a count: 1–9, then "9+". */
export const badgeText = (n: number) => (n > 9 ? '9+' : String(n));
