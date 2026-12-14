// Generates the app icon files from build/labeo-icon-source.png (1024 px, transparent rounded corners):
//   build/icon.ico                        16–256 px, Windows exe / installer / uninstaller (electron-builder.yml)
//   build/icon.png                        256 px, window + taskbar icon and tray icon (src/main/index.ts)
//   src/renderer/assets/icon/labeo-icon.png  64 px, the in-app logo in the title bar (AppMark)
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const SOURCE = path.join(root, 'build/labeo-icon-source.png');
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const source = await loadImage(SOURCE);

// Downscale in halving steps so small sizes stay sharp instead of aliasing; alpha (the rounded corners) is kept.
function render(size) {
  let img = source;
  let w = source.width;
  while (w / 2 >= size * 2) {
    w = Math.round(w / 2);
    const c = createCanvas(w, w);
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, w, w);
    img = c;
  }
  const c = createCanvas(size, size);
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, size, size);
  return c.toBuffer('image/png');
}

// ICO with PNG-compressed entries (supported since Windows Vista).
const pngs = ICO_SIZES.map(render);
const header = Buffer.alloc(6 + 16 * pngs.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(pngs.length, 4);
let offset = header.length;
pngs.forEach((png, i) => {
  const e = 6 + 16 * i;
  const sz = ICO_SIZES[i] >= 256 ? 0 : ICO_SIZES[i];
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
writeFileSync(path.join(root, 'build/icon.png'), pngs[ICO_SIZES.indexOf(256)]);
const uiDir = path.join(root, 'src/renderer/assets/icon');
mkdirSync(uiDir, { recursive: true });
writeFileSync(path.join(uiDir, 'labeo-icon.png'), pngs[ICO_SIZES.indexOf(64)]);
console.log('build/icon.ico', ICO_SIZES.join(','), '· build/icon.png 256 · src/renderer/assets/icon/labeo-icon.png 64');
