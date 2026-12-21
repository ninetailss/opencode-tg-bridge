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

/**
 * Превращает Markdown ответа модели в читаемый чистый текст для Telegram.
 * Бот отправляет сообщения без parse_mode, поэтому сырые ##, **, ` и таблицы выглядят мусором.
 * Содержимое код-блоков и инлайн-кода сохраняется как есть (без окружающих маркеров).
 */
export function plainFromMarkdown(input) {
  let s = String(input ?? '').replace(/\r\n?/g, '\n');
  if (!s.trim()) return '';

  // 1) Код-блоки → плейсхолдеры (защищаем их содержимое от чистки разметки)
  const codeBlocks = [];
  const holdCode = (_m, code) => {
    codeBlocks.push(String(code).replace(/\n+$/, ''));
    return `\u0000CODE${codeBlocks.length - 1}\u0000`;
  };
  s = s.replace(/```[^\n`]*\n?([\s\S]*?)```/g, holdCode);
  s = s.replace(/```[^\n`]*\n?([\s\S]*)$/g, holdCode);

  // 2) Инлайн-код → плейсхолдеры
  const inlineCode = [];
  s = s.replace(/`([^`\n]+)`/g, (_m, code) => {
    inlineCode.push(String(code));
    return `\u0000INL${inlineCode.length - 1}\u0000`;
  });

  // 3) Таблицы → читаемые списки с подписями колонок
  const lines = s.split('\n');
  const out = [];
  const isTableSep = (l) =>
    /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(l) ||
    /^\s*\|\s*:?-{3,}:?\s*\|?\s*$/.test(l);
  const splitRow = (l) => {
    let t = l.trim();
    if (t.startsWith('|')) t = t.slice(1);
    if (t.endsWith('|')) t = t.slice(0, -1);
    return t.split('|').map((c) => c.trim());
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const header = splitRow(line).map((h) => (/^:?-{3,}:?$/.test(h) ? '' : h));
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        const cells = splitRow(lines[i]);
        const nonEmpty = cells.filter((c) => c && !/^:?-{3,}:?$/.test(c));
        if (nonEmpty.length) {
          if (cells.length <= 2) {
            const parts = cells
              .map((val, c) => (val ? (header[c] ? `${header[c]}: ${val}` : val) : ''))
              .filter(Boolean);
            if (parts.length) out.push('• ' + parts.join(' — '));
          } else {
            const rest = [];
            for (let c = 1; c < cells.length; c++) {
              const val = cells[c];
              if (!val || /^:?-{3,}:?$/.test(val)) continue;
              rest.push('  ' + (header[c] ? header[c] + ': ' : '') + val);
            }
            out.push('• ' + (cells[0] || '') + (rest.length ? '\n' + rest.join('\n') : ''));
          }
        }
        i++;
      }
      i--;
      out.push('');
      continue;
    }
    out.push(line);
  }
  s = out.join('\n');

  // 4) Заголовки, разделители, цитаты, списки, чекбоксы
  s = s.replace(/^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/gm, '$1');
  s = s.replace(/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/gm, '');
  s = s.replace(/^\s{0,3}>\s?/gm, '');
  s = s.replace(/^(\s*)[-*+]\s+\[([ xX])\]\s+/gm, (_m, ind, ch) => `${ind}${ch.toLowerCase() === 'x' ? '✓' : '☐'} `);
  s = s.replace(/^(\s*)[-*+]\s+/gm, '$1• ');
  s = s.replace(/<br\s*\/?>/gi, '\n');

  // 5) Ссылки и картинки
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_m, alt, url) => (alt ? `${alt} (${url})` : url));
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, '$1 ($2)');

  // 6) Инлайн-выделение
  s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '$1');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '$1');
  s = s.replace(/__([^_\n]+)__/g, '$1');
  s = s.replace(/~~([^~\n]+)~~/g, '$1');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1$2');
  s = s.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, '$1$2');
  s = s.replace(/\*{2,}/g, '');

  // 7) Возвращаем код
  s = s.replace(/\u0000INL(\d+)\u0000/g, (_m, idx) => inlineCode[Number(idx)] ?? '');
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => {
    const code = codeBlocks[Number(idx)] ?? '';
    return code ? `\n${code}\n` : '';
  });

  // 8) Лишние пустые строки (хвостовые пробелы строк не трогаем — текст ответа сохраняем как есть)
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}
