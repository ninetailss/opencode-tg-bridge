// Клиент локального REST API OpenCode v2 (2.5.x) и SSE-потока событий.
// Авторизация: Basic opencode:<password> из service.json (или OPENCODE_PASSWORD).
// Сервер определяется из OPENCODE_URL, а при недоступности — из фонового сервиса
// ~/.local/state/opencode/service.json (OpenCode Desktop/CLI v2).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVICE_JSON_PATHS = [path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json')];

export class OpenCodeError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'OpenCodeError';
    this.status = status;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function basicAuth(password) {
  return 'Basic ' + Buffer.from('opencode:' + String(password || ''), 'utf8').toString('base64');
}

function cleanUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export function readServiceInfo() {
  for (const file of SERVICE_JSON_PATHS) {
    try {
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (json && json.url) {
        return { url: cleanUrl(json.url), password: json.password ? String(json.password) : '', pid: json.pid || null, version: json.version || null };
      }
    } catch {}
  }
  return null;
}

function describeNetError(err) {
  if (!err) return 'unknown error';
  const cause = err.cause;
  if (cause) {
    if (cause.code) return `${cause.code}`;
    if (cause.message) return cause.message;
  }
  return err.message || String(err);
}

export class OpenCodeClient {
  constructor({ getConfig, log }) {
    this.getConfig = getConfig;
    this.log = typeof log === 'function' ? log : () => {};
    this.cache = null;
    this.cacheAt = 0;
  }

  invalidate() {
    this.cache = null;
    this.cacheAt = 0;
  }

  async probe(candidate) {
    const headers = {};
    if (candidate.password) headers.Authorization = basicAuth(candidate.password);
    let resp;
    try {
      resp = await fetch(candidate.url + '/api/info', { headers, signal: AbortSignal.timeout(2500) });
    } catch {
      return { ok: false, unreachable: true };
    }
    if (resp.status === 401 || resp.status === 403) return { ok: false, unauthorized: true };
    if (!resp.ok) return { ok: false };
    let info;
    try {
      info = await resp.json();
    } catch {
      return { ok: false };
    }
    if (!info || info.version === undefined) return { ok: false };
    return { ok: true, info };
  }

  async resolve(force = false) {
    if (!force && this.cache && Date.now() - this.cacheAt < 5000) return this.cache;
    const cfg = this.getConfig();
    const svc = readServiceInfo();
    const envUrl = cleanUrl(cfg.opencodeUrl);
    const candidates = [];
    if (envUrl) {
      let password = cfg.opencodePassword;
      if (!password && svc && cleanUrl(svc.url) === envUrl) password = svc.password;
      candidates.push({ url: envUrl, password, source: 'env' });
    }
    if (svc && svc.url && cleanUrl(svc.url) !== envUrl) {
      candidates.push({ url: svc.url, password: cfg.opencodePassword || svc.password, source: 'service.json' });
    }
    for (const cand of candidates) {
      let res = await this.probe(cand);
      if (!res.ok && res.unauthorized) {
        const alt = svc && svc.password ? svc.password : cfg.opencodePassword;
        if (alt && alt !== cand.password) {
          const retry = await this.probe({ ...cand, password: alt });
          if (retry.ok) {
            res = retry;
            cand.password = alt;
          }
        }
      }
      if (res.ok) {
        if (this.cache && this.cache.url !== cand.url) {
          this.log('INFO', `OpenCode сервер изменён: ${this.cache.url} → ${cand.url} (${cand.source})`);
        }
        this.cache = {
          url: cand.url,
          password: cand.password,
          source: cand.source,
          info: res.info,
          version: res.info.version,
          pid: res.info.pid || null,
        };
        this.cacheAt = Date.now();
        return this.cache;
      }
    }
    throw new OpenCodeError('OpenCode-сервер недоступен. Убедитесь, что OpenCode запущен, или проверьте OPENCODE_URL в .env', 0);
  }

  async request(method, apiPath, { body, timeoutMs = 30000 } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      let srv;
      try {
        srv = await this.resolve(attempt > 0);
      } catch (err) {
        lastErr = err;
        if (attempt === 0) continue;
        throw err;
      }
      const headers = { Accept: 'application/json' };
      if (srv.password) headers.Authorization = basicAuth(srv.password);
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      let resp;
      try {
        resp = await fetch(srv.url + apiPath, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        lastErr = new OpenCodeError(`Сетевая ошибка OpenCode (${describeNetError(err)})`, 0);
        this.invalidate();
        // Таймаут не-GET запроса неоднозначен: OpenCode мог уже принять промпт. Повтор его задвоит.
        if (method !== 'GET' && (err?.name === 'TimeoutError' || err?.name === 'AbortError')) throw lastErr;
        continue;
      }
      if (resp.status === 401 || resp.status === 403) {
        lastErr = new OpenCodeError('OpenCode: ошибка авторизации (проверьте OPENCODE_PASSWORD)', resp.status);
        this.invalidate();
        continue;
      }
      const text = await resp.text();
      let data = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
      if (!resp.ok) {
        const msg = (data && (data.message || (data.error && data.error.message))) || text.slice(0, 300) || `HTTP ${resp.status}`;
        throw new OpenCodeError(`OpenCode API ${resp.status}: ${String(msg).slice(0, 500)}`, resp.status);
      }
      return data;
    }
    throw lastErr || new OpenCodeError('OpenCode недоступен', 0);
  }

  async getInfo() {
    const srv = await this.resolve();
    return srv.info;
  }

  async listProjects() {
    const data = await this.request('GET', '/api/project');
    return Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
  }

  async resolveLocation(directory) {
    const qs = directory ? `?location%5Bdirectory%5D=${encodeURIComponent(directory)}` : '';
    return this.request('GET', '/api/location' + qs);
  }

  async listSessions({ directory, limit = 7, order = 'desc', cursor } = {}) {
    const qs = new URLSearchParams();
    qs.set('limit', String(limit));
    if (cursor) {
      qs.set('cursor', String(cursor));
    } else {
      qs.set('order', order);
      if (directory) qs.set('directory', directory);
    }
    const data = await this.request('GET', '/api/session?' + qs.toString());
    return { items: Array.isArray(data?.data) ? data.data : [], cursor: data?.cursor || null };
  }

  async listModels(directory) {
    const qs = directory ? `?location%5Bdirectory%5D=${encodeURIComponent(directory)}` : '';
    const data = await this.request('GET', '/api/model' + qs);
    return Array.isArray(data?.data) ? data.data : [];
  }

  async getDefaultModel(directory) {
    const qs = directory ? `?location%5Bdirectory%5D=${encodeURIComponent(directory)}` : '';
    const data = await this.request('GET', '/api/model/default' + qs);
    return data?.data ?? null;
  }

  async switchAgent(sessionID, agent) {
    await this.request('POST', `/api/session/${encodeURIComponent(sessionID)}/agent`, { body: { agent: String(agent) } });
  }

  async switchModel(sessionID, model) {
    const clean = { providerID: String(model.providerID), id: String(model.id) };
    if (model.variant) clean.variant = String(model.variant);
    await this.request('POST', `/api/session/${encodeURIComponent(sessionID)}/model`, { body: { model: clean } });
  }

  async getSessionDiff(sessionID, { from, to, context } = {}) {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    if (context !== undefined && context !== null && context !== '') qs.set('context', String(context));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const data = await this.request('GET', `/api/session/${encodeURIComponent(sessionID)}/diff${suffix}`);
    return Array.isArray(data?.data) ? data.data : [];
  }

  async getSession(sessionID) {
    const data = await this.request('GET', '/api/session/' + encodeURIComponent(sessionID));
    return data?.data ?? data;
  }

  async createSession({ directory, title, agent, model } = {}) {
    const body = {};
    if (title) body.title = title;
    if (agent) body.agent = agent;
    if (model && model.providerID && model.id) {
      body.model = { providerID: model.providerID, id: model.id, ...(model.variant ? { variant: model.variant } : {}) };
    }
    if (directory) body.location = { directory };
    const data = await this.request('POST', '/api/session', { body });
    return data?.data ?? data;
  }

  async deleteSession(sessionID) {
    await this.request('DELETE', '/api/session/' + encodeURIComponent(sessionID));
  }

  async prompt(sessionID, text, files) {
    const body = { text };
    if (Array.isArray(files) && files.length) body.files = files;
    const data = await this.request('POST', `/api/session/${encodeURIComponent(sessionID)}/prompt`, { body });
    return data?.data ?? data;
  }

  async interrupt(sessionID) {
    const data = await this.request('POST', `/api/session/${encodeURIComponent(sessionID)}/interrupt`);
    return data?.data ?? data ?? {};
  }

  async listMessages(sessionID, { limit = 30, order = 'desc' } = {}) {
    const data = await this.request('GET', `/api/session/${encodeURIComponent(sessionID)}/message?limit=${Number(limit)}&order=${encodeURIComponent(order)}`);
    return { items: Array.isArray(data?.data) ? data.data : [], cursor: data?.cursor || null };
  }

  async listActiveSessions({ timeoutMs } = {}) {
    const data = await this.request('GET', '/api/session/active', timeoutMs ? { timeoutMs } : {});
    return data?.data && typeof data.data === 'object' ? data.data : {};
  }

  async listPendingPermissions(directory) {
    const qs = directory ? `?location%5Bdirectory%5D=${encodeURIComponent(directory)}` : '';
    const data = await this.request('GET', '/api/permission/request' + qs);
    return Array.isArray(data?.data) ? data.data : [];
  }

  async replyPermission(sessionID, requestID, decision) {
    await this.request(
      'POST',
      `/api/session/${encodeURIComponent(sessionID)}/permission/${encodeURIComponent(requestID)}/reply`,
      { body: { decision } }
    );
  }

  async listAgents(directory) {
    const qs = directory ? `?location%5Bdirectory%5D=${encodeURIComponent(directory)}` : '';
    const data = await this.request('GET', '/api/agent' + qs);
    return Array.isArray(data?.data) ? data.data : [];
  }

  async listForms(sessionID) {
    const data = await this.request('GET', `/api/session/${encodeURIComponent(sessionID)}/form`);
    return Array.isArray(data?.data) ? data.data : [];
  }

  async replyForm(sessionID, formID, answer) {
    await this.request(
      'POST',
      `/api/session/${encodeURIComponent(sessionID)}/form/${encodeURIComponent(formID)}/reply`,
      { body: { answer } }
    );
  }

  async cancelForm(sessionID, formID, message) {
    const qs = message ? `?message=${encodeURIComponent(message)}` : '';
    await this.request('DELETE', `/api/session/${encodeURIComponent(sessionID)}/form/${encodeURIComponent(formID)}${qs}`);
  }
}

/**
 * Бесконечный цикл SSE /api/event с переподключением.
 * Поток "volatile": при обрыве события теряются, поэтому после переподключения
 * бот добирает актуальные запросы разрешений через REST.
 */
export async function runEventLoop({ client, log, onEvent, onConnected, onConnectionError, signal }) {
  const STALL_MS = 5 * 60 * 1000;
  const stopped = () => Boolean(signal && signal.aborted);
  let backoff = 1000;
  let lastErrorLog = 0;
  const safeCall = (fn, arg, label) => {
    try {
      const p = fn(arg);
      if (p && typeof p.catch === 'function') {
        p.catch((err) => log('ERROR', `${label}: ${err?.message || err}`));
      }
    } catch (err) {
      log('ERROR', `${label}: ${err?.message || err}`);
    }
  };

  while (!stopped()) {
    let stallTimer = null;
    const conn = new AbortController();
    const onOuterAbort = () => conn.abort();
    const armStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        log('INFO', `SSE: нет данных от OpenCode ${STALL_MS / 1000} с, переподключаюсь`);
        conn.abort();
      }, STALL_MS);
    };
    if (signal) signal.addEventListener('abort', onOuterAbort, { once: true });
    try {
      const srv = await client.resolve(false);
      const headers = { Accept: 'text/event-stream' };
      if (srv.password) headers.Authorization = basicAuth(srv.password);
      let resp;
      try {
        armStall();
        resp = await fetch(srv.url + '/api/event', { headers, signal: conn.signal });
      } catch (err) {
        if (stopped()) break;
        throw new Error(describeNetError(err));
      }
      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }
      backoff = 1000;
      log('INFO', `SSE подключён к OpenCode: ${srv.url} (v${srv.version})`);
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for await (const chunk of resp.body) {
          if (stopped()) break;
          armStall();
          buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
          let idx;
          while ((idx = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const dataLines = [];
            for (const line of frame.split('\n')) {
              if (!line || line.startsWith(':')) continue;
              if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
            }
            if (!dataLines.length) continue;
            let ev;
            try {
              ev = JSON.parse(dataLines.join('\n'));
            } catch {
              log('WARN', 'SSE: не удалось разобрать JSON события');
              continue;
            }
            if (!ev || typeof ev.type !== 'string') continue;
            if (ev.type === 'server.connected') {
              if (onConnected) safeCall(onConnected, ev, 'onConnected');
              continue;
            }
            if (onEvent) safeCall(onEvent, ev, `Обработчик события ${ev.type}`);
          }
        }
      } catch (err) {
        if (stopped()) break;
        throw new Error(describeNetError(err));
      }
      if (!stopped()) {
        const now = Date.now();
        if (now - lastErrorLog > 15000) {
          lastErrorLog = now;
          log('WARN', 'SSE-поток OpenCode завершился, переподключаюсь…');
        }
      }
    } catch (err) {
      if (stopped()) break;
      const now = Date.now();
      if (now - lastErrorLog > 15000) {
        lastErrorLog = now;
        log('WARN', `SSE недоступен: ${err?.message || err}. Повтор через ${Math.round(backoff / 1000)} с`);
      }
      if (typeof onConnectionError === 'function') safeCall(onConnectionError, err, 'onConnectionError');
      client.invalidate();
    } finally {
      clearTimeout(stallTimer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
    const until = Date.now() + backoff;
    while (Date.now() < until && !stopped()) {
      await sleep(Math.min(200, until - Date.now()));
    }
    backoff = Math.min(Math.round(backoff * 1.7), 10000);
  }
}
