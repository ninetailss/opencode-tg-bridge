// Автоматический публичный HTTPS-туннель для веб-приложения (порт WEBAPP_PORT).
// Если в .env не задан статический WEBAPP_PUBLIC_URL:
//   1) cloudflared tunnel --url http://127.0.0.1:PORT (QUIC; при неудаче --protocol http2;
//      при наличии proxy-переменных — дополнительно http2 без них);
//   2) если cloudflared не найден или не выдал URL за 15 с — резервный SSH Pinggy:
//      ssh -i ~/.config/opencode/tg-bridge-ssh/id_ed25519 -o BatchMode=yes -o IdentitiesOnly=yes
//          -p 443 -R0:127.0.0.1:PORT a.pinggy.io (при недоступности 443 — порт 80).
//      Pinggy отклоняет без ключа (просит пароль), поэтому ключ ed25519 генерируется один раз.
// URL парсится из stdout/stderr, хранится в состоянии моста (store.state.tunnel),
// при обрыве процесс перезапускается, ссылка обновляется, onUrlChange уведомляет бота.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

const DEFAULT_TIMINGS = {
  cloudflaredUrlTimeoutMs: 15000,
  sshUrlTimeoutMs: 15000,
  retryDelayMs: 2000,
  failureDelayMs: 5000,
  killGraceMs: 1200,
  forceTimeoutMs: 60000,
  forcePollMs: 100,
};

const PROXY_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];
const PINGGY_PORTS = [443, 80];
const PINGGY_ARGS = (port, keyPath, sshPort = 443) => [
  '-T',
  ...(keyPath ? ['-i', keyPath, '-o', 'IdentitiesOnly=yes'] : []),
  '-o', 'BatchMode=yes',
  '-o', 'PreferredAuthentications=publickey',
  '-o', 'StrictHostKeyChecking=no',
  '-o', 'ConnectTimeout=10',
  '-o', 'ServerAliveInterval=30',
  '-p', String(sshPort),
  `-R0:127.0.0.1:${port}`,
  'a.pinggy.io',
];

export function normalizeTunnelUrl(url) {
  const s = String(url || '').trim().replace(/\/+$/, '');
  return s;
}

/** Извлекает публичный https-URL туннеля из вывода процесса. */
export function extractTunnelUrl(text, provider) {
  const src = String(text || '');
  if (provider === 'cloudflared') {
    const m = src.match(/https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com\b/i);
    return m ? m[0] : null;
  }
  if (provider === 'pinggy') {
    const re = /https:\/\/[a-z0-9][a-z0-9.-]*\.(?:pinggy\.link|pinggy\.online|pinggy\.dev|pinggy\.net|pinggy-free\.link)\b/gi;
    const found = [];
    let m;
    while ((m = re.exec(src))) {
      if (!found.includes(m[0])) found.push(m[0]);
    }
    if (found.length) {
      // Pinggy печатает два адреса одного туннеля: run.pinggy-free.link обычно основной.
      const primary = found.find((u) => /\.run\.pinggy-free\.link$/i.test(u));
      return primary || found[0];
    }
    // Общий случай: pinggy может использовать другой поддомен
    const generic = /https:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?::\d+)?/gi;
    while ((m = generic.exec(src))) {
      try {
        const u = new URL(m[0]);
        if (/pinggy/i.test(u.hostname) && !/^(www\.|dashboard\.|docs\.|api\.)?pinggy\.io$/i.test(u.hostname)) return m[0];
      } catch {}
    }
  }
  return null;
}

function isExecutableFile(p) {
  try {
    return Boolean(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function findInPath(name) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'win32') {
    const exts = String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean);
    for (const dir of dirs) {
      for (const ext of exts) {
        const cand = path.join(dir, name + ext);
        if (isExecutableFile(cand)) return cand;
      }
      const plain = path.join(dir, name);
      if (/\.(exe|cmd|bat|com)$/i.test(plain) && isExecutableFile(plain)) return plain;
    }
  } else {
    for (const dir of dirs) {
      const cand = path.join(dir, name);
      if (isExecutableFile(cand)) return cand;
    }
  }
  return null;
}

/** Поиск бинарника: env override → типовые каталоги установки → PATH. */
export function findTunnelBinary(name) {
  const envKey = name === 'cloudflared' ? 'CLOUDFLARED_PATH' : name === 'ssh' ? 'SSH_PATH' : name === 'ssh-keygen' ? 'SSH_KEYGEN_PATH' : null;
  if (envKey && process.env[envKey] && isExecutableFile(process.env[envKey])) return process.env[envKey];
  const home = os.homedir();
  const candidates = [];
  if (name === 'cloudflared') {
    if (process.platform === 'win32') {
      if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'cloudflared', 'cloudflared.exe'));
      if (process.env.ProgramFiles) candidates.push(path.join(process.env.ProgramFiles, 'cloudflared', 'cloudflared.exe'));
      if (process.env['ProgramFiles(x86)']) candidates.push(path.join(process.env['ProgramFiles(x86)'], 'cloudflared', 'cloudflared.exe'));
      if (process.env.ProgramData) candidates.push(path.join(process.env.ProgramData, 'chocolatey', 'bin', 'cloudflared.exe'));
      if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'));
      candidates.push(path.join(home, 'scoop', 'shims', 'cloudflared.exe'));
    } else {
      candidates.push('/usr/local/bin/cloudflared', '/usr/bin/cloudflared', '/opt/homebrew/bin/cloudflared', '/snap/bin/cloudflared', '/usr/local/sbin/cloudflared', path.join(home, '.local/bin/cloudflared'));
    }
  } else if (name === 'ssh') {
    if (process.platform === 'win32') {
      candidates.push(path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe'));
    } else {
      candidates.push('/usr/bin/ssh', '/usr/local/bin/ssh', '/opt/homebrew/bin/ssh');
    }
  } else if (name === 'ssh-keygen') {
    if (process.platform === 'win32') {
      candidates.push(path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh-keygen.exe'));
    } else {
      candidates.push('/usr/bin/ssh-keygen', '/usr/local/bin/ssh-keygen', '/opt/homebrew/bin/ssh-keygen');
    }
  }
  for (const c of candidates) if (isExecutableFile(c)) return c;
  return findInPath(name);
}

function defaultKillTree(child) {
  if (!child) return;
  const pid = child.pid;
  try {
    if (process.platform === 'win32' && pid) {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => {
        try { child.kill(); } catch {}
      });
      return;
    }
    try { child.kill('SIGTERM'); } catch {}
    const timer = setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      } catch {}
    }, 1200);
    timer.unref?.();
  } catch {
    try { child.kill(); } catch {}
  }
}

export class TunnelManager {
  constructor({ getConfig, store, log, onUrlChange, findBinary, spawnImpl, killTreeImpl, timings, sshKeyDir, ensureSshKey } = {}) {
    this.getConfig = typeof getConfig === 'function' ? getConfig : () => ({});
    this.store = store || null;
    this.log = typeof log === 'function' ? log : () => {};
    this.onUrlChange = typeof onUrlChange === 'function' ? onUrlChange : null;
    this.findBinary = typeof findBinary === 'function' ? findBinary : (name) => findTunnelBinary(name);
    this.spawnImpl = typeof spawnImpl === 'function' ? spawnImpl : spawn;
    this.killTreeImpl = typeof killTreeImpl === 'function' ? killTreeImpl : defaultKillTree;
    this.timings = { ...DEFAULT_TIMINGS, ...(timings || {}) };
    this.sshKeyDir = sshKeyDir || process.env.TG_BRIDGE_SSH_KEY_DIR || path.join(os.homedir(), '.config', 'opencode', 'tg-bridge-ssh');
    this._ensureSshKeyImpl = typeof ensureSshKey === 'function' ? ensureSshKey : null;
    this._sshKeyCache = null;
    this.stopped = true;
    this.generation = 0;
    this.proc = null;
    this.inflight = null;
    this.loopPromise = null;
    this.prefer = 'cloudflared';
    this._cycleAttempts = [];
    this.state = {
      mode: 'auto',
      status: 'idle',
      provider: null,
      protocol: null,
      url: null,
      pid: null,
      startedAt: null,
      updatedAt: null,
      lastError: null,
      attempts: [],
      retryAt: null,
    };
  }

  isStatic() {
    const cfg = this.getConfig() || {};
    return Boolean(normalizeTunnelUrl(cfg.publicUrl));
  }

  /** Актуальный публичный HTTPS-URL: статический WEBAPP_PUBLIC_URL или URL туннеля. */
  getPublicUrl() {
    const cfg = this.getConfig() || {};
    const staticUrl = normalizeTunnelUrl(cfg.publicUrl);
    if (staticUrl) return staticUrl;
    return this.state.url ? normalizeTunnelUrl(this.state.url) : '';
  }

  getInfo() {
    const cfg = this.getConfig() || {};
    const staticUrl = normalizeTunnelUrl(cfg.publicUrl);
    if (staticUrl) {
      return {
        ...this.state,
        mode: 'static',
        status: 'active',
        provider: 'static',
        protocol: null,
        url: staticUrl,
        pid: null,
        lastError: null,
        retryAt: null,
      };
    }
    return { ...this.state, mode: 'auto', attempts: Array.isArray(this.state.attempts) ? [...this.state.attempts] : [] };
  }

  _persist(patch, opts = {}) {
    const notify = typeof opts === 'boolean' ? opts : Boolean(opts.notify);
    const persist = typeof opts === 'boolean' ? true : opts.persist !== false;
    const oldUrl = this.getPublicUrl();
    this.state = { ...this.state, ...patch };
    if (persist && this.store && typeof this.store.update === 'function') {
      try {
        this.store.update((s) => {
          s.tunnel = {
            mode: this.isStatic() ? 'static' : 'auto',
            status: this.state.status,
            provider: this.state.provider,
            protocol: this.state.protocol,
            url: this.state.url,
            pid: this.state.pid,
            startedAt: this.state.startedAt,
            updatedAt: this.state.updatedAt,
            lastError: this.state.lastError,
          };
        });
      } catch (err) {
        this.log('WARN', 'Не удалось сохранить состояние туннеля: ' + (err?.message || err));
      }
    }
    if (notify) {
      const newUrl = this.getPublicUrl();
      if (newUrl !== oldUrl) {
        this.log('INFO', newUrl ? `Публичный HTTPS-туннель: ${newUrl}` : 'Публичный HTTPS-туннель недоступен — ссылка сброшена');
        if (this.onUrlChange) {
          try {
            const r = this.onUrlChange(newUrl, oldUrl, this.getInfo());
            if (r && typeof r.catch === 'function') r.catch((err) => this.log('WARN', 'onUrlChange: ' + (err?.message || err)));
          } catch (err) {
            this.log('WARN', 'onUrlChange: ' + (err?.message || err));
          }
        }
      }
    }
  }

  async _findBin(name) {
    try {
      const r = await this.findBinary(name);
      return r || null;
    } catch {
      return null;
    }
  }

  async start() {
    if (!this.stopped) return;
    const cfg = this.getConfig() || {};
    const staticUrl = normalizeTunnelUrl(cfg.publicUrl);
    if (staticUrl) {
      this._persist(
        { mode: 'static', status: 'active', provider: 'static', protocol: null, url: staticUrl, pid: null, startedAt: Date.now(), updatedAt: Date.now(), lastError: null, attempts: [], retryAt: null },
        { notify: false, persist: true }
      );
      this.log('INFO', `Туннель не требуется: задан статический WEBAPP_PUBLIC_URL=${staticUrl}`);
      return;
    }
    this.stopped = false;
    const gen = ++this.generation;
    this._cycleAttempts = [];
    // Сбрасываем устаревший URL от предыдущего запуска
    this._update({ mode: 'auto', status: 'starting', provider: null, protocol: null, url: null, pid: null, startedAt: Date.now(), updatedAt: null, lastError: null, attempts: [], retryAt: null }, { notify: false, persist: true });
    this.loopPromise = this._runLoop(gen).catch((err) => this.log('ERROR', 'Цикл туннеля завершился с ошибкой: ' + (err?.message || err)));
  }

  async stop() {
    this.stopped = true;
    this.generation++;
    const active = this.proc;
    const inflight = this.inflight;
    this.proc = null;
    this.inflight = null;
    if (inflight && inflight !== active) await this._killProcess(inflight);
    if (active) await this._killProcess(active);
    const loop = this.loopPromise;
    this.loopPromise = null;
    if (loop) {
      try { await Promise.race([loop, sleep(1500)]); } catch {}
    }
    const staticUrl = normalizeTunnelUrl((this.getConfig() || {}).publicUrl);
    if (staticUrl) {
      this._persist({ mode: 'static', status: 'active', provider: 'static', url: staticUrl, pid: null }, { notify: false, persist: true });
    } else {
      this._persist({ status: 'stopped', provider: null, protocol: null, url: null, pid: null, retryAt: null }, { notify: false, persist: false });
    }
  }

  /** Синхронное аварийное завершение дочернего процесса (для обработчика 'exit'). */
  killSync() {
    this.stopped = true;
    this.generation++;
    const handles = [this.proc, this.inflight].filter(Boolean);
    this.proc = null;
    this.inflight = null;
    for (const active of handles) {
      const child = active && active.child;
      if (!child) continue;
      try {
        if (process.platform === 'win32' && child.pid) {
          const ok = runTaskkillSync(child.pid);
          if (!ok) { try { child.kill(); } catch {} }
        } else {
          try { child.kill('SIGKILL'); } catch {}
        }
      } catch {
        try { child.kill(); } catch {}
      }
    }
  }

  async _killProcess(handle) {
    if (!handle || !handle.child) return;
    const child = handle.child;
    if (handle.exited) return;
    try { this.killTreeImpl(child); } catch { try { child.kill(); } catch {} }
    await Promise.race([handle.exitPromise, sleep(this.timings.killGraceMs)]);
    if (!handle.exited) {
      try { child.kill('SIGKILL'); } catch {}
      await Promise.race([handle.exitPromise, sleep(300)]);
    }
  }

  _exitText(info) {
    if (!info) return 'неизвестно';
    if (info.error) return info.error;
    const bits = [];
    if (info.code !== null && info.code !== undefined) bits.push('код ' + info.code);
    if (info.signal) bits.push('сигнал ' + info.signal);
    return bits.length ? bits.join(', ') : 'без кода';
  }

  _tail(text) {
    const s = String(text || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return (lines[lines.length - 1] || '').slice(0, 240);
  }

  async _runProcess({ gen, bin, args, env, provider, protocol, urlTimeoutMs }) {
    let child;
    try {
      child = this.spawnImpl(bin, args, { env: env || process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return { ok: false, error: 'не удалось запустить: ' + (err?.message || err) };
    }
    const handle = { child, provider, protocol, url: null, output: '', exited: false, exitInfo: null, exitPromise: null };
    handle.exitPromise = new Promise((resolve) => {
      let done = false;
      const finish = (info) => {
        if (done) return;
        done = true;
        handle.exited = true;
        handle.exitInfo = info;
        resolve(info);
      };
      if (!child || typeof child.once !== 'function') {
        finish({ code: null, signal: null, error: 'процесс не создан' });
        return;
      }
      child.once('error', (err) => finish({ code: null, signal: null, error: err?.code ? String(err.code) : String(err?.message || err) }));
      child.once('exit', (code, signal) => finish({ code, signal, error: null }));
      child.once('close', (code, signal) => finish({ code, signal, error: null }));
    });

    let resolveUrl;
    const urlPromise = new Promise((resolve) => { resolveUrl = resolve; });
    let urlFound = false;
    const onData = (chunk) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk ?? '');
      handle.output = (handle.output + text).slice(-20000);
      if (!urlFound) {
        const url = extractTunnelUrl(handle.output, provider);
        if (url) {
          urlFound = true;
          handle.url = normalizeTunnelUrl(url);
          resolveUrl(handle.url);
        }
      }
    };
    this.inflight = handle;
    try {
      if (child && child.stdout && typeof child.stdout.on === 'function') child.stdout.on('data', onData);
      if (child && child.stderr && typeof child.stderr.on === 'function') child.stderr.on('data', onData);
    } catch {}

    const timeoutMs = Math.max(10, Number(urlTimeoutMs) || 15000);
    const winner = await Promise.race([
      urlPromise.then((url) => ({ url })),
      handle.exitPromise.then((info) => ({ exited: true, info })),
      sleep(timeoutMs).then(() => ({ timeout: true })),
    ]);
    if (this.inflight === handle) this.inflight = null;

    if (winner.url) {
      handle.output = handle.output.slice(-6000);
      return { ok: true, handle };
    }
    const tail = this._tail(handle.output);
    if (!handle.exited) await this._killProcess(handle);
    if (winner.timeout) {
      return { ok: false, error: `не выдал URL за ${Math.round(timeoutMs / 1000)} с${tail ? ' — ' + tail : ''}` };
    }
    const info = winner.info || handle.exitInfo || {};
    return { ok: false, error: `процесс завершился (${this._exitText(info)})${tail ? ' — ' + tail : ''}` };
  }

  async _tryCloudflared(gen, cfg, target, bin) {
    const baseArgs = ['tunnel', '--url', target, '--no-autoupdate'];
    const hasProxy = PROXY_KEYS.some((k) => Boolean(process.env[k]));
    const attempts = [
      { name: 'quic', args: baseArgs, env: process.env },
      { name: 'http2', args: [...baseArgs, '--protocol', 'http2'], env: process.env },
    ];
    if (hasProxy) {
      const cleanEnv = { ...process.env };
      for (const k of PROXY_KEYS) delete cleanEnv[k];
      attempts.push({ name: 'http2-no-proxy', args: [...baseArgs, '--protocol', 'http2'], env: cleanEnv });
    }
    for (const att of attempts) {
      if (this.stopped || gen !== this.generation) return null;
      this.log('INFO', `Туннель: пробую cloudflared (${att.name}, ${Math.round(this.timings.cloudflaredUrlTimeoutMs / 1000)} с на URL)…`);
      this._update({ status: 'starting', provider: 'cloudflared', protocol: att.name, url: null, pid: null, retryAt: null }, { notify: false, persist: false });
      const res = await this._runProcess({
        gen, bin, args: att.args, env: att.env, provider: 'cloudflared', protocol: att.name,
        urlTimeoutMs: this.timings.cloudflaredUrlTimeoutMs,
      });
      if (this.stopped || gen !== this.generation) {
        if (res.ok) await this._killProcess(res.handle);
        return null;
      }
      if (res.ok) return res.handle;
      const msg = `cloudflared (${att.name}): ${res.error}`;
      this._cycleAttempts.push(msg);
      this._update({ attempts: [...this._cycleAttempts] }, { notify: false, persist: false });
      this.log('WARN', 'Туннель: ' + msg);
    }
    return null;
  }

  async _ensureSshKey() {
    if (this._ensureSshKeyImpl) return await this._ensureSshKeyImpl();
    if (this._sshKeyCache && isExecutableFile(this._sshKeyCache)) return this._sshKeyCache;
    const envKey = String(process.env.TG_BRIDGE_SSH_KEY || '').trim();
    const keyPath = envKey || path.join(this.sshKeyDir, 'id_ed25519');
    if (isExecutableFile(keyPath) && fs.statSync(keyPath).size > 0) {
      this._sshKeyCache = keyPath;
      return keyPath;
    }
    try {
      fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
      let keygen = await this._findBin('ssh-keygen');
      if (!keygen) keygen = findTunnelBinary('ssh-keygen');
      if (!keygen) {
        this.log('WARN', 'Туннель: ssh-keygen не найден — Pinggy без SSH-ключа не выдаст URL');
        return null;
      }
      const r = spawnSync(keygen, ['-t', 'ed25519', '-N', '', '-f', keyPath, '-q'], { windowsHide: true, stdio: 'ignore', timeout: 15000 });
      if (r && r.status === 0 && isExecutableFile(keyPath)) {
        try { fs.chmodSync(keyPath, 0o600); } catch {}
        this._sshKeyCache = keyPath;
        this.log('INFO', 'Туннель: сгенерирован постоянный SSH-ключ для Pinggy: ' + keyPath);
        return keyPath;
      }
      this.log('WARN', 'Туннель: не удалось сгенерировать SSH-ключ для Pinggy' + (r?.error ? ' (' + r.error.message + ')' : r?.status ? ' (код ' + r.status + ')' : ''));
    } catch (err) {
      this.log('WARN', 'Туннель: ошибка SSH-ключа для Pinggy: ' + (err?.message || err));
    }
    return null;
  }

  async _tryPinggy(gen, cfg, target, bin) {
    const keyPath = await this._ensureSshKey();
    for (const sshPort of PINGGY_PORTS) {
      if (this.stopped || gen !== this.generation) return null;
      const args = PINGGY_ARGS(cfg.port, keyPath, sshPort);
      this.log('INFO', `Туннель: пробую резервный SSH-туннель Pinggy (a.pinggy.io:${sshPort}${keyPath ? ', ключ ' + path.basename(keyPath) : ', без ключа'})…`);
      this._update({ status: 'starting', provider: 'pinggy', protocol: 'ssh', url: null, pid: null, retryAt: null }, { notify: false, persist: false });
      const res = await this._runProcess({
        gen, bin, args, env: process.env, provider: 'pinggy', protocol: 'ssh',
        urlTimeoutMs: this.timings.sshUrlTimeoutMs,
      });
      if (this.stopped || gen !== this.generation) {
        if (res.ok) await this._killProcess(res.handle);
        return null;
      }
      if (res.ok) return res.handle;
      const msg = `ssh pinggy :${sshPort} — ${res.error}`;
      this._cycleAttempts.push(msg);
      this._update({ attempts: [...this._cycleAttempts] }, { notify: false, persist: false });
      this.log('WARN', 'Туннель: ' + msg);
    }
    return null;
  }

  async _sleepGen(ms, gen) {
    const until = Date.now() + Math.max(0, ms);
    while (Date.now() < until && !this.stopped && gen === this.generation) {
      await sleep(Math.min(100, Math.max(0, until - Date.now())));
    }
  }

  async _runLoop(gen) {
    let failureCount = 0;
    while (!this.stopped && gen === this.generation) {
      const cfg = this.getConfig() || {};
      const staticUrl = normalizeTunnelUrl(cfg.publicUrl);
      if (staticUrl) {
        this._update(
          { mode: 'static', status: 'active', provider: 'static', protocol: null, url: staticUrl, pid: null, startedAt: Date.now(), updatedAt: Date.now(), lastError: null, attempts: [], retryAt: null },
          { notify: true, persist: true }
        );
        return;
      }
      this._cycleAttempts = [];
      this._update({ status: 'starting', provider: null, protocol: null, url: null, pid: null, retryAt: null, attempts: [] }, { notify: false, persist: true });

      const bins = { cloudflared: await this._findBin('cloudflared'), pinggy: await this._findBin('ssh') };
      const order = [];
      if (bins.cloudflared) order.push('cloudflared');
      if (bins.pinggy) order.push('pinggy');
      if (this.prefer === 'pinggy' && order.includes('pinggy')) order.sort((a, b) => (a === 'pinggy' ? -1 : 1));
      else if (order.includes('cloudflared')) order.sort((a, b) => (a === 'cloudflared' ? -1 : 1));
      if (!bins.cloudflared) this.log('INFO', 'Туннель: cloudflared не найден — используется резервный SSH Pinggy');
      else if (!bins.pinggy && this.prefer === 'pinggy') this.log('INFO', 'Туннель: ssh не найден — используется cloudflared');

      let active = null;
      if (!order.length) {
        this._cycleAttempts.push('не найдены cloudflared и ssh');
      }
      for (const provider of order) {
        if (this.stopped || gen !== this.generation) return;
        if (provider === 'cloudflared') active = await this._tryCloudflared(gen, cfg, `http://127.0.0.1:${cfg.port}`, bins.cloudflared);
        else active = await this._tryPinggy(gen, cfg, `http://127.0.0.1:${cfg.port}`, bins.pinggy);
        if (active) break;
      }
      if (this.stopped || gen !== this.generation) {
        if (active) await this._killProcess(active);
        return;
      }

      if (!active) {
        failureCount++;
        const delay = Math.min(30000, this.timings.failureDelayMs * Math.min(4, 2 ** Math.min(2, failureCount - 1)));
        const lastError = this._cycleAttempts.slice(-2).join('; ') || 'туннель недоступен';
        this._update(
          { status: 'error', provider: null, protocol: null, url: null, pid: null, lastError, attempts: [...this._cycleAttempts], retryAt: Date.now() + delay, updatedAt: null },
          { notify: true, persist: true }
        );
        this.log('WARN', `Туннель недоступен: ${lastError}. Повтор через ${Math.round(delay / 1000)} с`);
        await this._sleepGen(delay, gen);
        continue;
      }

      failureCount = 0;
      this.prefer = active.provider;
      this.proc = active;
      this._update(
        {
          status: 'active', provider: active.provider, protocol: active.protocol || null, url: active.url,
          pid: active.child?.pid ?? null, startedAt: this.state.startedAt || Date.now(), updatedAt: Date.now(),
          lastError: null, attempts: [...this._cycleAttempts], retryAt: null,
        },
        { notify: true, persist: true }
      );
      this.log('INFO', `Туннель активен: ${active.provider}${active.protocol ? ' (' + active.protocol + ')' : ''} → ${active.url} (PID ${active.child?.pid ?? '?'})`);

      const exit = await active.exitPromise;
      if (this.proc === active) this.proc = null;
      if (this.stopped || gen !== this.generation) return;
      const exitText = this._exitText(exit);
      this.log('WARN', `Процесс туннеля ${active.provider} завершился (${exitText}) — перезапуск через ${Math.round(this.timings.retryDelayMs / 1000)} с`);
      this._update(
        { status: 'restarting', url: null, pid: null, protocol: null, lastError: `процесс туннеля завершился (${exitText})`, retryAt: Date.now() + this.timings.retryDelayMs, updatedAt: null },
        { notify: true, persist: true }
      );
      await this._sleepGen(this.timings.retryDelayMs, gen);
    }
  }

  /**
   * Принудительное переподключение: убивает текущий процесс, сбрасывает URL и запускает новый цикл.
   * Возвращает getInfo() после получения URL, ошибки или по истечении timeoutMs.
   */
  async forceReconnect({ timeoutMs } = {}) {
    if (this.isStatic()) return this.getInfo();
    const waitMs = Math.max(500, Number(timeoutMs) || this.timings.forceTimeoutMs);
    // Останавливаем текущий цикл и процесс (включая попытку, ещё не получившую URL)
    this.stopped = true;
    this.generation++;
    const old = this.proc;
    const inflight = this.inflight;
    this.proc = null;
    this.inflight = null;
    if (inflight && inflight !== old) await this._killProcess(inflight);
    if (old) await this._killProcess(old);
    const prevLoop = this.loopPromise;
    this.loopPromise = null;
    if (prevLoop) {
      try { await Promise.race([prevLoop, sleep(1500)]); } catch {}
    }
    this.stopped = false;
    this.prefer = 'cloudflared';
    this._cycleAttempts = [];
    const gen = ++this.generation;
    this._update(
      { mode: 'auto', status: 'starting', provider: null, protocol: null, url: null, pid: null, startedAt: Date.now(), updatedAt: null, lastError: null, attempts: [], retryAt: null },
      { notify: true, persist: true }
    );
    this.loopPromise = this._runLoop(gen).catch((err) => this.log('ERROR', 'Цикл туннеля завершился с ошибкой: ' + (err?.message || err)));
    const t0 = Date.now();
    while (Date.now() - t0 < waitMs) {
      if (gen !== this.generation) break;
      if (this.state.url) break;
      if (this.state.status === 'error') break;
      await sleep(this.timings.forcePollMs);
    }
    return this.getInfo();
  }

  _update(patch, opts = {}) {
    const notify = Boolean(opts.notify);
    const persist = opts.persist !== false;
    if (notify || persist) {
      this._persist(patch, { notify, persist });
    } else {
      this.state = { ...this.state, ...patch };
    }
  }
}

function runTaskkillSync(pid) {
  try {
    const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 4000 });
    return Boolean(r && r.status === 0);
  } catch {
    return false;
  }
}

// Экспорт для тестов
export const TUNNEL_DEFAULTS = { PROXY_KEYS, PINGGY_ARGS, DEFAULT_TIMINGS };
