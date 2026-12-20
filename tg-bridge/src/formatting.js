// Форматирование текста и размеров для Telegram.

export function humanSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '?';
  if (n < 1024) return `${Math.round(n)} Б`;
  const units = ['КБ', 'МБ', 'ГБ', 'ТБ'];
  let value = n;
  let idx = -1;
  do {
    value /= 1024;
    idx++;
  } while (value >= 1024 && idx < units.length - 1);
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[idx]}`;
}

export function truncate(text, max) {
  const s = String(text ?? '');
  if (max <= 0) return '';
  if (s.length <= max) return s;
  if (max === 1) return '…';
  return s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

export function oneLine(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Аккуратно режет длинный текст на части не длиннее maxLen.
 * Старается резать по переводу строки, затем по пробелу; не разрывает суррогатные пары.
 */
export function splitMessage(text, maxLen = 4000) {
  const input = String(text ?? '');
  if (!input) return [];
  if (input.length <= maxLen) return [input];
  const chunks = [];
  let rest = input;
  while (rest.length > maxLen) {
    const window = rest.slice(0, maxLen);
    const minBreak = Math.floor(maxLen * 0.4);
    let cut = -1;
    const nl = window.lastIndexOf('\n');
    if (nl >= minBreak) {
      cut = nl + 1; // перевод строки остаётся в конце текущего куска
    } else {
      const sp = window.lastIndexOf(' ');
      if (sp >= minBreak) cut = sp + 1;
    }
    if (cut <= 0) {
      cut = maxLen;
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1; // не разрываем суррогатную пару
      if (cut <= 0) cut = maxLen;
    }
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.length) chunks.push(rest);
  return chunks;
}

export function relativeTime(ms, now = Date.now()) {
  const t = Number(ms);
  if (!Number.isFinite(t) || t <= 0) return '—';
  const diff = Math.max(0, now - t);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'только что';
  if (min < 60) return `${min} мин назад`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} ч назад`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} дн назад`;
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`;
}

export function formatDateTime(ms) {
  const d = new Date(Number(ms) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function formatDuration(ms) {
  const sec = Math.max(0, Math.floor(Number(ms) / 1000));
  if (sec < 60) return `${sec} с`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} мин ${sec % 60} с`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} ч ${min % 60} мин`;
  return `${Math.floor(hours / 24)} дн ${hours % 24} ч`;
}
