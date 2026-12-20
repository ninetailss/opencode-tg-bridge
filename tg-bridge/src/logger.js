// Простой надёжный файловый логгер с ротацией и редакцией секретов.
// Все ошибки и события моста пишутся в ~/.config/opencode/tg-bridge/bridge.log
import fs from 'node:fs';

const MAX_LOG_SIZE = 5 * 1024 * 1024; // 5 МБ
let logFilePath = null;
let secretsProvider = () => [];
let maxMetaLength = 4000;

export function initLogger(filePath, getSecrets) {
  logFilePath = filePath;
  secretsProvider = typeof getSecrets === 'function' ? getSecrets : () => [];
  rotateIfNeeded();
}

function rotateIfNeeded() {
  if (!logFilePath) return;
  try {
    const st = fs.statSync(logFilePath);
    if (st.size > MAX_LOG_SIZE) {
      const old = logFilePath + '.1';
      try {
        fs.rmSync(old, { force: true });
      } catch {}
      fs.renameSync(logFilePath, old);
    }
  } catch {}
}

function redact(text) {
  let out = String(text);
  let secrets = [];
  try {
    secrets = secretsProvider() || [];
  } catch {}
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      out = out.split(secret).join('***');
    }
  }
  return out;
}

function formatMeta(meta) {
  if (meta === undefined) return '';
  if (meta === null) return ' null';
  if (meta instanceof Error) {
    return ' ' + (meta.stack || `${meta.name}: ${meta.message}`);
  }
  if (typeof meta === 'string') return ' ' + meta;
  try {
    const json = JSON.stringify(meta);
    return ' ' + (json && json.length > maxMetaLength ? json.slice(0, maxMetaLength) + '…' : json);
  } catch {
    return ' ' + String(meta);
  }
}

export function log(level, message, meta) {
  const line = `${new Date().toISOString()} [${String(level).toUpperCase()}] ${redact(message)}${redact(formatMeta(meta))}`;
  try {
    if (logFilePath) {
      rotateIfNeeded();
      fs.appendFileSync(logFilePath, line + '\n', 'utf8');
    }
  } catch {
    // Логгер никогда не должен ронять процесс
  }
  if (process.env.TG_BRIDGE_QUIET !== '1') {
    try {
      if (level === 'ERROR' || level === 'WARN') console.error(line);
      else console.log(line);
    } catch {}
  }
}

export const logInfo = (message, meta) => log('INFO', message, meta);
export const logWarn = (message, meta) => log('WARN', message, meta);
export const logError = (message, meta) => log('ERROR', message, meta);
export const logDebug = (message, meta) => {
  if (process.env.TG_BRIDGE_DEBUG === '1') log('DEBUG', message, meta);
};
