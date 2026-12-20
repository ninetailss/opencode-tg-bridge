// Сетевой слой Telegram Bot API: выбор рабочего IP для api.telegram.org
// (в РФ DNS может отдавать заблокированный 149.154.166.110, при этом 149.154.167.220 доступен)
// и опциональный HTTP/HTTPS-прокси через TELEGRAM_PROXY_URL.
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { HttpsProxyAgent } from 'https-proxy-agent';

export const TELEGRAM_API_HOST = 'api.telegram.org';
// Известные адреса Bot API (резервные, если DNS-адреса недоступны)
export const TELEGRAM_FALLBACK_IPS = ['149.154.167.220'];

function probeIp(ip, family, token, timeoutMs = 3500) {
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
          servername: TELEGRAM_API_HOST,
          path: `/bot${token}/getMe`,
          method: 'GET',
          headers: { Host: TELEGRAM_API_HOST, Connection: 'close' },
          timeout: timeoutMs,
          rejectUnauthorized: true,
        },
        (res) => {
          res.resume();
          // 200 — токен верный, 4xx — IP и TLS работают (просто токен/метод не подошли), главное, что API отвечает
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

/** Подбирает рабочий IP для api.telegram.org: TELEGRAM_API_IP → системный DNS → резервные адреса. */
export async function selectTelegramIp({ token, envIp, log }) {
  // Явно заданный IP проверяем первым
  const explicitIp = String(envIp || '').trim();
  if (explicitIp && net.isIP(explicitIp)) {
    const family = net.isIP(explicitIp);
    if (await probeIp(explicitIp, family, token)) {
      log?.('INFO', `Telegram API: выбран IP ${explicitIp} (TELEGRAM_API_IP)`);
      return { ip: explicitIp, family, source: 'TELEGRAM_API_IP' };
    }
    log?.('WARN', `Telegram API: IP ${explicitIp} из TELEGRAM_API_IP не ответил, подбираю автоматически`);
  }

  const candidates = [];
  const add = (ip, source) => {
    const clean = String(ip || '').trim();
    const family = net.isIP(clean);
    if (!family) return;
    if (candidates.some((c) => c.ip === clean)) return;
    candidates.push({ ip: clean, family, source });
  };
  try {
    const resolved = await dns.promises.lookup(TELEGRAM_API_HOST, { all: true, verbatim: true });
    for (const a of resolved.filter((x) => x.family === 4)) add(a.address, 'DNS');
    for (const a of resolved.filter((x) => x.family !== 4)) add(a.address, 'DNS');
  } catch {}
  for (const ip of TELEGRAM_FALLBACK_IPS) add(ip, 'резервный IP');
  if (!candidates.length) return null;

  // Проверяем все кандидаты параллельно: берём первый ответивший
  const winner = await new Promise((resolve) => {
    let pending = candidates.length;
    let settled = false;
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      probeIp(cand.ip, cand.family, token).then((ok) => {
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
    log?.('INFO', `Telegram API: выбран IP ${winner.ip} (${winner.source})`);
    return winner;
  }
  log?.('WARN', `Telegram API: ни один IP не ответил (${candidates.map((c) => c.ip).join(', ')})`);
  return null;
}

/** lookup для https.Agent: подменяет разрешение только для api.telegram.org. */
export function createTelegramLookup(ip, family) {
  return (hostname, options, callback) => {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    if (String(hostname).toLowerCase() === TELEGRAM_API_HOST) {
      if (options && options.all) {
        return callback(null, [{ address: ip, family }]);
      }
      return callback(null, ip, family);
    }
    return dns.lookup(hostname, options, callback);
  };
}

function maskProxyUrl(proxyUrl) {
  return String(proxyUrl).replace(/\/\/[^@/]*@/, '//***@');
}

/**
 * Готовит HTTP-агент для grammy/node-fetch:
 * - TELEGRAM_PROXY_URL задан → HttpsProxyAgent (HTTP/HTTPS-прокси);
 * - иначе подбирается рабочий IP и создаётся https.Agent с подменой DNS для api.telegram.org.
 */
export async function prepareTelegramAgent({ token, proxyUrl, envIp, log }) {
  if (proxyUrl) {
    log?.('INFO', `Telegram API: используется прокси ${maskProxyUrl(proxyUrl)}`);
    return { agent: new HttpsProxyAgent(proxyUrl), mode: 'proxy' };
  }
  const selected = await selectTelegramIp({ token, envIp, log });
  if (!selected) return { agent: undefined, mode: 'dns' };
  const agent = new https.Agent({
    keepAlive: true,
    lookup: createTelegramLookup(selected.ip, selected.family),
  });
  return { agent, mode: 'ip', ip: selected.ip, family: selected.family };
}
