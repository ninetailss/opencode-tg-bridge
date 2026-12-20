#!/usr/bin/env node
// Создаёт launcher/app.ico (PNG-in-ICO) из иконки приложения OpenCode Bridge.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  path.join(ROOT, 'payload', 'tg-bridge', 'public', 'icons', 'icon-192.png'),
  path.join(process.env.USERPROFILE || '', '.config', 'opencode', 'tg-bridge', 'public', 'icons', 'icon-192.png'),
];
const src = candidates.find((p) => fs.existsSync(p));
if (!src) {
  console.error('✖ Не найден icon-192.png для генерации app.ico');
  process.exit(1);
}
const png = fs.readFileSync(src);
const ico = Buffer.alloc(6 + 16);
ico.writeUInt16LE(0, 0);
ico.writeUInt16LE(1, 2);
ico.writeUInt16LE(1, 4);
const w = png.readUInt32BE(16);
const h = png.readUInt32BE(20);
ico.writeUInt8(w >= 256 ? 0 : w, 6); // width
ico.writeUInt8(h >= 256 ? 0 : h, 7); // height
ico.writeUInt8(0, 8);
ico.writeUInt8(0, 9);
ico.writeUInt16LE(1, 10);
ico.writeUInt16LE(32, 12);
ico.writeUInt32LE(png.length, 14);
ico.writeUInt32LE(22, 18);
const out = path.join(ROOT, 'launcher', 'app.ico');
fs.writeFileSync(out, Buffer.concat([ico, png]));
console.log('✔ launcher/app.ico создан (' + png.length + ' байт PNG из ' + path.basename(src) + ')');
