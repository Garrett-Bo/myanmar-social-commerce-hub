/**
 * Generate public/icons/icon-192.png and icon-512.png (27) with no new
 * dependency: a minimal PNG encoder (zlib + CRC32) drawing the amber
 * rounded-square + white "S" block mark. Run once and commit the PNGs:
 *   node scripts/generate-pwa-icons.mjs
 * (Muse's GitHub API push is UTF-8 text only, so binary PNGs cannot be
 * pushed from there; the SVG icons ship in the repo either way and the
 * manifest lists both.)
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// 5x7 block "S"
const S = [
  '01110', '10001', '10000', '01110', '00001', '10001', '01110',
];
function render(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const amber = [0xd9, 0x77, 0x06, 255];
  const white = [255, 255, 255, 255];
  const clear = [0, 0, 0, 0];
  const radius = size * 0.1875;
  const cell = size * 0.09;
  const glyphW = cell * 5; const glyphH = cell * 7;
  const gx = (size - glyphW) / 2; const gy = (size - glyphH) / 2;
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const dx = Math.max(radius - x, x - (size - radius), 0);
      const dy = Math.max(radius - y, y - (size - radius), 0);
      let px = dx * dx + dy * dy > radius * radius ? clear : amber;
      const col = Math.floor((x - gx) / cell);
      const line = Math.floor((y - gy) / cell);
      if (col >= 0 && col < 5 && line >= 0 && line < 7 && S[line][col] === '1') px = white;
      raw.set(px, row + 1 + x * 4);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(outDir, { recursive: true });
for (const size of [192, 512]) {
  const file = join(outDir, `icon-${size}.png`);
  writeFileSync(file, render(size));
  console.log(`wrote ${file}`);
}
