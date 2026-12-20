// Генерация QR-кода (SVG) средствами qrcode-generator (MIT), без внешних запросов.
import qrcode from '../vendor/qrcode.mjs';

const cache = new Map();

export function makeQrSvg(text) {
  const value = String(text || '').trim();
  if (!value) return '';
  if (cache.has(value)) return cache.get(value);
  try {
    const qr = qrcode(0, 'M');
    qr.addData(value);
    qr.make();
    const svg = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    if (cache.size > 64) cache.clear();
    cache.set(value, svg);
    return svg;
  } catch {
    return '';
  }
}
