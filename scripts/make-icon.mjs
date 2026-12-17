// Packs the logo kit's PNGs into assets/review-hub.ico (16-256 px), the icon stamped into the exe.
//   node scripts/make-icon.mjs <path to tasklist-logo-kit/png>
// The output is committed; rerun only when the logo changes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = process.argv[2];
if (!source) {
  console.error('Usage: node scripts/make-icon.mjs <folder with tasklist-icon-dark-<size>.png>');
  process.exit(1);
}
const sizes = [16, 32, 48, 64, 128, 256];
const images = sizes.map((size) => fs.readFileSync(path.join(source, `tasklist-icon-dark-${size}.png`)));

const header = Buffer.alloc(6);
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(sizes.length, 4);
let offset = header.length + 16 * sizes.length;
const directory = sizes.map((size, i) => {
  const entry = Buffer.alloc(16);
  entry[0] = size === 256 ? 0 : size; // 0 means 256
  entry[1] = size === 256 ? 0 : size;
  entry.writeUInt16LE(1, 4); // colour planes
  entry.writeUInt16LE(32, 6); // bits per pixel
  entry.writeUInt32LE(images[i].length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += images[i].length;
  return entry;
});

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'review-hub.ico');
fs.writeFileSync(out, Buffer.concat([header, ...directory, ...images]));
console.log(`Wrote ${out} (${sizes.join(', ')} px)`);
