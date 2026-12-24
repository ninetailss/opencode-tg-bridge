// Конфигурация моста: пути, .env, значения по умолчанию.
// .env читается через dotenv.parse() при каждом reload, чтобы изменения применялись без перезапуска.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const BASE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENV_PATH = path.join(BASE_DIR, '.env');
export const ENV_EXAMPLE_PATH = path.join(BASE_DIR, '.env.example');
export const LOG_PATH = path.join(BASE_DIR, 'bridge.log');
export const PID_PATH = path.join(BASE_DIR, 'tg-bridge.pid');
export const STATE_PATH = path.join(BASE_DIR, 'state.json');
export const BACKUPS_DIR = process.env.TG_BRIDGE_BACKUPS_DIR
  ? path.resolve(process.env.TG_BRIDGE_BACKUPS_DIR)
  : path.join(BASE_DIR, 'backups');
export const PUBLIC_DIR = path.join(BASE_DIR, 'public');
export const ENTRY_PATH = path.join(BASE_DIR, 'src', 'index.js');

export const APP_VERSION = '1.1.0';

export const ENV_KEYS = [
  'TELEGRAM_BOT_TOKEN',
  'ALLOWED_USER_ID',
  'OPENCODE_URL',
  'WEBAPP_PORT',
  'WEBAPP_ACCESS_KEY',
  'WEBAPP_PUBLIC_URL',
  'OPENCODE_PASSWORD',
  'WEBAPP_HOST',
  'TELEGRAM_API_IP',
  'TELEGRAM_PROXY_URL',
];

const DEFAULTS = {
  TELEGRAM_BOT_TOKEN: '',
  ALLOWED_USER_ID: '',
  OPENCODE_URL: 'http://127.0.0.1:4096',
  WEBAPP_PORT: '4097',
  WEBAPP_ACCESS_KEY: '',
  WEBAPP_PUBLIC_URL: '',
  OPENCODE_PASSWORD: '',
  WEBAPP_HOST: '127.0.0.1',
  TELEGRAM_API_IP: '',
  TELEGRAM_PROXY_URL: '',
};

export function generateAccessKey() {
  return crypto.randomBytes(16).toString('hex'); // 32 hex-символа
}

/**
 * Гарантирует наличие .env и непустого WEBAPP_ACCESS_KEY.
 * При первом создании генерирует случайный 32-символьный hex-ключ.
 */
export function ensureEnvFile() {
  fs.mkdirSync(BASE_DIR, { recursive: true });
  if (!fs.existsSync(ENV_PATH)) {
    const content =
      'TELEGRAM_BOT_TOKEN=\n' +
      'ALLOWED_USER_ID=\n' +
      'OPENCODE_URL=http://127.0.0.1:4096\n' +
      'WEBAPP_PORT=4097\n' +
      `WEBAPP_ACCESS_KEY=${generateAccessKey()}\n` +
      'WEBAPP_PUBLIC_URL=\n';
    fs.writeFileSync(ENV_PATH, content, { encoding: 'utf8', mode: 0o600 });
  }
  const raw = fs.readFileSync(ENV_PATH, 'utf8');
  const parsed = dotenv.parse(raw);
  if (!parsed.WEBAPP_ACCESS_KEY || !String(parsed.WEBAPP_ACCESS_KEY).trim()) {
    const key = generateAccessKey();
    let next;
    if (/^\s*WEBAPP_ACCESS_KEY\s*=.*$/m.test(raw)) {
      next = raw.replace(/^\s*WEBAPP_ACCESS_KEY\s*=.*$/m, `WEBAPP_ACCESS_KEY=${key}`);
    } else {
      next = raw.replace(/\s*$/, '\n') + `WEBAPP_ACCESS_KEY=${key}\n`;
    }
    fs.writeFileSync(ENV_PATH, next, 'utf8');
  }
}

/** Перечитывает .env в process.env и возвращает снимок конфигурации. */
export function loadEnv() {
  ensureEnvFile();
  let parsed = {};
  try {
    parsed = dotenv.parse(fs.readFileSync(ENV_PATH, 'utf8'));
  } catch {
    parsed = {};
  }
  const merged = { ...DEFAULTS, ...parsed };
  for (const key of ENV_KEYS) {
    const val = merged[key];
    process.env[key] = val === undefined || val === null ? '' : String(val).trim();
  }
  return getConfig();
}

export function getConfig() {
  const num = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const allowedRaw = String(process.env.ALLOWED_USER_ID ?? '').trim();
  const allowedUserId = /^\d+$/.test(allowedRaw) ? Number(allowedRaw) : NaN;
  const opencodeUrl = String(process.env.OPENCODE_URL ?? DEFAULTS.OPENCODE_URL).trim().replace(/\/+$/, '');
  return {
    token: String(process.env.TELEGRAM_BOT_TOKEN ?? '').trim(),
    allowedUserId,
    allowedRaw,
    opencodeUrl: opencodeUrl || DEFAULTS.OPENCODE_URL,
    opencodePassword: String(process.env.OPENCODE_PASSWORD ?? '').trim(),
    port: num(process.env.WEBAPP_PORT, 4097),
    accessKey: String(process.env.WEBAPP_ACCESS_KEY ?? '').trim(),
    publicUrl: String(process.env.WEBAPP_PUBLIC_URL ?? '').trim().replace(/\/+$/, ''),
    host: String(process.env.WEBAPP_HOST ?? '127.0.0.1').trim() || '127.0.0.1',
    telegramApiIp: String(process.env.TELEGRAM_API_IP ?? '').trim(),
    telegramProxyUrl: String(process.env.TELEGRAM_PROXY_URL ?? '').trim(),
  };
}

/** Секреты для редакции в логах. */
export function getSecrets(cfg = getConfig()) {
  return [cfg.token, cfg.accessKey, cfg.opencodePassword].filter((s) => s && s.length >= 6);
}

/** Снимок конфигурации без секретов — для логов. */
export function describeConfig(cfg = getConfig()) {
  return {
    botConfigured: Boolean(cfg.token && Number.isFinite(cfg.allowedUserId) && cfg.allowedUserId > 0),
    allowedUserId: Number.isFinite(cfg.allowedUserId) ? cfg.allowedUserId : null,
    opencodeUrl: cfg.opencodeUrl,
    port: cfg.port,
    publicUrl: cfg.publicUrl || null,
    accessKeyConfigured: Boolean(cfg.accessKey),
    telegramApiIp: cfg.telegramApiIp || null,
    telegramProxy: Boolean(cfg.telegramProxyUrl),
  };
}
