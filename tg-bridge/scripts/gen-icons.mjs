// Генерация PNG-иконок PWA без внешних зависимостей (чистый Node: zlib + свой PNG-энкодер).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'icons');
fs.mkdirSync(outDir, { recursive: true });

// --- PNG ---
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- Растеризатор ---
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
function hex(c) {
  return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
}
function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}
function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h);
}

const cBgTop = hex('#172238');
const cBgBottom = hex('#090c13');
const cBlueTop = hex('#66a3ff');
const cBlueBottom = hex('#2563eb');
const cWhite = [255, 255, 255];

/** Возвращает RGBA для точки (x,y) в диапазоне 0..1. */
function sample(x, y) {
  // Фон: вертикальный градиент + лёгкое свечение сверху
  const t = clamp(y, 0, 1);
  let r = lerp(cBgTop[0], cBgBottom[0], t);
  let g = lerp(cBgTop[1], cBgBottom[1], t);
  let b = lerp(cBgTop[2], cBgBottom[2], t);
  const glow = Math.max(0, 1 - Math.hypot(x - 0.3, y - 0.12) / 0.8);
  r += 14 * glow * glow;
  g += 22 * glow * glow;
  b += 44 * glow * glow;

  // Внутренний синий скруглённый квадрат с градиентом
  const dRect = sdRoundRect(x, y, 0.5, 0.5, 0.34, 0.34, 0.16);
  if (dRect <= 0) {
    const tt = clamp((y - 0.16) / 0.68, 0, 1);
    const rb = lerp(cBlueTop[0], cBlueBottom[0], tt);
    const gb = lerp(cBlueTop[1], cBlueBottom[1], tt);
    const bb = lerp(cBlueTop[2], cBlueBottom[2], tt);
    r = rb;
    g = gb;
    b = bb;
    // блик сверху
    const shine = Math.max(0, 1 - Math.hypot(x - 0.42, y - 0.28) / 0.42);
    r += 28 * shine * shine;
    g += 28 * shine * shine;
    b += 20 * shine * shine;
    // рамка-подсветка по краю
    if (dRect > -0.008) {
      r = lerp(r, 220, 0.25);
      g = lerp(g, 235, 0.25);
      b = lerp(b, 255, 0.25);
    }
  }

  // Терминальный знак: ">" и "_"
  const thick = 0.058;
  const d1 = sdSegment(x, y, 0.33, 0.36, 0.46, 0.5) - thick / 2;
  const d2 = sdSegment(x, y, 0.46, 0.5, 0.33, 0.64) - thick / 2;
  const d3 = sdSegment(x, y, 0.54, 0.64, 0.72, 0.64) - thick / 2;
  if (Math.min(d1, d2, d3) <= 0) {
    r = cWhite[0];
    g = cWhite[1];
    b = cWhite[2];
  }
  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)];
}

function renderIcon(size, ss = 3) {
  const rgba = Buffer.alloc(size * size * 4);
  const inv = 1 / (size * ss);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const c = sample((px * ss + sx + 0.5) * inv, (py * ss + sy + 0.5) * inv);
          r += c[0];
          g += c[1];
          b += c[2];
        }
      }
      const n = ss * ss;
      const i = (py * size + px) * 4;
      rgba[i] = Math.round(r / n);
      rgba[i + 1] = Math.round(g / n);
      rgba[i + 2] = Math.round(b / n);
      rgba[i + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

const targets = [
  ['icon-512.png', 512, 3],
  ['icon-192.png', 192, 3],
  ['apple-touch-icon.png', 180, 3],
  ['favicon.png', 64, 3],
];
for (const [name, size, ss] of targets) {
  const png = renderIcon(size, ss);
  fs.writeFileSync(path.join(outDir, name), png);
  console.log(`${name}: ${size}x${size}, ${(png.length / 1024).toFixed(1)} КБ`);
}
