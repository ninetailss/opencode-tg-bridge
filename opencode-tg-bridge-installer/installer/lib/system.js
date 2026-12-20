// Диагностика системы, поиск утилит, сетевые адреса и установка недостающих компонентов.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
export function stripAnsi(s) {
  return String(s == null ? '' : s).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '');
}

function isFile(p) {
  try {
    return Boolean(p) && fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function whichViaWhere(name) {
  if (process.platform !== 'win32') return null;
  try {
    const r = spawnSync('where.exe', [name], { encoding: 'utf8', timeout: 4000, windowsHide: true });
    // Не проверяем fs.statSync: алиасы из WindowsApps (winget.exe) — reparse points с EACCES при stat
    const first = String(r.stdout || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

export function runCapture(file, args, opts = {}) {
  try {
    const r = spawnSync(file, args, {
      encoding: 'utf8',
      timeout: opts.timeoutMs || 8000,
      windowsHide: true,
      cwd: opts.cwd,
      env: opts.env || process.env,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { ok: r.status === 0, status: r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || ''), error: r.error ? String(r.error.message || r.error) : null };
  } catch (err) {
    return { ok: false, status: -1, stdout: '', stderr: '', error: String(err && err.message ? err.message : err) };
  }
}

/** Запускает процесс и построчно отдаёт stdout/stderr в onLine. */
export function streamProcess(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(file, args, {
        cwd: opts.cwd,
        env: opts.env || process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(err);
      return;
    }
    let finished = false;
    const emit = (chunk) => {
      if (!opts.onLine) return;
      const text = stripAnsi(chunk.toString('utf8')).replace(/\r/g, '\n');
      for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (line) {
          try {
            opts.onLine(line);
          } catch {}
        }
      }
    };
    child.stdout.on('data', emit);
    child.stderr.on('data', emit);
    const timer = setTimeout(() => {
      if (finished) return;
      try {
        if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        else child.kill('SIGKILL');
      } catch {}
    }, opts.timeoutMs || 10 * 60 * 1000);
    if (timer.unref) timer.unref();
    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ code: typeof code === 'number' ? code : -1 });
    });
  });
}

// ---------------------------------------------------------------------------
// Node.js / npm / winget / браузеры
// ---------------------------------------------------------------------------
export function diagnoseNode() {
  const version = process.version;
  const major = Number(String(version).replace(/^v/, '').split('.')[0]);
  return {
    id: 'node',
    label: 'Node.js',
    ok: major >= 18,
    status: major >= 18 ? 'ok' : 'warn',
    version,
    path: process.execPath,
    detail: 'Node.js ' + version + ' · ' + process.platform + '/' + process.arch,
    action: major >= 18 ? null : 'node',
    actionLabel: 'Установить Node.js LTS',
  };
}

export function findNpm() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm'),
  ];
  for (const cli of candidates) {
    if (!isFile(cli)) continue;
    const res = runCapture(process.execPath, [cli, '--version'], { timeoutMs: 10000 });
    if (res.ok) return { ok: true, kind: 'node-cli', path: cli, version: res.stdout.trim(), detail: 'npm ' + res.stdout.trim() + ' · ' + cli };
  }
  const cmd = whichViaWhere('npm.cmd') || whichViaWhere('npm');
  if (cmd) {
    const res = runCapture(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${cmd}" --version`], { timeoutMs: 10000 });
    const version = res.ok ? res.stdout.trim().split(/\r?\n/).pop() : '';
    return { ok: true, kind: 'cmd', path: cmd, version, detail: 'npm' + (version ? ' ' + version : '') + ' · ' + cmd };
  }
  return { ok: false, kind: null, path: '', version: '', detail: 'npm не найден (переустановите Node.js LTS)' };
}

export function diagnoseNpm() {
  const npm = findNpm();
  return {
    id: 'npm',
    label: 'npm',
    ok: npm.ok,
    status: npm.ok ? 'ok' : 'warn',
    version: npm.version,
    path: npm.path,
    detail: npm.detail,
    action: null,
    actionLabel: '',
  };
}

export function findWinget() {
  const viaWhere = whichViaWhere('winget.exe') || whichViaWhere('winget');
  if (viaWhere) return { ok: true, path: viaWhere, exe: viaWhere };
  const p = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'winget.exe') : null;
  if (p && isFile(p)) return { ok: true, path: p, exe: p };
  return { ok: false, path: '', exe: 'winget' };
}

export function diagnoseWinget() {
  const w = findWinget();
  let version = '';
  if (w.ok) {
    const res = runCapture(w.exe, ['--version'], { timeoutMs: 6000 });
    version = res.ok ? res.stdout.trim().split(/\r?\n/).pop() : '';
  }
  return {
    id: 'winget',
    label: 'winget',
    ok: w.ok,
    status: w.ok ? 'ok' : 'warn',
    version,
    path: w.path,
    detail: w.ok ? 'winget' + (version ? ' ' + version : '') + ' · установка в 1 клик доступна' : 'winget не найден · доступна установка вручную',
    action: null,
    actionLabel: '',
  };
}

export function findBrowsers() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const list = [
    { label: 'Google Chrome', path: path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { label: 'Google Chrome', path: path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { label: 'Google Chrome', path: path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { label: 'Microsoft Edge', path: path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
    { label: 'Microsoft Edge', path: path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
  ];
  const seen = new Set();
  const out = [];
  for (const b of list) {
    const key = b.path.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isFile(b.path)) out.push(b);
  }
  return out;
}

// ---------------------------------------------------------------------------
// cloudflared
// ---------------------------------------------------------------------------
export function findCloudflared() {
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || '';
  const pf = process.env.ProgramFiles || '';
  const pf86 = process.env['ProgramFiles(x86)'] || '';
  const candidates = [];
  if (process.env.CLOUDFLARED_PATH) candidates.push(process.env.CLOUDFLARED_PATH);
  if (process.platform === 'win32') {
    if (local) candidates.push(path.join(local, 'Programs', 'cloudflared', 'cloudflared.exe'));
    if (pf) candidates.push(path.join(pf, 'cloudflared', 'cloudflared.exe'));
    if (pf86) candidates.push(path.join(pf86, 'cloudflared', 'cloudflared.exe'));
    if (process.env.ProgramData) candidates.push(path.join(process.env.ProgramData, 'chocolatey', 'bin', 'cloudflared.exe'));
    if (local) candidates.push(path.join(local, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'));
    candidates.push(path.join(home, 'scoop', 'shims', 'cloudflared.exe'));
    const w = whichViaWhere('cloudflared.exe') || whichViaWhere('cloudflared');
    if (w) candidates.push(w);
  } else {
    candidates.push('/usr/local/bin/cloudflared', '/usr/bin/cloudflared', '/opt/homebrew/bin/cloudflared', path.join(home, '.local/bin/cloudflared'));
    const w = whichViaWhere('cloudflared');
    if (w) candidates.push(w);
  }
  const whereHits = new Set(candidates.slice(-1));
  const found = candidates.find((c) => isFile(c) || whereHits.has(c)) || null;
  if (!found) return { ok: false, path: '', version: '', detail: 'не найден в системе' };
  const res = runCapture(found, ['--version'], { timeoutMs: 5000 });
  const text = (res.stdout + '\n' + res.stderr).trim();
  const m = text.match(/version\s+([0-9A-Za-z._-]+)/i);
  const version = m ? m[1] : text.split(/\r?\n/)[0] || '';
  return { ok: true, path: found, version, detail: 'cloudflared' + (version ? ' ' + version : '') + ' · готов к автотуннелю' };
}

export function diagnoseCloudflared() {
  const c = findCloudflared();
  return {
    id: 'cloudflared',
    label: 'cloudflared',
    ok: c.ok,
    status: c.ok ? 'ok' : 'missing',
    version: c.version,
    path: c.path,
    detail: c.ok ? c.detail : 'не найден · автотуннель будет использовать резервный SSH Pinggy',
    action: c.ok ? null : 'cloudflared',
    actionLabel: 'Установить в 1 клик',
  };
}

// ---------------------------------------------------------------------------
// OpenCode
// ---------------------------------------------------------------------------
export function readOpencodeService(home) {
  const candidates = [
    path.join(home, '.local', 'state', 'opencode', 'service.json'),
    path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json'),
  ];
  for (const file of candidates) {
    try {
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (json && json.url) {
        return {
          url: String(json.url).trim().replace(/\/+$/, ''),
          password: json.password ? String(json.password) : '',
          version: json.version || null,
          pid: json.pid || null,
        };
      }
    } catch {}
  }
  return null;
}

async function probeOpencodeCandidate(url, password) {
  const headers = { Accept: 'application/json' };
  if (password) headers.Authorization = 'Basic ' + Buffer.from('opencode:' + String(password), 'utf8').toString('base64');
  try {
    const resp = await fetch(String(url).replace(/\/+$/, '') + '/api/info', { headers, signal: AbortSignal.timeout(1800) });
    if (!resp.ok) return { ok: false };
    const info = await resp.json();
    if (!info || info.version === undefined) return { ok: false };
    return { ok: true, info, version: info.version };
  } catch {
    return { ok: false };
  }
}

export async function probeOpencode(paths, envCfg = {}) {
  const svc = readOpencodeService(paths.home);
  const envUrl = String(envCfg.opencodeUrl || process.env.OPENCODE_URL || 'http://127.0.0.1:4096').trim().replace(/\/+$/, '');
  const envPass = String(envCfg.opencodePassword || process.env.OPENCODE_PASSWORD || '').trim();
  const candidates = [];
  if (envUrl) candidates.push({ url: envUrl, password: envPass || (svc && svc.url === envUrl ? svc.password : ''), source: 'env' });
  if (svc && svc.url && svc.url !== envUrl) candidates.push({ url: svc.url, password: envPass || svc.password, source: 'service.json' });
  if (svc && svc.url && svc.url === envUrl && envPass && envPass !== svc.password) candidates.push({ url: svc.url, password: svc.password, source: 'service.json' });
  for (const cand of candidates) {
    const r = await probeOpencodeCandidate(cand.url, cand.password);
    if (r.ok) return { connected: true, version: r.version, url: cand.url, source: cand.source, info: r.info };
  }
  return { connected: false, version: null, url: envUrl || (svc && svc.url) || '', source: null };
}

export async function diagnoseOpencode(paths) {
  let dirExists = false;
  try {
    dirExists = fs.statSync(paths.opencodeDir).isDirectory();
  } catch {}
  const probe = await probeOpencode(paths);
  const cli = whichViaWhere('opencode.exe') || whichViaWhere('opencode.cmd') || whichViaWhere('opencode');
  const ok = dirExists || probe.connected;
  let detail;
  if (probe.connected) detail = 'OpenCode v' + probe.version + ' запущен · ' + probe.url + ' (' + probe.source + ')';
  else if (dirExists) detail = 'каталог ~/.config/opencode найден · сервер OpenCode сейчас не запущен';
  else detail = 'каталог ~/.config/opencode не найден на этом компьютере';
  return {
    id: 'opencode',
    label: 'OpenCode',
    ok,
    status: ok ? 'ok' : 'missing',
    version: probe.version || null,
    path: dirExists ? paths.opencodeDir : cli || paths.opencodeDir,
    detail,
    connected: probe.connected,
    serviceUrl: probe.url || null,
    action: ok ? null : 'opencode',
    actionLabel: 'Установить в 1 клик',
  };
}

// ---------------------------------------------------------------------------
// Сеть: локальные IP и Tailscale
// ---------------------------------------------------------------------------
export function detectLanIps() {
  const out = [];
  let ifaces = {};
  try {
    ifaces = os.networkInterfaces();
  } catch {}
  for (const [iface, addrs] of Object.entries(ifaces)) {
    for (const a of addrs || []) {
      if (!a || a.internal) continue;
      const fam = typeof a.family === 'string' ? a.family : a.family === 4 ? 'IPv4' : '';
      if (fam !== 'IPv4') continue;
      const ip = String(a.address || '');
      if (!ip || ip.startsWith('169.254.') || ip === '0.0.0.0') continue;
      let kind = 'other';
      const p = ip.split('.').map(Number);
      if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) kind = 'tailscale';
      else if (p[0] === 192 && p[1] === 168) kind = 'lan';
      else if (p[0] === 10) kind = 'lan';
      else if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) kind = 'lan';
      if (!out.some((x) => x.address === ip)) out.push({ address: ip, iface: String(iface || ''), kind });
    }
  }
  const rank = { lan: 0, tailscale: 1, other: 2 };
  out.sort((a, b) => (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3));
  return out;
}

export function primaryLocalIp() {
  const list = detectLanIps();
  return list.length ? list[0].address : '';
}

export async function runDiagnostics(paths) {
  const [opencode] = await Promise.all([diagnoseOpencode(paths)]);
  const cloudflared = diagnoseCloudflared();
  const node = diagnoseNode();
  const npm = diagnoseNpm();
  const winget = diagnoseWinget();
  const browsers = findBrowsers();
  const browser = {
    id: 'browser',
    label: 'Edge / Chrome',
    ok: browsers.length > 0,
    status: browsers.length ? 'ok' : 'warn',
    version: '',
    path: browsers.length ? browsers[0].path : '',
    detail: browsers.length ? browsers.map((b) => b.label).join(' · ') + ' найден' : 'не найден · откроется браузер по умолчанию',
    action: null,
    actionLabel: '',
  };
  return [opencode, node, cloudflared, npm, winget, browser];
}

// ---------------------------------------------------------------------------
// Установка недостающих инструментов в 1 клик
// ---------------------------------------------------------------------------
export async function installCloudflared({ onLine }) {
  const log = onLine || (() => {});
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const targetDir = path.join(local, 'Programs', 'cloudflared');
  const target = path.join(targetDir, 'cloudflared.exe');
  let ok = false;

  log('Скачиваем cloudflared с GitHub Releases…');
  try {
    const url = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';
    const resp = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120000), headers: { 'User-Agent': 'OpenCode-TG-Bridge-Installer/1.0' } });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length < 1024 * 1024) throw new Error('файл слишком маленький (' + buf.length + ' байт)');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(target, buf);
    log('cloudflared сохранён: ' + target + ' (' + (buf.length / 1048576).toFixed(1) + ' МБ)');
    ok = true;
  } catch (err) {
    log('Прямое скачивание не удалось: ' + (err && err.message ? err.message : err));
  }

  if (!ok) {
    const w = findWinget();
    if (!w.ok) throw new Error('Не удалось скачать cloudflared, а winget не найден. Установите cloudflared вручную.');
    log('Пробуем установить через winget: Cloudflare.cloudflared…');
    const res = await streamProcess(
      w.exe,
      ['install', '--id', 'Cloudflare.cloudflared', '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'],
      { onLine: log, timeoutMs: 5 * 60 * 1000 }
    );
    log('winget завершён с кодом ' + res.code);
  }

  let found = findCloudflared();
  if (!found.ok) {
    await sleep(800);
    found = findCloudflared();
  }
  if (!found.ok) throw new Error('cloudflared установлен, но не найден в системе. Перезапустите мастер.');
  log('Готово: ' + found.detail);
  return found;
}

export async function installOpencode({ onLine, paths }) {
  const log = onLine || (() => {});
  const npm = findNpm();
  if (!npm.ok) throw new Error('npm не найден. Переустановите Node.js LTS, затем повторите.');
  log('Устанавливаем OpenCode CLI глобально: npm install -g opencode-ai…');
  let res;
  if (npm.kind === 'node-cli') {
    res = await streamProcess(process.execPath, [npm.path, 'install', '-g', 'opencode-ai', '--no-audit', '--no-fund'], { onLine: log, timeoutMs: 8 * 60 * 1000 });
  } else {
    const comspec = process.env.ComSpec || 'cmd.exe';
    res = await streamProcess(comspec, ['/d', '/s', '/c', `"${npm.path}" install -g opencode-ai --no-audit --no-fund`], { onLine: log, timeoutMs: 8 * 60 * 1000 });
  }
  if (res.code !== 0) throw new Error('npm install -g opencode-ai завершился с кодом ' + res.code + '. Подробности в терминале.');
  try {
    if (!fs.existsSync(paths.opencodeDir)) {
      fs.mkdirSync(paths.opencodeDir, { recursive: true });
      log('Создан каталог ' + paths.opencodeDir);
    }
  } catch {}
  log('OpenCode CLI установлен. Запустите OpenCode один раз, чтобы он создал конфигурацию и сервер.');
  return diagnoseOpencode(paths);
}

export async function installNode({ onLine }) {
  const log = onLine || (() => {});
  const w = findWinget();
  if (!w.ok) throw new Error('winget не найден. Скачайте Node.js LTS вручную: https://nodejs.org/en/download');
  log('Устанавливаем Node.js LTS через winget (OpenJS.NodeJS.LTS)…');
  const res = await streamProcess(
    w.exe,
    ['install', '--id', 'OpenJS.NodeJS.LTS', '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'],
    { onLine: log, timeoutMs: 10 * 60 * 1000 }
  );
  if (res.code !== 0) throw new Error('winget завершился с кодом ' + res.code);
  log('Node.js LTS установлен. Перезапустите мастер установки.');
  return { ok: true };
}
