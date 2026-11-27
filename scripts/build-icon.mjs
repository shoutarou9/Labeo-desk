// Generates build/icon.ico (16–256 px) from the Labeo lightbulb avatar: green bulb on a dark rounded square.
// The bulb shape is read from src/renderer/assets/avatar/labeo.json so the icon follows the character.
import { createCanvas, Path2D } from '@napi-rs/canvas';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const avatar = JSON.parse(readFileSync(path.join(root, 'src/renderer/assets/avatar/labeo.json'), 'utf8'));
const SIZES = [16, 24, 32, 48, 64, 128, 256];
const BG = '#14181f';
const BULB = '#3ecf6e';

function render(size) {
  const c = createCanvas(size, size);
  const g = c.getContext('2d');
  const s = size / 100; // avatar viewBox is 100x100
  const r = 18 * s;
  g.fillStyle = BG;
  g.beginPath();
  g.roundRect(0, 0, size, size, r);
  g.fill();
  g.save();
  // Bulb spans y 8..88; centre it and fill the tile with a little margin.
  g.translate(size / 2, size / 2);
  g.scale(s * 1.08, s * 1.08);
  g.translate(-50, -48);
  g.fillStyle = BULB;
  g.fill(new Path2D(avatar.body.path));
  if (size >= 24) {
    const { x, y, spacing, scale } = avatar.eyes;
    g.fillStyle = BG;
    for (const dx of [-spacing / 2, spacing / 2]) {
      g.beginPath();
      g.ellipse(x + dx, y, 3.2 * scale, 4.6 * scale, 0, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.restore();
  return c.toBuffer('image/png');
}

// ICO with PNG-compressed entries (supported since Windows Vista).
const pngs = SIZES.map(render);
const header = Buffer.alloc(6 + 16 * pngs.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(pngs.length, 4);
let offset = header.length;
pngs.forEach((png, i) => {
  const e = 6 + 16 * i;
  const sz = SIZES[i] >= 256 ? 0 : SIZES[i];
  header.writeUInt8(sz, e);
  header.writeUInt8(sz, e + 1);
  header.writeUInt16LE(1, e + 4);
  header.writeUInt16LE(32, e + 6);
  header.writeUInt32LE(png.length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += png.length;
});
mkdirSync(path.join(root, 'build'), { recursive: true });
writeFileSync(path.join(root, 'build/icon.ico'), Buffer.concat([header, ...pngs]));
writeFileSync(path.join(root, 'build/icon.png'), pngs[pngs.length - 1]);
console.log('build/icon.ico', SIZES.join(','));
