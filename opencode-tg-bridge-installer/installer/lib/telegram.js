// Прямые запросы к Telegram Bot API с подбором рабочего IP (РФ: DNS может отдавать заблокированный адрес).
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

const FALLBACK_IPS = ['149.154.167.220', '149.154.167.221'];
const HOST = 'api.telegram.org';
let endpointCache = null; // { ip, family, at }

export class TelegramError extends Error {
  constructor(message, code, description) {
    super(message);
    this.name = 'TelegramError';
    this.code = code || 0;
    this.description = description || '';
  }
}

function rawTelegramRequest({ host, servername, family, token, method, bodyStr, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    let req;
    try {
      req = https.request(
        {
          host,
          port: 443,
          method: 'POST',
          path: `/bot${token}/${method}`,
          servername: servername || undefined,
          family: family || undefined,
          headers: {
            Host: HOST,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(bodyStr),
            Accept: 'application/json',
            'User-Agent': 'OpenCode-TG-Bridge-Installer/1.0',
          },
          timeout: timeoutMs,
        },
        (res) => {
          const chunks = [];
          let total = 0;
          res.on('data', (c) => {
            total += c.length;
            if (total <= 1024 * 1024) chunks.push(c);
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json = null;
            try {
              json = text ? JSON.parse(text) : null;
            } catch {}
            done(resolve, { status: res.statusCode || 0, json, text });
          });
          res.on('error', (err) => done(reject, err));
        }
      );
    } catch (err) {
      reject(err);
      return;
    }
    req.on('timeout', () => req.destroy(new Error('Таймаут подключения к api.telegram.org')));
    req.on('error', (err) => done(reject, err));
    req.end(bodyStr);
  });
}

function probeTelegramIp(ip, family, token, timeoutMs = 3200) {
  return new Promise((resolve) => {
    let done = false;
    let req;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try {
        req?.destroy();
      } catch {}
      resolve(ok);
    };
    try {
      req = https.request(
        {
          host: ip,
          family,
          port: 443,
          servername: HOST,
          path: `/bot${token}/getMe`,
          method: 'GET',
          headers: { Host: HOST, Connection: 'close' },
          timeout: timeoutMs,
        },
        (res) => {
          res.resume();
          // 2xx/4xx — IP и TLS работают (просто токен/метод могли не подойти)
          finish(res.statusCode >= 200 && res.statusCode < 500);
        }
      );
    } catch {
      finish(false);
      return;
    }
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
      finish(false);
    });
    req.on('error', () => finish(false));
    req.end();
  });
}

/** Подбирает рабочий IP для api.telegram.org: TELEGRAM_API_IP → DNS → резервные адреса (параллельно). */
async function selectTelegramEndpoint(token) {
  const now = Date.now();
  if (endpointCache && now - endpointCache.at < 90000) return endpointCache;
  const candidates = [];
  const add = (ip, family) => {
    const clean = String(ip || '').trim();
    const fam = typeof family === 'number' ? family : net.isIP(clean);
    if (!fam || !clean) return;
    if (candidates.some((c) => c.ip === clean)) return;
    candidates.push({ ip: clean, family: fam });
  };
  const explicit = String(process.env.TELEGRAM_API_IP || '').trim();
  if (explicit) add(explicit, net.isIP(explicit));
  try {
    const resolved = await dns.promises.lookup(HOST, { all: true, verbatim: true });
    for (const a of resolved.filter((x) => x.family === 4)) add(a.address, 4);
    for (const a of resolved.filter((x) => x.family !== 4)) add(a.address, a.family);
  } catch {}
  for (const ip of FALLBACK_IPS) add(ip, 4);
  if (!candidates.length) return null;
  const winner = await new Promise((resolve) => {
    let pending = candidates.length;
    let settled = false;
    for (const cand of candidates) {
      probeTelegramIp(cand.ip, cand.family, token, 3200).then((ok) => {
        if (settled) return;
        if (ok) {
          settled = true;
          resolve(cand);
        } else if (--pending === 0) {
          settled = true;
          resolve(null);
        }
      });
    }
  });
  if (winner) {
    endpointCache = { ip: winner.ip, family: winner.family, at: Date.now() };
    return endpointCache;
  }
  return null;
}

/**
 * Вызывает метод Bot API через подобранный рабочий IP (SNI api.telegram.org).
 * Ответы Telegram (даже с ok:false) считаются окончательными и не повторяются на других IP.
 */
export async function telegramCall(token, method, body = {}, opts = {}) {
  const tokenStr = String(token || '').trim();
  if (!tokenStr) throw new TelegramError('Токен бота не указан', 0, 'empty token');
  const bodyStr = JSON.stringify(body || {});
  const timeoutMs = Number(opts.timeoutMs) || 9000;
  let lastErr = null;
  for (let pass = 0; pass < 2; pass++) {
    const endpoint = await selectTelegramEndpoint(tokenStr);
    const attempts = [];
    if (endpoint) attempts.push({ host: endpoint.ip, family: endpoint.family, servername: HOST });
    attempts.push({ host: HOST, servername: undefined });
    for (const ip of FALLBACK_IPS) attempts.push({ host: ip, family: 4, servername: HOST });
    const seen = new Set();
    for (const attempt of attempts) {
      const key = attempt.host + '|' + (attempt.servername || '');
      if (seen.has(key)) continue;
      seen.add(key);
      let res;
      try {
        res = await rawTelegramRequest({ ...attempt, token: tokenStr, method, bodyStr, timeoutMs });
      } catch (err) {
        lastErr = err;
        continue;
      }
      const json = res.json;
      if (json && typeof json === 'object' && json.ok === true) return json.result;
      if (json && typeof json === 'object' && json.ok === false) {
        const desc = String(json.description || 'Telegram API error');
        const code = Number(json.error_code) || res.status || 0;
        throw new TelegramError(desc, code, desc);
      }
      lastErr = new Error('Неожиданный ответ Telegram (HTTP ' + res.status + ')');
    }
    // Ни один адрес не ответил — сбрасываем кеш и пробуем подобрать IP заново
    endpointCache = null;
  }
  const reason = lastErr && lastErr.message ? lastErr.message : 'сеть недоступна';
  throw new TelegramError('Нет связи с api.telegram.org: ' + reason, 0, reason);
}

export function isTelegramNetworkError(err) {
  return err && err.name === 'TelegramError' && !err.code;
}

export function isValidTokenFormat(token) {
  return /^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(String(token || '').trim());
}

export function normalizeBot(me) {
  if (!me || typeof me !== 'object') return null;
  return {
    id: me.id,
    is_bot: Boolean(me.is_bot),
    first_name: String(me.first_name || ''),
    last_name: String(me.last_name || ''),
    username: String(me.username || ''),
    can_join_groups: Boolean(me.can_join_groups),
    can_read_all_group_messages: Boolean(me.can_read_all_group_messages),
    supports_inline_queries: Boolean(me.supports_inline_queries),
  };
}

export async function getMe(token, opts = {}) {
  const me = await telegramCall(token, 'getMe', {}, opts);
  return normalizeBot(me);
}

export async function sendMessage(token, chatId, text, opts = {}) {
  const payload = {
    chat_id: chatId,
    text: String(text || ''),
    disable_web_page_preview: true,
  };
  if (opts.replyMarkup) payload.reply_markup = opts.replyMarkup;
  if (opts.parseMode) payload.parse_mode = opts.parseMode;
  return telegramCall(token, 'sendMessage', payload, opts);
}

export function friendlyTelegramError(err) {
  if (!err) return 'Неизвестная ошибка Telegram';
  const desc = String(err.description || err.message || '');
  const code = Number(err.code) || 0;
  const low = desc.toLowerCase();
  if (code === 401 || low.includes('unauthorized')) {
    return 'Telegram отклонил токен (Unauthorized). Скопируйте токен из @BotFather ещё раз.';
  }
  if (code === 404 || low.includes('not found')) {
    if (low.includes('chat')) return 'Чат не найден. Проверьте ALLOWED_USER_ID и отправьте боту /start.';
    return 'Метод или токен не найдены. Проверьте токен от @BotFather.';
  }
  if (low.includes("can't initiate conversation") || low.includes('bot was blocked') || low.includes('user is deactivated')) {
    return 'Бот ещё не может написать вам первым: откройте бота в Telegram и нажмите /start, затем повторите.';
  }
  if (low.includes('chat not found')) {
    return 'Чат не найден: проверьте ALLOWED_USER_ID и отправьте боту /start.';
  }
  if (low.includes('too many requests') || code === 429) {
    return 'Слишком много запросов к Telegram. Подождите несколько секунд и повторите.';
  }
  if (!code) {
    return 'Не удалось связаться с api.telegram.org. Проверьте интернет или укажите прокси/IP в .env.';
  }
  return 'Ошибка Telegram' + (code ? ' (' + code + ')' : '') + ': ' + desc;
}
