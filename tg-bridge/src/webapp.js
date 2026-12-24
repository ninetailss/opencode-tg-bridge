// Встроенный веб-интерфейс (PWA / Telegram Mini App) и JSON/SSE API (Express).
// Доступ ко всем /api/* (включая SSE и файловые операции):
//   1) криптографическая проверка initData Telegram WebApp + user.id === ALLOWED_USER_ID;
//   2) либо ключ WEBAPP_ACCESS_KEY (заголовок X-Access-Key, ?key=, HttpOnly-cookie oc_key).
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { getConfig, PUBLIC_DIR, APP_VERSION } from './config.js';
import { humanSize, truncate, oneLine, formatDateTime } from './formatting.js';
import * as files from './files.js';
import { EventHub } from './event-hub.js';
import { NOTIFICATION_KEYS, normalizeNotifications } from './notifications.js';

const MAX_TEXT_EDIT = 5 * 1024 * 1024; // максимальный размер текста, открываемого в редакторе
const MAX_DOWNLOAD = 1024 * 1024 * 1024; // максимальный размер скачиваемого файла через WebApp
const MAX_UPLOAD = 1024 * 1024 * 1024; // максимальный размер загружаемого с телефона файла
const MAX_PROMPT_LEN = 100000;
const MAX_ATTACHMENT = 20 * 1024 * 1024; // лимит OpenCode на одно вложение
const MAX_ATTACHMENTS = 10;
const ATTACHMENT_TTL_MS = 24 * 60 * 60 * 1000;
const ATTACHMENT_DIR = path.join(os.tmpdir(), 'tg-bridge-attachments');

function sanitizeMime(value) {
  const m = String(value || '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(m) ? m.slice(0, 100) : 'application/octet-stream';
}

function normalizeUserAttachments(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const f of list) {
    if (!f || typeof f !== 'object') continue;
    let size = Number(f.size) || 0;
    if (!size && typeof f.data === 'string') {
      const b64 = f.data.replace(/\s+/g, '');
      const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
      size = Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
    }
    out.push({
      name: String(f.name || 'файл'),
      mime: sanitizeMime(f.mime || ''),
      size,
    });
  }
  return out;
}

const CSP =
  "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; " +
  "manifest-src 'self'; media-src 'self' blob:; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org";

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

/**
 * Проверка Telegram WebApp initData (HMAC-SHA256) и пользователя из белого списка.
 * Возвращает объект user или null.
 */
export function validateTelegramInitData(initData, botToken, allowedUserId) {
  if (!initData || !botToken) return null;
  let params;
  try {
    params = new URLSearchParams(String(initData));
  } catch {
    return null;
  }
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  const pairs = [];
  for (const [k, v] of params.entries()) {
    if (k === 'hash') continue;
    pairs.push(`${k}=${v}`);
  }
  pairs.sort();
  const dataCheckString = pairs.join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computed = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  if (!safeEqual(computed.toLowerCase(), hash.toLowerCase())) return null;
  const authDate = Number(params.get('auth_date') || 0);
  if (!Number.isFinite(authDate) || authDate <= 0) return null;
  if (Math.abs(Date.now() / 1000 - authDate) > 24 * 60 * 60) return null;
  let user = null;
  try {
    user = JSON.parse(params.get('user') || 'null');
  } catch {
    return null;
  }
  if (!user || user.id === undefined) return null;
  const allowed = Number(allowedUserId);
  if (!Number.isFinite(allowed) || allowed <= 0) return null;
  if (Number(user.id) !== allowed) return null;
  return user;
}

// ---------------------------------------------------------------------------
// Нормализация данных OpenCode для веб-клиента
// ---------------------------------------------------------------------------

function normalizeFileDiffs(meta) {
  if (!meta || typeof meta !== 'object') return [];
  const arr = Array.isArray(meta.files) ? meta.files : [];
  const out = [];
  for (const f of arr) {
    if (!f || typeof f !== 'object') continue;
    out.push({
      file: String(f.file || f.path || ''),
      patch: typeof f.patch === 'string' ? f.patch.slice(0, 40000) : '',
      status: String(f.status || 'modified'),
      additions: Number(f.additions) || 0,
      deletions: Number(f.deletions) || 0,
    });
  }
  return out;
}

function toolOutputText(content) {
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const c of content) {
    if (!c || typeof c !== 'object') continue;
    if (c.type === 'text' && typeof c.text === 'string') parts.push(c.text);
    else if (c.type === 'file') parts.push(`[файл] ${c.name || c.uri || ''} (${c.mime || 'file'})`);
  }
  return parts.join('\n');
}

function structuredErrorText(error) {
  if (!error) return null;
  if (typeof error === 'string') return error.slice(0, 1500);
  if (typeof error === 'object') return String(error.message || error.type || JSON.stringify(error)).slice(0, 1500);
  return String(error);
}

/** Нормализует сообщение ассистента: порядок частей (text / reasoning / tool), диффы, вывод инструментов. */
export function normalizeAssistantMessage(m) {
  const content = Array.isArray(m.content) ? m.content : [];
  const parts = [];
  const tools = [];
  const diffs = [];
  const textParts = [];
  const reasoningParts = [];
  let textOrdinal = 0;
  let reasoningOrdinal = 0;
  for (const p of content) {
    if (!p || !p.type) continue;
    if (p.type === 'text') {
      if (typeof p.text === 'string' && p.text) {
        // ordinal нумеруем по типу части — он совпадает с ordinal в SSE-событиях
        // (session.text.* / session.reasoning.*) и нужен для гидратации live-сообщения.
        parts.push({ type: 'text', text: p.text.slice(0, 80000), ordinal: textOrdinal++ });
        textParts.push(p.text);
      }
    } else if (p.type === 'reasoning') {
      if (typeof p.text === 'string' && p.text) {
        parts.push({ type: 'reasoning', text: p.text.slice(0, 80000), time: p.time || null, ordinal: reasoningOrdinal++ });
        reasoningParts.push(p.text);
      }
    } else if (p.type === 'tool') {
      const st = p.state && typeof p.state === 'object' ? p.state : {};
      const status = String(st.status || 'unknown');
      let input = st.input;
      if (typeof input === 'string') {
        try {
          input = JSON.parse(input);
        } catch {
          // оставляем строкой
        }
      }
      let inputJson = '';
      try {
        inputJson = truncate(JSON.stringify(input ?? null), 5000);
      } catch {
        inputJson = '';
      }
      const output = truncate(toolOutputText(st.content), 10000);
      const error = structuredErrorText(st.error);
      const fileDiffs = normalizeFileDiffs(st.metadata);
      for (const d of fileDiffs) diffs.push(d);
      const tool = {
        id: String(p.id || ''),
        name: String(p.name || 'tool'),
        status,
        input: inputJson,
        output,
        error,
        files: fileDiffs,
        executed: Boolean(p.executed),
        time: p.time || null,
      };
      tools.push(tool);
      parts.push({ type: 'tool', ...tool });
    }
  }
  const text = textParts.join('\n\n').trim();
  const reasoning = reasoningParts.join('\n\n').trim();
  return { parts, tools, text, reasoning, diffs, files: diffs };
}

function toNonNegNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Нормализует счётчики токенов OpenCode (input/output/reasoning/cache) в единую структуру. */
export function normalizeTokenCounts(tokens) {
  const src = tokens && typeof tokens === 'object' ? tokens : {};
  const cache = src.cache && typeof src.cache === 'object' ? src.cache : {};
  const input = toNonNegNumber(src.input);
  const output = toNonNegNumber(src.output);
  const reasoning = toNonNegNumber(src.reasoning);
  const cacheRead = toNonNegNumber(cache.read);
  const cacheWrite = toNonNegNumber(cache.write);
  return { input, output, reasoning, cacheRead, cacheWrite, total: input + output + reasoning + cacheRead + cacheWrite };
}

/** Извлекает информацию о модели (лимит контекста, reasoning effort) из ответа /api/model OpenCode. */
export function describeModelForSession(rawModels, modelRef) {
  const ref = modelRef && typeof modelRef === 'object' ? modelRef : {};
  const refProvider = ref.providerID ? String(ref.providerID) : '';
  const refId = ref.id ? String(ref.id) : '';
  const list = Array.isArray(rawModels) ? rawModels : [];
  const found =
    list.find(
      (m) =>
        m &&
        String(m.providerID || '') === refProvider &&
        (String(m.id || m.modelID || '') === refId || String(m.modelID || '') === refId)
    ) || null;
  const variants =
    found && Array.isArray(found.variants)
      ? found.variants
          .map((v) => ({
            id: String((v && v.id) || ''),
            reasoningEffort: String((v && v.settings && v.settings.reasoningEffort) || (v && v.id) || ''),
          }))
          .filter((v) => v.id)
      : [];
  const variant = ref.variant ? String(ref.variant) : null;
  const activeVariant = variant ? variants.find((v) => v.id === variant) : null;
  return {
    providerID: refProvider || (found ? String(found.providerID || '') : ''),
    id: refId || (found ? String(found.id || found.modelID || '') : ''),
    name: found ? String(found.name || found.id || found.modelID || refId) : refId || null,
    variant,
    reasoningEffort: activeVariant ? activeVariant.reasoningEffort : variant,
    contextLimit: found && found.limit ? toNonNegNumber(found.limit.context) || null : null,
    outputLimit: found && found.limit ? toNonNegNumber(found.limit.output) || null : null,
    variants,
  };
}

/** Полная карточка сессии: сессия, модель и использование контекста/токенов/стоимости. */
export function buildSessionInfoPayload({ session, messages, rawModels }) {
  const ses = session && typeof session === 'object' ? session : {};
  const directory = (ses.location && ses.location.directory) || ses.directory || null;
  const model = describeModelForSession(rawModels, ses.model);
  const items = Array.isArray(messages) ? messages : [];
  // Токены контекстного окна — это токены последнего ответа ассистента (input + output + reasoning + cache),
  // а не суммарные токены сессии за всю историю (они включают все прошлые запросы).
  const lastAssistant = items.find((m) => m && m.type === 'assistant' && m.tokens && typeof m.tokens === 'object') || null;
  const lastTurn = lastAssistant ? normalizeTokenCounts(lastAssistant.tokens) : null;
  const totals = normalizeTokenCounts(ses.tokens);
  const contextTokens = lastTurn ? lastTurn.total : null;
  const contextLimit = model.contextLimit || null;
  let contextPercent = null;
  if (contextLimit && contextTokens !== null) {
    contextPercent = Math.min(100, Math.round((contextTokens / contextLimit) * 1000) / 10);
  }
  const contextRemaining = contextLimit && contextTokens !== null ? Math.max(0, contextLimit - contextTokens) : null;
  const costNum = Number(ses.cost);
  const cost = ses.cost !== undefined && ses.cost !== null && Number.isFinite(costNum) ? costNum : null;
  return {
    ok: true,
    session: {
      id: ses.id || null,
      title: ses.title || 'Без названия',
      directory,
      agent: ses.agent || null,
      model: ses.model || null,
      cost,
      tokens: {
        input: totals.input,
        output: totals.output,
        reasoning: totals.reasoning,
        cache: { read: totals.cacheRead, write: totals.cacheWrite },
      },
      outcome: ses.outcome || null,
      time: ses.time || null,
    },
    model,
    usage: {
      contextTokens,
      contextLimit,
      contextPercent,
      contextRemaining,
      lastTurn,
      totals,
      cost,
      updatedAt: Date.now(),
    },
  };
}

function normalizeFilesystemPath(input) {
  return files.expandUserPath(input);
}

function validateEntryName(name) {
  const s = String(name ?? '').trim();
  if (!s) throw httpError(400, 'Имя не может быть пустым');
  if (s === '.' || s === '..') throw httpError(400, 'Недопустимое имя');
  if (/[\\/\x00-\x1f]/.test(s) || /[<>:"|?*]/.test(s)) throw httpError(400, 'Имя содержит недопустимые символы');
  if (s.length > 200) throw httpError(400, 'Слишком длинное имя');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s)) throw httpError(400, 'Зарезервированное имя Windows');
  return s;
}

export function createWebApp({ store, oc, restartBridge, log, getStartedAt, events, getPublicUrl, getTunnelInfo }) {
  const app = express();
  const startedAt = Date.now();
  const hub = events instanceof EventHub ? events : new EventHub();
  const logInfo = (msg) => log('INFO', '[webapp] ' + msg);
  const logWarn = (msg) => log('WARN', '[webapp] ' + msg);

  const resolvePublicUrl = () => {
    let url = '';
    if (typeof getPublicUrl === 'function') {
      try {
        url = getPublicUrl() || '';
      } catch {
        url = '';
      }
    }
    if (!url) url = getConfig().publicUrl || '';
    return String(url).trim().replace(/\/+$/, '');
  };
  const resolveTunnelInfo = () => {
    if (typeof getTunnelInfo !== 'function') return null;
    try {
      const info = getTunnelInfo();
      if (!info) return null;
      return {
        mode: info.mode || 'auto',
        status: info.status || 'idle',
        provider: info.provider || null,
        protocol: info.protocol || null,
        url: info.url || null,
        updatedAt: info.updatedAt || null,
        lastError: info.lastError || null,
      };
    } catch {
      return null;
    }
  };

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '3mb' }));

  const authorize = (req) => {
    const cfg = getConfig();
    let provided = req.get('x-access-key') || '';
    if (!provided && typeof req.query.key === 'string') provided = req.query.key;
    if (!provided) {
      const cookies = parseCookies(req.headers.cookie || '');
      provided = cookies.oc_key || '';
    }
    if (cfg.accessKey && provided && safeEqual(provided, cfg.accessKey)) return { ok: true, via: 'key' };
    const initData = req.get('x-telegram-init-data') || (typeof req.query.initData === 'string' ? req.query.initData : '');
    if (initData && cfg.token) {
      const user = validateTelegramInitData(initData, cfg.token, cfg.allowedUserId);
      if (user) return { ok: true, via: 'telegram', user };
    }
    return { ok: false, error: 'Требуется ключ доступа или вход через Telegram WebApp' };
  };

  const requireAuth = (req, res, next) => {
    const auth = authorize(req);
    if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });
    req.auth = auth;
    next();
  };

  const ah = (fn) => async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err) {
      next(err);
    }
  };

  const sendPublic = (res, relPath, type, cacheControl = 'no-cache') => {
    const file = path.join(PUBLIC_DIR, relPath);
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', cacheControl);
    res.sendFile(file, { dotfiles: 'allow' }, (err) => {
      if (err && !res.headersSent) res.status(err.status || 404).end();
    });
  };

  const dirFromQuery = (query) => {
    if (typeof query === 'string' && query.trim()) return normalizeFilesystemPath(query);
    return store.state.activeProjectDir || undefined;
  };

  const normalizeModelRef = (m) => {
    if (!m || typeof m !== 'object') return null;
    const providerID = String(m.providerID || '').trim();
    const id = String(m.id || '').trim();
    if (!providerID || !id) return null;
    const out = { providerID, id };
    if (m.variant && String(m.variant).trim()) out.variant = String(m.variant).trim();
    return out;
  };

  // -------------------------------------------------------------------------
  // Публичные маршруты (оболочка PWA и статика)
  // -------------------------------------------------------------------------

  app.get('/healthz', (req, res) => {
    const cfg = getConfig();
    res.json({
      ok: true,
      service: 'tg-bridge',
      version: APP_VERSION,
      pid: process.pid,
      port: cfg.port,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  app.get('/', (req, res) => {
    const cfg = getConfig();
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    if (key && cfg.accessKey && safeEqual(key, cfg.accessKey)) {
      res.setHeader('Set-Cookie', `oc_key=${encodeURIComponent(key)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
      return res.redirect(302, '/');
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', CSP);
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'), { dotfiles: 'allow' });
  });

  app.get('/manifest.json', (req, res) => sendPublic(res, 'manifest.json', 'application/manifest+json; charset=utf-8'));
  app.get('/sw.js', (req, res) => {
    res.setHeader('Service-Worker-Allowed', '/');
    sendPublic(res, 'sw.js', 'text/javascript; charset=utf-8', 'no-cache');
  });
  app.get('/app.css', (req, res) => sendPublic(res, 'app.css', 'text/css; charset=utf-8'));
  app.get('/app.js', (req, res) => sendPublic(res, 'app.js', 'text/javascript; charset=utf-8'));
  app.get('/vendor/editor.js', (req, res) => sendPublic(res, 'vendor/editor.js', 'text/javascript; charset=utf-8'));
  app.get('/vendor/highlight.js', (req, res) => sendPublic(res, 'vendor/highlight.js', 'text/javascript; charset=utf-8'));

  const sendIcon = (req, res, name) => {
    if (!/^[a-zA-Z0-9._-]+\.png$/.test(name)) return res.status(404).end();
    const file = path.join(PUBLIC_DIR, 'icons', name);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(file, { dotfiles: 'allow' }, (err) => {
      if (err && !res.headersSent) res.status(err.status || 404).end();
    });
  };
  app.get('/icons/:name', (req, res) => sendIcon(req, res, req.params.name));
  app.get('/apple-touch-icon.png', (req, res) => sendIcon(req, res, 'apple-touch-icon.png'));
  app.get('/apple-touch-icon-precomposed.png', (req, res) => sendIcon(req, res, 'apple-touch-icon.png'));
  app.get('/favicon.ico', (req, res) => sendIcon(req, res, 'favicon.png'));

  // -------------------------------------------------------------------------
  // API (защищённый)
  // -------------------------------------------------------------------------

  const api = express.Router();
  api.use(requireAuth);

  // ---- Статус и проекты ----

  api.get('/status', ah(async (req, res) => {
    const cfg = getConfig();
    const state = store.state;
    const publicUrl = resolvePublicUrl();
    const tunnel = resolveTunnelInfo();
    let opencode = { connected: false, error: null };
    try {
      const srv = await oc.resolve(false);
      opencode = { connected: true, version: srv.version, url: srv.url, source: srv.source };
    } catch (err) {
      opencode.error = err.message;
    }
    let activeSession = null;
    let running = false;
    if (state.activeSessionId) {
      try {
        const s = await oc.getSession(state.activeSessionId);
        activeSession = {
          id: s.id,
          title: s.title || '',
          directory: s.location?.directory || null,
          agent: s.agent || null,
          model: s.model || null,
        };
      } catch {}
      try {
        const act = await oc.listActiveSessions();
        running = Boolean(act && act[state.activeSessionId]);
      } catch {}
    }
    res.json({
      ok: true,
      bridge: {
        version: APP_VERSION,
        pid: process.pid,
        uptimeSec: Math.round((Date.now() - (getStartedAt?.() || startedAt)) / 1000),
        port: cfg.port,
        publicUrl: publicUrl || null,
        tunnel: tunnel || null,
        platform: process.platform,
        homeDir: os.homedir(),
      },
      opencode,
      activeProjectDir: state.activeProjectDir,
      activeSessionId: state.activeSessionId,
      activeSession,
      running,
      via: req.auth?.via || null,
      eventsClients: hub.clientCount,
      notifications: normalizeNotifications(store.state.notifications),
    });
  }));

  // ---- Настройки уведомлений Telegram (синхронизируются с /notify в боте) ----

  const updateNotificationSettings = ah(async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const src = body.notifications && typeof body.notifications === 'object' && !Array.isArray(body.notifications)
      ? body.notifications
      : body;
    if (!src || typeof src !== 'object' || Array.isArray(src)) throw httpError(400, 'Ожидается объект настроек уведомлений');
    const patch = {};
    for (const key of NOTIFICATION_KEYS) {
      if (typeof src[key] === 'boolean') patch[key] = src[key];
    }
    if (!Object.keys(patch).length) throw httpError(400, 'Нет корректных настроек уведомлений');
    store.update((s) => {
      s.notifications = normalizeNotifications({ ...normalizeNotifications(s.notifications), ...patch });
    });
    res.json({ ok: true, notifications: { ...store.state.notifications } });
  });

  api.get('/settings', ah(async (req, res) => {
    res.json({ ok: true, notifications: normalizeNotifications(store.state.notifications) });
  }));
  api.post('/settings', updateNotificationSettings);
  api.patch('/settings', updateNotificationSettings);

  api.get('/projects', ah(async (req, res) => {
    const list = await oc.listProjects();
    const active = store.state.activeProjectDir;
    const projects = [...list]
      .sort((a, b) => (b.time?.active || 0) - (a.time?.active || 0) || (b.time?.updated || 0) - (a.time?.updated || 0))
      .map((p) => ({
        id: p.id,
        canonical: p.canonical,
        directory: p.canonical,
        name: p.name || null,
        active: Boolean(active && files.samePath(active, p.canonical)),
        updated: p.time?.updated || null,
        activeAt: p.time?.active || null,
      }));
    res.json({ ok: true, projects, activeProjectDir: active });
  }));

  api.post('/projects/select', ah(async (req, res) => {
    const directory = files.expandUserPath(req.body?.directory || '');
    const st = await fsp.stat(directory);
    if (!st.isDirectory()) throw httpError(400, 'Это не папка');
    const loc = await oc.resolveLocation(directory);
    const canonical = loc?.project?.canonical || loc?.directory || directory;
    store.update((s) => {
      s.activeProjectDir = canonical;
      s.activeSessionId = null;
    });
    res.json({ ok: true, directory: canonical, project: loc?.project || null });
  }));

  // ---- Сессии ----

  api.get('/sessions', ah(async (req, res) => {
    let directory = dirFromQuery(req.query.directory);
    if (!directory) {
      const loc = await oc.resolveLocation();
      directory = loc?.project?.canonical || loc?.directory;
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const cursor = typeof req.query.cursor === 'string' && req.query.cursor ? req.query.cursor : undefined;
    const { items, cursor: pageCursor } = await oc.listSessions({ directory, limit, order: 'desc', cursor });
    let activeMap = {};
    try {
      activeMap = await oc.listActiveSessions();
    } catch {}
    const sessions = items.map((s) => ({
      id: s.id,
      title: s.title || 'Без названия',
      updated: s.time?.updated || null,
      created: s.time?.created || null,
      agent: s.agent || null,
      model: s.model || null,
      directory: s.location?.directory || directory,
      active: s.id === store.state.activeSessionId,
      running: Boolean(activeMap && activeMap[s.id]),
    }));
    res.json({ ok: true, directory, sessions, nextCursor: pageCursor?.next || null });
  }));

  api.post('/sessions', ah(async (req, res) => {
    let directory = req.body?.directory ? files.expandUserPath(req.body.directory) : store.state.activeProjectDir;
    if (!directory) {
      const loc = await oc.resolveLocation();
      directory = loc?.project?.canonical || loc?.directory;
    }
    const title = req.body?.title ? String(req.body.title).slice(0, 120) : 'WebApp ' + formatDateTime(Date.now());
    const agent = req.body?.agent ? String(req.body.agent) : undefined;
    const model = normalizeModelRef(req.body?.model) || undefined;
    const ses = await oc.createSession({ directory, title, agent, model });
    store.update((s) => {
      s.activeProjectDir = ses.location?.directory || directory;
      s.activeSessionId = ses.id;
    });
    res.json({
      ok: true,
      session: {
        id: ses.id,
        title: ses.title || title,
        directory: ses.location?.directory || directory,
        agent: ses.agent || agent || null,
        model: ses.model || model || null,
      },
    });
  }));

  api.post('/sessions/select', ah(async (req, res) => {
    const sessionID = String(req.body?.sessionID || '').trim();
    if (!sessionID) throw httpError(400, 'sessionID обязателен');
    const ses = await oc.getSession(sessionID);
    store.update((s) => {
      s.activeSessionId = ses.id;
      if (ses.location?.directory) s.activeProjectDir = ses.location.directory;
    });
    res.json({
      ok: true,
      session: {
        id: ses.id,
        title: ses.title || '',
        directory: ses.location?.directory || null,
        agent: ses.agent || null,
        model: ses.model || null,
      },
    });
  }));

  api.get('/sessions/:sessionID/info', ah(async (req, res) => {
    const sessionID = String(req.params.sessionID || '').trim();
    if (!sessionID) throw httpError(400, 'sessionID обязателен');
    const ses = await oc.getSession(sessionID);
    const directory = (ses && ses.location && ses.location.directory) || ses?.directory || store.state.activeProjectDir || undefined;
    let rawModels = [];
    try {
      rawModels = await oc.listModels(directory);
    } catch {}
    let messages = [];
    try {
      const page = await oc.listMessages(sessionID, { limit: 12, order: 'desc' });
      messages = Array.isArray(page?.items) ? page.items : [];
    } catch {}
    const payload = buildSessionInfoPayload({ session: ses, messages, rawModels });
    if (!payload.session.directory && directory) payload.session.directory = directory;
    res.json(payload);
  }));

  api.get('/sessions/:sessionID', ah(async (req, res) => {
    const ses = await oc.getSession(String(req.params.sessionID));
    res.json({ ok: true, session: ses });
  }));

  api.post('/sessions/agent', ah(async (req, res) => {
    const sessionID = String(req.body?.sessionID || '').trim();
    const agent = String(req.body?.agent || '').trim();
    if (!sessionID || !agent) throw httpError(400, 'sessionID и agent обязательны');
    await oc.switchAgent(sessionID, agent);
    res.json({ ok: true, sessionID, agent });
  }));

  api.post('/sessions/model', ah(async (req, res) => {
    const sessionID = String(req.body?.sessionID || '').trim();
    const model = normalizeModelRef(req.body?.model);
    if (!sessionID || !model) throw httpError(400, 'sessionID и model {providerID,id[,variant]} обязательны');
    await oc.switchModel(sessionID, model);
    res.json({ ok: true, sessionID, model });
  }));

  api.get('/sessions/:sessionID/diff', ah(async (req, res) => {
    const diffs = await oc.getSessionDiff(String(req.params.sessionID), {
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
      context: typeof req.query.context === 'string' ? req.query.context : undefined,
    });
    res.json({
      ok: true,
      diffs: (Array.isArray(diffs) ? diffs : []).map((d) => ({
        file: String(d.file || d.path || ''),
        patch: String(d.patch || '').slice(0, 80000),
        status: String(d.status || 'modified'),
        additions: Number(d.additions) || 0,
        deletions: Number(d.deletions) || 0,
      })),
    });
  }));

  // ---- Агенты и модели ----

  api.get('/agents', ah(async (req, res) => {
    const directory = dirFromQuery(req.query.directory);
    const all = await oc.listAgents(directory);
    const order = { build: 0, plan: 1 };
    const agents = all
      .filter((a) => a && (a.mode === 'primary' || a.mode === 'all') && !a.hidden && !['compaction', 'title', 'summary'].includes(a.id))
      .map((a) => ({ id: a.id, name: a.name || a.id, description: a.description || '' }))
      .sort((a, b) => (order[a.id] ?? 50) - (order[b.id] ?? 50) || a.name.localeCompare(b.name));
    const defaultAgent = agents.find((a) => a.id === 'build')?.id || agents[0]?.id || 'build';
    res.json({ ok: true, agents, defaultAgent });
  }));

  api.get('/models', ah(async (req, res) => {
    const directory = dirFromQuery(req.query.directory);
    const [raw, def] = await Promise.all([
      oc.listModels(directory),
      oc.getDefaultModel(directory).catch(() => null),
    ]);
    const seen = new Set();
    const models = [];
    for (const m of raw || []) {
      if (!m || m.enabled === false) continue;
      const type = m.type || 'chat';
      if (type !== 'chat') continue;
      const providerID = String(m.providerID || '');
      const id = String(m.id || m.modelID || '');
      if (!providerID || !id) continue;
      const key = providerID + '|' + id;
      if (seen.has(key)) continue;
      seen.add(key);
      models.push({
        providerID,
        id,
        name: m.name || id,
        variants: (m.variants || []).map((v) => v.id).filter(Boolean),
        context: m.limit?.context || null,
      });
    }
    const defaultModel = def
      ? {
          providerID: def.providerID,
          id: def.id || def.modelID,
          name: def.name || def.id || def.modelID,
          variants: (def.variants || []).map((v) => v.id).filter(Boolean),
        }
      : null;
    res.json({ ok: true, models, defaultModel });
  }));

  // ---- Состояние хода (лёгкий опрос без загрузки сообщений) ----

  api.get('/turn-state', ah(async (req, res) => {
    const sessionID = String(req.query.sessionID || store.state.activeSessionId || '').trim();
    if (!sessionID) throw httpError(400, 'sessionID обязателен');
    // null = статус неизвестен (OpenCode не ответил): клиент не должен завершать ход по догадке
    let running = null;
    try {
      const act = await oc.listActiveSessions({ timeoutMs: 4000 });
      running = Boolean(act && act[sessionID]);
    } catch {}
    res.json({ ok: true, sessionID, running });
  }));

  // ---- Сообщения ----

  api.get('/messages', ah(async (req, res) => {
    const sessionID = String(req.query.sessionID || store.state.activeSessionId || '').trim();
    if (!sessionID) throw httpError(400, 'sessionID обязателен');
    // Быстрый режим для вотчера: только признак выполнения, без сериализации истории.
    if (req.query.state === '1') {
      let running = false;
      try {
        const act = await oc.listActiveSessions();
        running = Boolean(act && act[sessionID]);
      } catch {}
      return res.json({ ok: true, sessionID, running });
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const order = req.query.order === 'asc' ? 'asc' : 'desc';
    const compact = req.query.compact === '1' || req.query.compact === 'true';
    const { items } = await oc.listMessages(sessionID, { limit, order });
    const ordered = order === 'desc' ? [...items].reverse() : items;
    const messages = [];
    for (const m of ordered) {
      if (!m || !m.type) continue;
      if (m.type === 'user') {
        const attachments = normalizeUserAttachments(m.files);
        messages.push({
          id: m.id,
          type: 'user',
          time: m.time?.created || null,
          text: m.text || '',
          ...(attachments.length ? { attachments } : {}),
        });
      } else if (m.type === 'assistant') {
        const norm = normalizeAssistantMessage(m);
        if (norm.parts.length) {
          const tokens = m.tokens && typeof m.tokens === 'object' ? normalizeTokenCounts(m.tokens) : null;
          const timing = m.time && typeof m.time === 'object'
            ? {
                created: Number(m.time.created) || null,
                firstToken: Number(m.time.firstToken) || null,
                completed: Number(m.time.completed) || null,
              }
            : null;
          const row = {
            id: m.id,
            type: 'assistant',
            time: m.time?.completed || m.time?.created || null,
            timing,
            tokens,
            agent: m.agent || null,
            model: m.model || null,
            finish: m.finish || null,
            cost: m.cost ?? null,
          };
          // Компактный режим для WebApp: не дублируем части сообщения в полях tools/text/reasoning/diffs.
          messages.push(compact ? { ...row, parts: norm.parts } : { ...row, ...norm });
        }
      } else if (m.type === 'idle') {
        messages.push({ id: m.id, type: 'idle', time: m.time?.created || null, outcome: m.outcome || null });
      } else if (m.type === 'system' || m.type === 'synthetic') {
        const text = typeof m.text === 'string' ? m.text : '';
        if (text) messages.push({ id: m.id, type: m.type, time: m.time?.created || null, text });
      }
    }
    let running = false;
    try {
      const act = await oc.listActiveSessions();
      running = Boolean(act && act[sessionID]);
    } catch {}
    res.json({ ok: true, sessionID, running, messages });
  }));

  // ---- Вложения к промптам ----

  let lastAttachmentCleanup = 0;
  const cleanupAttachments = async () => {
    const now = Date.now();
    if (now - lastAttachmentCleanup < 60 * 60 * 1000) return;
    lastAttachmentCleanup = now;
    try {
      const entries = await fsp.readdir(ATTACHMENT_DIR, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isFile()) continue;
        const p = path.join(ATTACHMENT_DIR, e.name);
        try {
          const st = await fsp.stat(p);
          if (now - st.mtimeMs > ATTACHMENT_TTL_MS) await fsp.unlink(p).catch(() => {});
        } catch {}
      }
    } catch {}
  };

  const buildPromptAttachments = async (list) => {
    if (!Array.isArray(list) || !list.length) return { files: [], paths: [] };
    if (list.length > MAX_ATTACHMENTS) throw httpError(400, `Слишком много вложений (максимум ${MAX_ATTACHMENTS})`);
    const filesOut = [];
    const paths = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '').trim();
      if (!/^[a-f0-9]{16,64}$/.test(id)) throw httpError(400, 'Некорректное вложение');
      const filePath = path.join(ATTACHMENT_DIR, id);
      let st;
      try {
        st = await fsp.stat(filePath);
      } catch {
        throw httpError(400, 'Вложение не найдено или истекло — прикрепите файл заново');
      }
      if (!st.isFile()) throw httpError(400, 'Некорректное вложение');
      if (st.size > MAX_ATTACHMENT) throw httpError(413, `Вложение больше ${humanSize(MAX_ATTACHMENT)}`);
      const data = await fsp.readFile(filePath);
      const mime = sanitizeMime(item.mime || '');
      const name = files.sanitizeFileName(String(item.name || 'file')) || 'file';
      filesOut.push({ uri: `data:${mime};base64,${data.toString('base64')}`, name });
      paths.push(filePath);
    }
    return { files: filesOut, paths };
  };

  api.post('/attachments/upload', async (req, res) => {
    let targetPath = null;
    try {
      const name = files.sanitizeFileName(String(req.query.name || 'file')) || 'file';
      const mime = sanitizeMime(req.query.mime || req.headers['content-type'] || '');
      await fsp.mkdir(ATTACHMENT_DIR, { recursive: true });
      cleanupAttachments().catch(() => {});
      const declared = Number(req.headers['content-length'] || 0);
      if (Number.isFinite(declared) && declared > MAX_ATTACHMENT) throw httpError(413, `Файл больше ${humanSize(MAX_ATTACHMENT)}`);
      const id = crypto.randomBytes(16).toString('hex');
      targetPath = path.join(ATTACHMENT_DIR, id);
      let bytes = 0;
      const limiter = new Transform({
        transform(chunk, enc, cb) {
          bytes += chunk.length;
          if (bytes > MAX_ATTACHMENT) cb(Object.assign(new Error('Слишком большой файл'), { code: 'TOO_LARGE' }));
          else cb(null, chunk);
        },
      });
      await pipeline(req, limiter, fs.createWriteStream(targetPath));
      targetPath = null;
      logInfo(`attachment upload: ${name} (${humanSize(bytes)})`);
      res.json({ ok: true, id, name, size: bytes, mime });
    } catch (err) {
      if (targetPath) {
        try { await fsp.unlink(targetPath); } catch {}
      }
      if (res.headersSent) {
        try { res.end(); } catch {}
        return;
      }
      const code = err?.code === 'TOO_LARGE' ? 413 : Number.isInteger(err?.status) ? err.status : 500;
      logWarn(`attachment upload ошибка: ${err?.message || err}`);
      res.status(code).json({ ok: false, error: String(err?.message || err) });
    }
  });

  // ---- Промпты и прерывание ----

  api.post('/prompt', ah(async (req, res) => {
    const text = String(req.body?.text ?? '').trim();
    if (text.length > MAX_PROMPT_LEN) throw httpError(413, 'Слишком длинный промпт');
    const attachments = await buildPromptAttachments(req.body?.attachments);
    try {
      if (!text && !attachments.files.length) throw httpError(400, 'Пустой текст');
      let sessionID = req.body?.sessionID ? String(req.body.sessionID) : store.state.activeSessionId;
      let created = false;
      const agent = req.body?.agent ? String(req.body.agent) : undefined;
      const model = normalizeModelRef(req.body?.model) || undefined;
      if (!sessionID) {
        let directory = store.state.activeProjectDir;
        if (!directory) {
          const loc = await oc.resolveLocation();
          directory = loc?.project?.canonical || loc?.directory || os.homedir();
        }
        const titleSource = text || attachments.files.map((f) => f.name).join(', ') || 'Вложения';
        const ses = await oc.createSession({ directory, title: truncate(oneLine(titleSource), 60), agent, model });
        sessionID = ses.id;
        created = true;
        store.update((s) => {
          s.activeSessionId = sessionID;
          s.activeProjectDir = ses.location?.directory || directory;
        });
      } else if (agent || model) {
        if (agent) await oc.switchAgent(sessionID, agent);
        if (model) await oc.switchModel(sessionID, model);
      }
      await oc.prompt(sessionID, text, attachments.files.length ? attachments.files : undefined);
      res.json({ ok: true, sessionID, created });
    } finally {
      // Временные вложения удаляем в любом случае, чтобы не копить файлы при ошибках OpenCode
      for (const p of attachments.paths) { await fsp.unlink(p).catch(() => {}); }
    }
  }));

  api.post('/interrupt', ah(async (req, res) => {
    const sessionID = String(req.body?.sessionID || store.state.activeSessionId || '').trim();
    if (!sessionID) throw httpError(400, 'Нет активной сессии');
    const result = await oc.interrupt(sessionID);
    res.json({ ok: true, interrupted: Boolean(result?.interrupted) });
  }));

  api.post('/bridge/restart', ah(async (req, res) => {
    res.json({ ok: true, message: 'Мост перезапускается…' });
    setTimeout(() => {
      Promise.resolve(restartBridge('команда из WebApp')).catch((err) => log('ERROR', '[webapp] restartBridge: ' + err.message));
    }, 150);
  }));

  // ---- Разрешения (permissions) ----

  api.get('/permissions', ah(async (req, res) => {
    const sessionID = typeof req.query.sessionID === 'string' ? req.query.sessionID.trim() : '';
    let directory = dirFromQuery(req.query.directory);
    if (!directory && sessionID) {
      try {
        const ses = await oc.getSession(sessionID);
        directory = ses?.location?.directory || undefined;
      } catch {}
    }
    if (!directory) {
      const loc = await oc.resolveLocation();
      directory = loc?.project?.canonical || loc?.directory;
    }
    const list = await oc.listPendingPermissions(directory);
    const permissions = (Array.isArray(list) ? list : []).filter((r) => r && (!sessionID || r.sessionID === sessionID));
    res.json({ ok: true, directory, permissions });
  }));

  api.post('/permissions/reply', ah(async (req, res) => {
    const sessionID = String(req.body?.sessionID || '').trim();
    const requestID = String(req.body?.requestID || '').trim();
    const decision = String(req.body?.decision || '').trim();
    if (!sessionID || !requestID || !['once', 'always', 'reject'].includes(decision)) {
      throw httpError(400, 'Нужны sessionID, requestID и decision (once|always|reject)');
    }
    await oc.replyPermission(sessionID, requestID, decision);
    res.json({ ok: true, sessionID, requestID, decision });
  }));

  // ---- Формы OpenCode (вопросы агента: question tool и др.) ----

  api.get('/forms', ah(async (req, res) => {
    const sessionID = String(req.query.sessionID || store.state.activeSessionId || '').trim();
    if (!sessionID) throw httpError(400, 'sessionID обязателен');
    const forms = await oc.listForms(sessionID);
    res.json({ ok: true, sessionID, forms: (Array.isArray(forms) ? forms : []).filter((f) => f && f.id) });
  }));

  api.post('/forms/reply', ah(async (req, res) => {
    const sessionID = String(req.body?.sessionID || '').trim();
    const formID = String(req.body?.formID || '').trim();
    const answer = req.body?.answer;
    if (!sessionID || !formID) throw httpError(400, 'sessionID и formID обязательны');
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw httpError(400, 'answer должен быть объектом');
    await oc.replyForm(sessionID, formID, answer);
    res.json({ ok: true, sessionID, formID });
  }));

  api.post('/forms/cancel', ah(async (req, res) => {
    const sessionID = String(req.body?.sessionID || '').trim();
    const formID = String(req.body?.formID || '').trim();
    if (!sessionID || !formID) throw httpError(400, 'sessionID и formID обязательны');
    const message = typeof req.body?.message === 'string' ? req.body.message.slice(0, 1000) : '';
    await oc.cancelForm(sessionID, formID, message);
    res.json({ ok: true, sessionID, formID });
  }));

  // ---- SSE-поток событий OpenCode для веб-клиента ----

  api.get('/events', (req, res) => {
    const sessionID = typeof req.query.sessionID === 'string' && req.query.sessionID.trim() ? req.query.sessionID.trim() : null;
    const client = hub.addClient(req, res, { sessionID });
    hub.send(client, { type: 'bridge.connected', data: { at: Date.now(), sessionID } });
  });

  // ---- Файловый API (независимый от проектов OpenCode) ----

  api.get('/fs/bookmarks', ah(async (req, res) => {
    const home = os.homedir();
    let desktop = path.join(home, 'Desktop');
    if (!fs.existsSync(desktop)) {
      const alt = path.join(home, 'OneDrive', 'Desktop');
      if (fs.existsSync(alt)) desktop = alt;
    }
    let projectsDir = store.state.activeProjectDir || null;
    if (!projectsDir) {
      try {
        const list = await oc.listProjects();
        projectsDir = Array.isArray(list) && list[0]?.canonical ? list[0].canonical : null;
      } catch {}
    }
    const raw = [
      { id: 'home', label: 'Домой', icon: 'home', path: home },
      { id: 'desktop', label: 'Рабочий стол', icon: 'desktop', path: desktop },
      { id: 'projects', label: 'Проекты', icon: 'folder', path: projectsDir || home },
      { id: 'opencode', label: '~/.config/opencode', icon: 'settings', path: path.join(home, '.config', 'opencode') },
    ];
    const bookmarks = raw.map((b) => ({ ...b, exists: fs.existsSync(b.path) }));
    res.json({ ok: true, platform: process.platform, isWindows: process.platform === 'win32', homeDir: home, bookmarks });
  }));

  api.get('/fs/drives', ah(async (req, res) => {
    const drives = await files.getDrives();
    res.json({ ok: true, drives: drives.map((d) => ({ ...d, freeText: d.total ? humanSize(d.free) : null, totalText: d.total ? humanSize(d.total) : null })) });
  }));

  api.get('/fs/list', ah(async (req, res) => {
    const raw = typeof req.query.path === 'string' && req.query.path.trim() ? req.query.path : os.homedir();
    const dir = files.expandUserPath(raw);
    const st = await fsp.stat(dir);
    if (!st.isDirectory()) throw httpError(400, 'Это не папка');
    const entries = await files.listDirectory(dir);
    const parent = files.isRootPath(dir) ? null : path.dirname(dir);
    res.json({
      ok: true,
      path: dir,
      name: path.basename(dir) || dir,
      parent,
      entries: entries.map((e) => ({ name: e.name, path: e.fullPath, isDir: e.isDir, isSymlink: e.isSymlink, size: e.size, mtime: e.mtimeMs })),
    });
  }));

  api.get('/fs/read', ah(async (req, res) => {
    const raw = typeof req.query.path === 'string' ? req.query.path : '';
    if (!raw.trim()) throw httpError(400, 'Параметр path обязателен');
    const target = files.expandUserPath(raw);
    const st = await fsp.stat(target);
    if (st.isDirectory()) throw httpError(400, 'Это папка');
    const name = path.basename(target) || 'file';

    if (req.query.download === '1') {
      if (st.size > MAX_DOWNLOAD) throw httpError(413, `Файл слишком большой для скачивания (${humanSize(st.size)}; лимит ${humanSize(MAX_DOWNLOAD)})`);
      const ascii = files.sanitizeFileName(name).replace(/[^\x20-\x7e]/g, '_');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
      res.setHeader('Content-Length', String(st.size));
      const stream = fs.createReadStream(target);
      stream.on('error', (err) => {
        if (!res.headersSent) res.status(500).json({ ok: false, error: err.message });
        else res.destroy(err);
      });
      // Обрыв соединения клиентом не должен оставлять файловый дескриптор открытым
      res.on('close', () => {
        if (!stream.destroyed) stream.destroy();
      });
      stream.pipe(res);
      return;
    }

    if (st.size > MAX_TEXT_EDIT) {
      return res.json({
        ok: true,
        kind: 'binary',
        tooLarge: true,
        path: target,
        size: st.size,
        name,
        message: `Файл большой (${humanSize(st.size)}) — откройте для скачивания`,
      });
    }
    const buffer = await fsp.readFile(target);
    const det = files.detectText(buffer);
    if (!det.isText) {
      return res.json({ ok: true, kind: 'binary', path: target, size: st.size, name, message: 'Бинарный файл — доступно скачивание/просмотр' });
    }
    res.json({ ok: true, kind: 'text', path: target, size: st.size, name, text: det.text });
  }));

  api.post('/fs/write', ah(async (req, res) => {
    const raw = String(req.body?.path || '').trim();
    if (!raw) throw httpError(400, 'Параметр path обязателен');
    if (typeof req.body?.content !== 'string') throw httpError(400, 'Параметр content должен быть строкой');
    if (Buffer.byteLength(req.body.content, 'utf8') > MAX_TEXT_EDIT) throw httpError(413, 'Слишком большой текст (> 5 МБ)');
    const result = await files.writeFileSafe(raw, req.body.content, { append: false });
    res.json({
      ok: true,
      path: result.path,
      bytesWritten: result.bytesWritten,
      totalSize: result.totalSize,
      created: result.created,
      backupPath: result.backupPath,
    });
  }));

  api.post('/fs/create', ah(async (req, res) => {
    const raw = String(req.body?.path || '').trim();
    if (!raw) throw httpError(400, 'Параметр path обязателен');
    const target = normalizeFilesystemPath(raw);
    validateEntryName(path.basename(target));
    const existing = await files.statOrNull(target).catch(() => null);
    if (existing) throw httpError(409, existing.isDirectory() ? 'Папка с таким именем уже существует' : 'Файл с таким именем уже существует');
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const result = await files.writeFileSafe(target, content, { append: false });
    res.json({ ok: true, path: result.path, size: result.totalSize, created: true });
  }));

  api.post('/fs/mkdir', ah(async (req, res) => {
    const raw = String(req.body?.path || '').trim();
    if (!raw) throw httpError(400, 'Параметр path обязателен');
    const target = normalizeFilesystemPath(raw);
    validateEntryName(path.basename(target));
    const result = await files.mkdirSafe(target);
    res.json({ ok: true, ...result });
  }));

  api.post('/fs/rename', ah(async (req, res) => {
    const raw = String(req.body?.path || '').trim();
    if (!raw) throw httpError(400, 'Параметр path обязателен');
    const src = normalizeFilesystemPath(raw);
    const newName = validateEntryName(req.body?.newName);
    const st = await files.statOrNull(src);
    if (!st) throw httpError(404, 'Файл или папка не найдены');
    const target = path.join(path.dirname(src), newName);
    if (files.samePath(src, target)) return res.json({ ok: true, path: src, unchanged: true });
    const existing = await files.statOrNull(target).catch(() => null);
    if (existing) throw httpError(409, 'Файл или папка с таким именем уже существует');
    const result = await files.movePath(src, target);
    res.json({ ok: true, path: result.to, oldPath: src, backupPath: result.backupPath || null });
  }));

  api.post('/fs/duplicate', ah(async (req, res) => {
    const raw = String(req.body?.path || '').trim();
    if (!raw) throw httpError(400, 'Параметр path обязателен');
    const src = normalizeFilesystemPath(raw);
    const st = await files.statOrNull(src);
    if (!st) throw httpError(404, 'Файл или папка не найдены');
    const dir = path.dirname(src);
    const base = path.basename(src);
    const parsed = st.isDirectory() ? { name: base, ext: '' } : path.parse(base);
    const stem = st.isDirectory() ? parsed.name : parsed.name;
    const ext = st.isDirectory() ? '' : parsed.ext;
    let target = null;
    for (let i = 1; i <= 999; i++) {
      const candidateName = i === 1 ? `${stem} (копия)${ext}` : `${stem} (копия ${i})${ext}`;
      const candidate = path.join(dir, candidateName);
      if (!(await files.statOrNull(candidate).catch(() => null))) {
        target = candidate;
        break;
      }
    }
    if (!target) throw httpError(409, 'Не удалось подобрать имя для копии');
    await files.copyPath(src, target);
    res.json({ ok: true, path: target, source: src });
  }));

  api.post('/fs/delete', ah(async (req, res) => {
    const raw = String(req.body?.path || '').trim();
    if (!raw) throw httpError(400, 'Параметр path обязателен');
    if (req.body?.confirm !== true) throw httpError(400, 'Требуется подтверждение (confirm: true)');
    const result = await files.deletePath(raw);
    res.json({ ok: true, ...result });
  }));

  api.post('/fs/upload', async (req, res) => {
    let tmpPath = null;
    try {
      const dir = files.expandUserPath(req.query.path || '');
      const name = files.sanitizeFileName(req.query.name || 'upload.bin');
      const dirStat = await fsp.stat(dir);
      if (!dirStat.isDirectory()) throw httpError(400, 'Целевой путь не является папкой');
      const declared = Number(req.headers['content-length'] || 0);
      if (Number.isFinite(declared) && declared > MAX_UPLOAD) throw httpError(413, `Файл больше ${humanSize(MAX_UPLOAD)}`);
      const target = path.join(dir, name);
      const existing = await files.statOrNull(target);
      if (existing && existing.isDirectory()) throw httpError(409, 'В папке уже есть папка с таким именем');
      let backupPath = null;
      if (existing) backupPath = await files.backupPath(target, { tag: 'before-overwrite' });
      tmpPath = path.join(dir, `.oc-upload-${crypto.randomBytes(5).toString('hex')}.part`);
      let bytes = 0;
      const limiter = new Transform({
        transform(chunk, enc, cb) {
          bytes += chunk.length;
          if (bytes > MAX_UPLOAD) cb(Object.assign(new Error('Слишком большой файл'), { code: 'TOO_LARGE' }));
          else cb(null, chunk);
        },
      });
      await pipeline(req, limiter, fs.createWriteStream(tmpPath));
      if (existing) {
        try {
          await fsp.unlink(target);
        } catch {}
      }
      await fsp.rename(tmpPath, target);
      tmpPath = null;
      logInfo(`upload: ${name} (${humanSize(bytes)}) → ${dir}`);
      res.json({ ok: true, path: target, name, size: bytes, backupPath, overwritten: Boolean(existing) });
    } catch (err) {
      if (tmpPath) {
        try {
          await fsp.unlink(tmpPath);
        } catch {}
      }
      if (res.headersSent) {
        try {
          res.end();
        } catch {}
        return;
      }
      const code = err?.code === 'TOO_LARGE' ? 413 : Number.isInteger(err?.status) ? err.status : 500;
      logWarn(`upload ошибка: ${err?.message || err}`);
      res.status(code).json({ ok: false, error: String(err?.message || err) });
    }
  });

  app.use('/api', api);

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'Не найдено' });
    res.status(404).type('text/plain; charset=utf-8').send('Не найдено');
  });

  // Обработчик ошибок
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ ok: false, error: 'Некорректный JSON в теле запроса' });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ ok: false, error: 'Слишком большой запрос' });
    }
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) logWarn(`API ошибка ${req.method} ${req.path}: ${err?.message || err}`);
    // Ошибки файловой системы (ENOENT, EACCES и т.п.) отдаём как 404/403
    let finalStatus = status;
    let message = String(err?.message || err);
    if (!Number.isInteger(err?.status) && err && typeof err.code === 'string') {
      if (err.code === 'ENOENT') {
        finalStatus = 404;
        message = 'Файл или папка не найдены';
      } else if (err.code === 'EACCES' || err.code === 'EPERM') {
        finalStatus = 403;
        message = 'Нет доступа: ' + message;
      } else if (err.code === 'EEXIST') {
        finalStatus = 409;
      }
    }
    res.status(finalStatus).json({ ok: false, error: message });
  });

  return app;
}

/**
 * Запуск HTTP-сервера с повторами при EADDRINUSE (актуально при перезапуске моста).
 */
export async function listenWithRetry(app, port, host, { attempts = 30, delayMs = 250 } = {}) {
  for (let i = 0; i < attempts; i++) {
    try {
      return await new Promise((resolve, reject) => {
        const server = app.listen(port, host);
        const onError = (err) => {
          server.removeListener('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          server.removeListener('error', onError);
          resolve(server);
        };
        server.once('error', onError);
        server.once('listening', onListening);
      });
    } catch (err) {
      if (err && err.code === 'EADDRINUSE' && i < attempts - 1) {
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw new Error('Не удалось занять порт ' + port);
}
