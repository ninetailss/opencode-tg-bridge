#!/usr/bin/env node
// OpenCode TG Bridge — Setup & Control Wizard: локальный HTTP-сервер (только 127.0.0.1).
// Обслуживает мастер установки (4 шага), панель управления (Dashboard) и SSE-логи.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { URL } from 'node:url';
import {
  APP_ROOT,
  PUBLIC_DIR,
  getPaths,
  payloadDir,
  ensureDir,
  readJsonSafe,
  writeJsonAtomic,
  readEnvFile,
  updateEnvFile,
  writeTextAtomic,
  buildBridgeEnv,
} from './lib/paths.js';
import * as tg from './lib/telegram.js';
import * as sys from './lib/system.js';
import * as bridge from './lib/bridge.js';
import * as integration from './lib/integration.js';
import { makeQrSvg } from './lib/qr.js';

const VERSION = '1.1.0';
const SERVICE = 'opencode-tg-bridge-installer';
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

// ---------------------------------------------------------------------------
// Аргументы запуска
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (key === 'no-idle-exit') {
      out.noIdleExit = true;
      continue;
    }
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else out[key] = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const LOG_FILE = String(args['log-file'] || '').trim();
if (LOG_FILE) {
  try {
    const logStream = fs.createWriteStream(path.resolve(LOG_FILE), { flags: 'w' });
    const fmt = (prefix) => (...parts) => {
      const text = parts.map((x) => (typeof x === 'string' ? x : (x && x.stack) || String(x))).join(' ');
      try {
        logStream.write('[' + new Date().toISOString() + ']' + prefix + text + '\n');
      } catch {}
    };
    console.log = fmt(' ');
    console.error = fmt(' ERR ');
  } catch {}
}
const TOKEN = String(args.token || process.env.OC_TG_INSTALLER_TOKEN || crypto.randomBytes(18).toString('hex'));
const NO_IDLE_EXIT = Boolean(args.noIdleExit) || process.env.OC_TG_INSTALLER_NO_IDLE_EXIT === '1';
const IDLE_MS = NO_IDLE_EXIT ? 0 : Math.max(15000, Number(args['idle-ms'] || process.env.OC_TG_INSTALLER_IDLE_MS || 180000));
const REQUESTED_PORT = Number(args.port || process.env.OC_TG_INSTALLER_PORT || 0) || 0;
const UNINSTALL_MODE = Boolean(args.uninstall) || process.env.OC_TG_UNINSTALL === '1';

let serverPort = 0;
let lastActivity = Date.now();
let sseClients = 0;
let shuttingDown = false;

function touch() {
  lastActivity = Date.now();
}

// ---------------------------------------------------------------------------
// Логи и SSE-шина
// ---------------------------------------------------------------------------
function detectLevel(line) {
  const s = String(line || '');
  if (/\bERROR\b|\bERR\b|\[ERROR\]|✖|FATAL|uncaughtException|unhandledRejection/i.test(s)) return 'error';
  if (/\bWARN\b|\[WARN\]|⚠/i.test(s)) return 'warn';
  if (/✔|✅|готово|завершен[ао]|запущен/i.test(s)) return 'ok';
  return 'info';
}

class LogBus {
  constructor() {
    this.ring = [];
    this.clients = new Set();
    this.seq = 0;
  }
  push(entry) {
    this.ring.push(entry);
    if (this.ring.length > 1400) this.ring.splice(0, this.ring.length - 1400);
    const payload = 'data: ' + JSON.stringify(entry) + '\n\n';
    for (const client of this.clients) {
      if (!this.matches(entry, client.channel)) continue;
      try {
        client.res.write(payload);
      } catch {}
    }
  }
  log(source, line, level) {
    const text = String(line == null ? '' : line).replace(/\r\n/g, '\n');
    for (const raw of text.split('\n')) {
      const l = raw.replace(/\s+$/, '');
      if (!l.trim()) continue;
      this.push({ type: 'log', source, line: l, level: level || detectLevel(l), ts: Date.now(), seq: ++this.seq });
    }
  }
  event(name, data) {
    this.push({ type: 'event', name, data, ts: Date.now(), seq: ++this.seq });
  }
  matches(entry, channel) {
    if (entry.type === 'event') return true;
    if (channel === 'bridge') return entry.source === 'bridge' || entry.source === 'system';
    return entry.source !== 'bridge';
  }
  subscribe(req, res, channel) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2500\n\n');
    const recent = this.ring.filter((e) => this.matches(e, channel)).slice(-220);
    for (const entry of recent) {
      try {
        res.write('data: ' + JSON.stringify(entry) + '\n\n');
      } catch {}
    }
    const client = { res, channel };
    this.clients.add(client);
    sseClients = this.clients.size;
    touch();
    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {}
    }, 15000);
    if (ping.unref) ping.unref();
    const cleanup = () => {
      clearInterval(ping);
      this.clients.delete(client);
      sseClients = this.clients.size;
      touch();
    };
    req.on('close', cleanup);
    res.on('error', cleanup);
  }
}

const bus = new LogBus();

// ---------------------------------------------------------------------------
// Хвост bridge.log → SSE
// ---------------------------------------------------------------------------
let bridgeLogOffset = 0;

function initBridgeTail() {
  const paths = getPaths();
  const lines = bridge.readLogTail(paths.bridgeLogPath, 140);
  for (const line of lines) bus.log('bridge', line, detectBridgeLevel(line));
  try {
    bridgeLogOffset = fs.statSync(paths.bridgeLogPath).size;
  } catch {
    bridgeLogOffset = 0;
  }
}

function detectBridgeLevel(line) {
  const m = String(line || '').match(/\[(INFO|WARN|ERROR|DEBUG|PLUGIN)\]/);
  if (!m) return 'info';
  if (m[1] === 'ERROR') return 'error';
  if (m[1] === 'WARN') return 'warn';
  return 'info';
}

let bridgeTailPartial = '';
function pollBridgeTail() {
  try {
    const paths = getPaths();
    const file = paths.bridgeLogPath;
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      if (bridgeLogOffset !== 0) {
        bridgeLogOffset = 0;
        bridgeTailPartial = '';
      }
      return;
    }
    if (st.size < bridgeLogOffset) {
      bridgeLogOffset = 0;
      bridgeTailPartial = '';
    }
    if (st.size === bridgeLogOffset) return;
    let start = bridgeLogOffset;
    if (st.size - start > 256 * 1024) start = st.size - 256 * 1024;
    const len = st.size - start;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    fs.closeSync(fd);
    bridgeLogOffset = st.size;
    const text = bridgeTailPartial + buf.toString('utf8');
    const parts = text.split('\n');
    bridgeTailPartial = parts.pop() || '';
    if (bridgeTailPartial.length > 8000) bridgeTailPartial = '';
    for (const raw of parts) {
      const line = raw.replace(/\r$/, '');
      if (line.trim()) bus.log('bridge', line, detectBridgeLevel(line));
    }
  } catch {}
}

// ---------------------------------------------------------------------------
// Состояние мастера, кеши
// ---------------------------------------------------------------------------
function loadWizard() {
  const paths = getPaths();
  const w = readJsonSafe(paths.stateFile, null);
  return w && typeof w === 'object' ? w : {};
}

function saveWizard(patch) {
  const paths = getPaths();
  const next = { ...loadWizard(), ...patch, updatedAt: Date.now() };
  if (patch.port !== undefined) next.port = Number(patch.port) || 4097;
  writeJsonAtomic(paths.stateFile, next);
  return next;
}

let diagCache = { at: 0, home: '', data: null };
let botCache = { at: 0, key: '', data: null };
const qrCache = new Map();

async function getDiagnostics(paths, fresh = false) {
  if (!fresh && diagCache.data && diagCache.home === paths.home && Date.now() - diagCache.at < 5000) return diagCache.data;
  const data = await sys.runDiagnostics(paths);
  diagCache = { at: Date.now(), home: paths.home, data };
  return data;
}

function invalidateCaches() {
  diagCache = { at: 0, home: '', data: null };
  botCache = { at: 0, key: '', data: null };
  integration.invalidateSystemCache();
}

async function getBotCached(token) {
  const t = String(token || '').trim();
  if (!t) return { ok: false, bot: null, error: 'Токен бота не настроен' };
  if (!tg.isValidTokenFormat(t)) return { ok: false, bot: null, error: 'Неверный формат токена' };
  if (botCache.key === t && botCache.data && Date.now() - botCache.at < 20000) return botCache.data;
  let data;
  try {
    const bot = await tg.getMe(t, { timeoutMs: 5500 });
    data = { ok: true, bot, error: null };
  } catch (err) {
    data = { ok: false, bot: null, error: tg.friendlyTelegramError(err) };
  }
  botCache = { at: Date.now(), key: t, data };
  return data;
}

function qrFor(url) {
  if (!url) return '';
  if (qrCache.has(url)) return qrCache.get(url);
  const svg = makeQrSvg(url);
  if (qrCache.size > 32) qrCache.clear();
  qrCache.set(url, svg);
  return svg;
}

function maskToken(token) {
  const t = String(token || '');
  if (!t) return '';
  const idx = t.indexOf(':');
  if (idx > 0) return t.slice(0, Math.min(idx, 4)) + '…' + t.slice(idx + 1, idx + 5) + '…';
  return t.slice(0, 4) + '…';
}

// ---------------------------------------------------------------------------
// Установка (job)
// ---------------------------------------------------------------------------
function normalizeInstallOptions(input) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    installToSystem: src.installToSystem === undefined ? true : Boolean(src.installToSystem),
    desktopShortcut: src.desktopShortcut === undefined ? true : Boolean(src.desktopShortcut),
  };
}

function initialSteps(options) {
  const opts = normalizeInstallOptions(options);
  const steps = [
    { id: 'files', title: 'Развёртывание файлов', status: 'pending', detail: '' },
    { id: 'deps', title: 'Зависимости Node.js', status: 'pending', detail: '' },
    { id: 'plugin', title: 'Плагин автозапуска', status: 'pending', detail: '' },
    { id: 'key', title: 'Ключ доступа и .env', status: 'pending', detail: '' },
  ];
  if (opts.installToSystem || opts.desktopShortcut) {
    steps.push({ id: 'system', title: 'Панель управления и ярлыки', status: 'pending', detail: '' });
  }
  steps.push({ id: 'bridge', title: 'Запуск моста', status: 'pending', detail: '' });
  return steps;
}

const installJob = {
  active: false,
  options: normalizeInstallOptions(),
  steps: initialSteps(),
  lastError: null,
  result: null,
  completedAt: null,
};

function setStep(id, status, detail) {
  const step = installJob.steps.find((s) => s.id === id);
  if (step) {
    step.status = status;
    if (detail !== undefined) step.detail = detail;
  }
  bus.event('install-step', { id, status, detail, steps: installJob.steps });
}

/** Копирует каталог: на Windows через robocopy (быстро и не блокирует event loop), иначе fsp.cp. */
function copyTree(src, dest) {
  let isDir = false;
  try {
    isDir = fs.statSync(src).isDirectory();
  } catch {}
  if (!isDir) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    return Promise.resolve();
  }
  const fallback = () => fsp.cp(src, dest, { recursive: true, force: true });
  if (process.platform === 'win32') {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn('robocopy.exe', [src, dest, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NC', '/NS', '/NP', '/MT:8', '/R:2', '/W:1'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      } catch {
        fallback().then(resolve, reject);
        return;
      }
      child.on('error', () => {
        fallback().then(resolve, reject);
      });
      child.on('close', (code) => {
        // Коды robocopy 0–7 — успех (0 — нечего копировать, 1 — файлы скопированы, 2/3 — лишние файлы и т.д.)
        if (typeof code === 'number' && code < 8) resolve();
        else fallback().then(resolve, reject);
      });
    });
  }
  return fallback();
}

async function runInstallJob() {
  const paths = getPaths();
  const wiz = loadWizard();
  const payloadBridge = path.join(paths.payload, 'tg-bridge');
  const payloadPlugin = path.join(paths.payload, 'plugins', 'tg-autostart.ts');
  const log = (line) => bus.log('install', line);
  try {
    // Останавливаем прежний экземпляр моста, если он запущен
    if (fs.existsSync(paths.bridgeDir)) {
      log('Проверяем запущенный мост…');
      await bridge.stopBridge(paths, (l) => bus.log('install', l));
    }

    // 1. Файлы
    setStep('files', 'run');
    if (!fs.existsSync(path.join(payloadBridge, 'src', 'index.js'))) {
      throw new Error('Повреждён дистрибутив: не найден payload/tg-bridge/src/index.js');
    }
    ensureDir(paths.bridgeDir);
    if (fs.existsSync(paths.envPath)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const bak = paths.envPath + '.bak-' + stamp;
      try {
        fs.copyFileSync(paths.envPath, bak);
        log('Сохранена резервная копия .env → ' + path.basename(bak));
      } catch {}
    }
    const items = ['src', 'public', 'scripts', 'web', 'package.json', 'package-lock.json', '.env.example', 'README.md', '.gitignore'];
    let copied = 0;
    for (const item of items) {
      const s = path.join(payloadBridge, item);
      if (!fs.existsSync(s)) continue;
      await copyTree(s, path.join(paths.bridgeDir, item));
      copied++;
    }
    log('Базовые файлы скопированы (' + copied + ' элементов)');
    const payloadNm = path.join(payloadBridge, 'node_modules');
    let bundledDeps = false;
    if (fs.existsSync(payloadNm)) {
      log('Копируем встроенные зависимости (offline-дистрибутив)…');
      await copyTree(payloadNm, path.join(paths.bridgeDir, 'node_modules'));
      bundledDeps = true;
      log('Встроенные зависимости скопированы.');
    }
    ensureDir(path.join(paths.bridgeDir, 'backups'));
    log('Файлы развёрнуты в ' + paths.bridgeDir + ' (' + copied + ' элементов' + (bundledDeps ? ' + node_modules' : '') + ')');
    setStep('files', 'done', paths.bridgeDir);

    // 2. Зависимости
    setStep('deps', 'run');
    const requiredDeps = ['express', 'grammy', 'dotenv', 'https-proxy-agent'];
    const haveDeps = () => requiredDeps.every((n) => fs.existsSync(path.join(paths.bridgeDir, 'node_modules', n, 'package.json')));
    if (haveDeps()) {
      log('Зависимости на месте: express, grammy, dotenv, https-proxy-agent' + (bundledDeps ? ' (из дистрибутива)' : ''));
    } else {
      const npm = sys.findNpm();
      if (!npm.ok) throw new Error('Зависимости не входят в дистрибутив, а npm не найден. Установите Node.js LTS.');
      log('Устанавливаем зависимости: npm install --omit=dev…');
      const onLine = (l) => log('  ' + l);
      let res;
      if (npm.kind === 'node-cli') {
        res = await sys.streamProcess(process.execPath, [npm.path, 'install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: paths.bridgeDir, onLine, timeoutMs: 10 * 60 * 1000 });
      } else {
        res = await sys.streamProcess(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${npm.path}" install --omit=dev --no-audit --no-fund`], { cwd: paths.bridgeDir, onLine, timeoutMs: 10 * 60 * 1000 });
      }
      if (res.code !== 0 || !haveDeps()) throw new Error('npm install завершился с ошибкой (код ' + res.code + '). Подробности в терминале.');
      log('Зависимости установлены.');
    }
    setStep('deps', 'done');

    // 3. Плагин автозапуска
    setStep('plugin', 'run');
    if (!fs.existsSync(payloadPlugin)) throw new Error('В дистрибутиве отсутствует payload/plugins/tg-autostart.ts');
    ensureDir(paths.pluginDir);
    fs.copyFileSync(payloadPlugin, paths.pluginPath);
    log('Плагин автозапуска зарегистрирован: ' + paths.pluginPath);
    setStep('plugin', 'done', paths.pluginPath);

    // 4. Ключ доступа и .env
    setStep('key', 'run');
    const prevEnv = readEnvFile(paths.envPath);
    const accessKey = crypto.randomBytes(16).toString('hex');
    const wizPort = Number(wiz.port);
    const prevPort = Number(prevEnv.WEBAPP_PORT);
    const port = Number.isInteger(wizPort) && wizPort >= 1024 && wizPort <= 65535 ? wizPort : Number.isInteger(prevPort) && prevPort >= 1024 && prevPort <= 65535 ? prevPort : 4097;
    const mode = wiz.mode === 'local' ? 'local' : 'auto';
    let publicUrl = '';
    let host = '127.0.0.1';
    let localIp = wiz.localIp || '';
    if (mode === 'local') {
      host = '0.0.0.0';
      if (!localIp) localIp = sys.primaryLocalIp();
      publicUrl = 'http://' + (localIp || '127.0.0.1') + ':' + port;
    }
    const envText = buildBridgeEnv({
      token: wiz.token,
      allowedUserId: wiz.allowedUserId,
      opencodeUrl: prevEnv.OPENCODE_URL || 'http://127.0.0.1:4096',
      port,
      accessKey,
      host,
      publicUrl,
    });
    writeTextAtomic(paths.envPath, envText);
    log('Сгенерирован новый WEBAPP_ACCESS_KEY (32 hex-символа)');
    log('Режим связи: ' + (mode === 'local' ? 'Локальная сеть / Tailscale (' + publicUrl + ')' : 'Авто-туннель HTTPS (Cloudflare → Pinggy)'));
    setStep('key', 'done', 'порт ' + port);

    // 5. Панель управления в системе, ярлыки и запись в «Установленные приложения»
    const opts = normalizeInstallOptions(installJob.options);
    let systemStatus = null;
    if (opts.installToSystem || opts.desktopShortcut) {
      setStep('system', 'run');
      try {
        if (opts.installToSystem) {
          log('Установка панели управления в систему…');
          await integration.copyLauncherToSystem((l) => log(l));
          integration.registerUninstallEntry((l) => log(l));
        }
        if (opts.desktopShortcut) integration.createShortcut('desktop', (l) => log(l));
        // Меню «Пуск» создаётся при любой включённой опции (см. чекбоксы шага 4)
        integration.createShortcut('startmenu', (l) => log(l));
        systemStatus = integration.getSystemStatus({ freshRegistry: true });
        const bits = [];
        if (opts.installToSystem) bits.push('установлена в систему');
        if (opts.desktopShortcut) bits.push('ярлык на Рабочем столе');
        bits.push('меню «Пуск»');
        if (opts.installToSystem) bits.push('реестр HKCU');
        setStep('system', 'done', bits.join(' · '));
        log('✔ Интеграция с Windows завершена: ' + bits.join(', '));
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        setStep('system', 'error', msg);
        log('✖ Ошибка интеграции с Windows: ' + msg, 'error');
        throw err;
      }
    } else {
      log('Интеграция с Windows пропущена (опции установки отключены).');
    }

    // 6. Запуск моста
    setStep('bridge', 'run');
    const startRes = await bridge.startBridge(paths, (l) => log(l));
    saveWizard({
      mode,
      localIp: localIp || '',
      port,
      installedAt: Date.now(),
      setupComplete: true,
    });
    installJob.result = {
      ok: true,
      installedAt: Date.now(),
      port,
      mode,
      token: undefined,
      bot: wiz.bot || null,
      allowedUserId: wiz.allowedUserId,
      pid: startRes.health?.pid || null,
      system: systemStatus || integration.getSystemStatus(),
    };
    installJob.lastError = null;
    setStep('bridge', 'done', 'PID ' + (startRes.health?.pid || '?') + ', порт ' + port);
    bus.log('install', '✅ Установка завершена. Мост работает на порту ' + port + '.');
    bus.event('install-done', { ok: true, result: installJob.result });
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    installJob.lastError = msg;
    const running = installJob.steps.find((s) => s.status === 'run');
    if (running) setStep(running.id, 'error', msg);
    bus.log('install', '✖ Ошибка установки: ' + msg, 'error');
    bus.event('install-done', { ok: false, error: msg });
  } finally {
    installJob.active = false;
    installJob.completedAt = Date.now();
    invalidateCaches();
  }
}

async function startInstallJob(body) {
  if (installJob.active) throw httpError(409, 'Установка уже выполняется');
  if (toolJobs.running) throw httpError(409, 'Дождитесь окончания установки инструмента: ' + toolJobs.running);
  if (bridgeOpLock) throw httpError(409, 'Дождитесь окончания операции с мостом');
  const wiz = loadWizard();
  const token = String(wiz.token || '').trim();
  const userId = String(wiz.allowedUserId || '').trim();
  if (!tg.isValidTokenFormat(token)) throw httpError(400, 'Сначала подключите Telegram-бота на шаге 2 (токен не проверен).');
  if (!/^\d{1,15}$/.test(userId) || Number(userId) <= 0) throw httpError(400, 'Сначала укажите корректный ALLOWED_USER_ID на шаге 2.');
  if (body && body.port !== undefined && body.port !== null && body.port !== '') {
    const p = Number(body.port);
    if (!Number.isInteger(p) || p < 1024 || p > 65535) throw httpError(400, 'Порт должен быть числом от 1024 до 65535');
    saveWizard({ port: p });
  }
  installJob.active = true;
  installJob.options = normalizeInstallOptions(body);
  installJob.steps = initialSteps(installJob.options);
  installJob.lastError = null;
  installJob.result = null;
  installJob.completedAt = null;
  bus.log('install', '▶ Запуск установки OpenCode TG Bridge…');
  if (installJob.options.installToSystem) bus.log('install', 'Панель управления будет установлена в систему (меню «Пуск», «Установленные приложения»).');
  if (installJob.options.desktopShortcut) bus.log('install', 'Будет создан ярлык на Рабочем столе (и в меню «Пуск»).');
  bus.event('install-step', { id: null, status: 'reset', steps: installJob.steps });
  setTimeout(() => {
    runInstallJob().catch((err) => {
      installJob.active = false;
      installJob.lastError = String(err && err.message ? err.message : err);
      bus.log('install', '✖ Критическая ошибка установки: ' + installJob.lastError, 'error');
      bus.event('install-done', { ok: false, error: installJob.lastError });
    });
  }, 30);
  return { ok: true, started: true, steps: installJob.steps };
}

// ---------------------------------------------------------------------------
// Установка инструментов в 1 клик
// ---------------------------------------------------------------------------
const toolJobs = { running: null };
let bridgeOpLock = null;

async function installTool(tool) {
  const labels = { cloudflared: 'cloudflared', opencode: 'OpenCode CLI', node: 'Node.js LTS' };
  if (!labels[tool]) throw httpError(400, 'Неизвестный инструмент: ' + tool);
  if (toolJobs.running) throw httpError(409, 'Уже выполняется установка: ' + (labels[toolJobs.running] || toolJobs.running));
  if (installJob.active) throw httpError(409, 'Дождитесь окончания установки моста');
  toolJobs.running = tool;
  bus.log('tools', '▶ Установка: ' + labels[tool] + '…');
  try {
    const paths = getPaths();
    if (tool === 'cloudflared') await sys.installCloudflared({ onLine: (l) => bus.log('tools', l) });
    else if (tool === 'opencode') await sys.installOpencode({ onLine: (l) => bus.log('tools', l), paths });
    else if (tool === 'node') await sys.installNode({ onLine: (l) => bus.log('tools', l) });
    bus.log('tools', '✔ Установка завершена: ' + labels[tool]);
    invalidateCaches();
    bus.event('diagnostics-updated', {});
    return { ok: true, tool };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    bus.log('tools', '✖ Ошибка установки ' + labels[tool] + ': ' + msg, 'error');
    throw httpError(500, msg);
  } finally {
    toolJobs.running = null;
  }
}

// ---------------------------------------------------------------------------
// Сводка для Dashboard / мастера
// ---------------------------------------------------------------------------
async function buildOverview({ fresh = false } = {}) {
  const paths = getPaths();
  const wiz = loadWizard();
  const diag = await getDiagnostics(paths, fresh);
  const installed = bridge.detectInstalled(paths);
  const runtime = await bridge.getBridgeRuntime(paths);
  const cfg = runtime.cfg;
  const botCheck = cfg.token ? await getBotCached(cfg.token) : { ok: false, bot: null, error: 'Токен бота не настроен' };
  const st = runtime.status;
  const bridgeInfo = st && st.bridge ? st.bridge : null;
  const tunnel = bridgeInfo && bridgeInfo.tunnel ? bridgeInfo.tunnel : null;
  const ocDiag = diag.find((d) => d.id === 'opencode') || {};
  const connectionMode = cfg.publicUrl ? (/^http:\/\//i.test(cfg.publicUrl) || cfg.host === '0.0.0.0' ? 'local' : 'auto') : 'auto';
  const publicUrl = String((bridgeInfo && bridgeInfo.publicUrl) || (tunnel && tunnel.url) || cfg.publicUrl || '').replace(/\/+$/, '');
  const localIps = sys.detectLanIps();
  const primaryIp = wiz.localIp && localIps.some((x) => x.address === wiz.localIp) ? wiz.localIp : localIps.length ? localIps[0].address : wiz.localIp || '';
  const keyQs = cfg.accessKey ? '?key=' + encodeURIComponent(cfg.accessKey) : '';
  const localUrls = [];
  if (installed) {
    if (primaryIp) localUrls.push({ label: 'Локальная сеть', url: 'http://' + primaryIp + ':' + cfg.port + '/' + keyQs });
    for (const x of localIps) {
      if (x.kind === 'tailscale' && x.address !== primaryIp) localUrls.push({ label: 'Tailscale', url: 'http://' + x.address + ':' + cfg.port + '/' + keyQs });
    }
    localUrls.push({ label: 'Этот компьютер', url: 'http://127.0.0.1:' + cfg.port + '/' + keyQs });
  }
  let shareUrl = '';
  if (installed) {
    if (connectionMode === 'local') {
      const ip = primaryIp || '127.0.0.1';
      shareUrl = 'http://' + ip + ':' + cfg.port + '/' + keyQs;
    } else if (publicUrl) {
      shareUrl = publicUrl + '/' + keyQs;
    }
  }
  const tunnelStatus = !installed
    ? 'off'
    : connectionMode === 'local'
      ? runtime.running
        ? 'active'
        : 'off'
      : tunnel && tunnel.status
        ? tunnel.status
        : runtime.running
          ? 'starting'
          : 'off';
  const tunnelUrl = connectionMode === 'local' ? publicUrl || (primaryIp ? 'http://' + primaryIp + ':' + cfg.port : '') : (tunnel && tunnel.url) || publicUrl || '';
  const opencode = {
    connected: bridgeInfo && bridgeInfo.opencode ? Boolean(bridgeInfo.opencode.connected) : Boolean(ocDiag.connected),
    version: (bridgeInfo && bridgeInfo.opencode && bridgeInfo.opencode.version) || ocDiag.version || null,
    url: (bridgeInfo && bridgeInfo.opencode && bridgeInfo.opencode.url) || ocDiag.serviceUrl || null,
    detail: ocDiag.detail || '',
    dirExists: Boolean(ocDiag.ok),
  };
  const allowedUserId = Number.isFinite(cfg.allowedUserId) && cfg.allowedUserId > 0 ? cfg.allowedUserId : null;
  return {
    ok: true,
    version: VERSION,
    installed,
    paths: {
      home: paths.home,
      opencodeDir: paths.opencodeDir,
      bridgeDir: paths.bridgeDir,
      pluginPath: paths.pluginPath,
      envPath: paths.envPath,
    },
    bridge: {
      running: runtime.running,
      pid: runtime.health?.pid || null,
      port: cfg.port,
      uptimeSec: runtime.health?.uptimeSec || null,
      version: runtime.health?.version || null,
      host: cfg.host,
    },
    opencode,
    telegram: {
      configured: Boolean(cfg.token && allowedUserId),
      ok: Boolean(botCheck.ok),
      bot: botCheck.bot || null,
      error: botCheck.error || null,
      allowedUserId,
    },
    tunnel: {
      mode: connectionMode,
      status: tunnelStatus,
      provider: tunnel?.provider || (connectionMode === 'local' ? 'local' : null),
      protocol: tunnel?.protocol || null,
      url: tunnelUrl || null,
      updatedAt: tunnel?.updatedAt || null,
      lastError: (tunnel && tunnel.lastError) || null,
      retryAt: tunnel?.retryAt || null,
      shareUrl,
      qrSvg: shareUrl ? qrFor(shareUrl) : '',
      localIps,
      localUrls,
    },
    config: {
      tokenSet: Boolean(cfg.token),
      tokenMasked: maskToken(cfg.token),
      allowedUserId,
      port: cfg.port,
      publicUrl: cfg.publicUrl,
      host: cfg.host,
      opencodeUrl: cfg.opencodeUrl,
      accessKeySet: Boolean(cfg.accessKey),
    },
    diagnostics: diag,
    wizard: {
      token: installed ? '' : String(wiz.token || ''),
      allowedUserId: String(wiz.allowedUserId || (allowedUserId ? allowedUserId : '')),
      bot: wiz.bot || null,
      verifiedAt: wiz.verifiedAt || null,
      mode: wiz.mode === 'local' ? 'local' : 'auto',
      localIp: wiz.localIp || primaryIp,
      port: Number(wiz.port) >= 1024 && Number(wiz.port) <= 65535 ? Number(wiz.port) : 4097,
      installedAt: wiz.installedAt || null,
    },
    install: {
      active: installJob.active,
      options: installJob.options,
      steps: installJob.steps,
      lastError: installJob.lastError,
      result: installJob.result,
      completedAt: installJob.completedAt,
    },
    system: integration.getSystemStatus({ freshRegistry: fresh }),
    launch: { uninstall: UNINSTALL_MODE },
    busy: { tool: toolJobs.running, bridgeOp: bridgeOpLock },
  };
}

// ---------------------------------------------------------------------------
// HTTP-утилиты
// ---------------------------------------------------------------------------
function httpError(status, message) {
  const err = new Error(message);
  err.httpStatus = status;
  return err;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > limit) {
        reject(httpError(413, 'Слишком большой запрос'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        const json = JSON.parse(text);
        resolve(json && typeof json === 'object' ? json : {});
      } catch {
        reject(httpError(400, 'Некорректный JSON'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function isAuthorized(req, url) {
  const hdr = req.headers['x-installer-token'];
  const q = url.searchParams.get('t');
  let given = '';
  if (typeof hdr === 'string' && hdr) {
    try {
      given = decodeURIComponent(hdr);
    } catch {
      given = hdr;
    }
  } else if (q) {
    try {
      given = decodeURIComponent(q);
    } catch {
      given = q;
    }
  }
  if (!given) return false;
  return safeEqual(given, TOKEN);
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && Number(u.port || 80) === Number(serverPort);
  } catch {
    return false;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(PUBLIC_DIR, '.' + rel);
  const base = path.resolve(PUBLIC_DIR);
  if (!file.startsWith(base + path.sep) && file !== base) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(data);
  });
}

// ---------------------------------------------------------------------------
// API-обработчики
// ---------------------------------------------------------------------------
async function apiVerifyTelegram(body) {
  const token = String(body.token || '').trim();
  const userId = String(body.allowedUserId ?? body.userId ?? '').trim();
  if (!tg.isValidTokenFormat(token)) {
    throw httpError(400, 'Неверный формат токена. Скопируйте токен из @BotFather — он выглядит как 123456789:AA…');
  }
  if (!/^\d{1,15}$/.test(userId) || Number(userId) <= 0) {
    throw httpError(400, 'ALLOWED_USER_ID должен состоять только из цифр (узнать ID можно у @userinfobot).');
  }
  bus.log('installer', 'Проверяем токен бота через getMe…');
  let bot;
  try {
    bot = await tg.getMe(token, { timeoutMs: 9000 });
  } catch (err) {
    const msg = tg.friendlyTelegramError(err);
    bus.log('installer', '✖ Проверка бота не пройдена: ' + msg, 'error');
    throw httpError(400, msg);
  }
  saveWizard({ token, allowedUserId: userId, bot, verifiedAt: Date.now() });
  botCache = { at: Date.now(), key: token, data: { ok: true, bot, error: null } };
  bus.log('installer', '✔ Бот подтверждён: @' + (bot.username || '?') + ' · ' + bot.first_name + ' (ID ' + bot.id + '), пользователь ' + userId);
  bus.event('telegram-verified', { bot, allowedUserId: userId });
  return { ok: true, bot, allowedUserId: userId };
}

async function apiSetMode(body) {
  const mode = String(body.mode || '').trim();
  if (mode !== 'auto' && mode !== 'local') throw httpError(400, 'Режим должен быть auto или local');
  const localIps = sys.detectLanIps();
  const localIp = localIps.length ? localIps[0].address : '';
  saveWizard({ mode, localIp: mode === 'local' ? localIp : '' });
  bus.log('installer', 'Режим связи: ' + (mode === 'local' ? 'Локальная сеть / Tailscale' + (localIp ? ' (' + localIp + ')' : '') : 'Авто-туннель HTTPS (Cloudflare → Pinggy)'));
  return { ok: true, mode, localIps };
}

async function apiTestMessage() {
  const paths = getPaths();
  if (!bridge.detectInstalled(paths)) throw httpError(400, 'Мост ещё не установлен. Завершите шаг 4.');
  const cfg = bridge.readBridgeConfig(paths);
  if (!cfg.token || !Number.isFinite(cfg.allowedUserId)) throw httpError(400, 'В .env не заполнены TELEGRAM_BOT_TOKEN или ALLOWED_USER_ID');
  const ov = await buildOverview();
  const httpsBase = ov.tunnel.mode === 'auto' && ov.tunnel.url && /^https:\/\//i.test(ov.tunnel.url) ? ov.tunnel.url : '';
  const link = ov.tunnel.shareUrl || (httpsBase && cfg.accessKey ? httpsBase.replace(/\/+$/, '') + '/?key=' + encodeURIComponent(cfg.accessKey) : '');
  const text =
    '✅ OpenCode TG Bridge установлен и работает!\n\n' +
    'Откройте веб-приложение на телефоне — OpenCode и файлы компьютера всегда под рукой.' +
    (link ? '\n\nСсылка для Safari:\n' + link : '') +
    (ov.tunnel.mode === 'auto' && !httpsBase ? '\n\nHTTPS-туннель ещё поднимается — ссылка появится в панели управления через несколько секунд.' : '');
  let replyMarkup;
  if (httpsBase && cfg.accessKey) {
    const webAppUrl = httpsBase.replace(/\/+$/, '') + '/?key=' + encodeURIComponent(cfg.accessKey);
    const rows = [[{ text: '📱 Открыть приложение', web_app: { url: webAppUrl } }]];
    if (link) rows.push([{ text: '🌐 Открыть в Safari', url: link }]);
    replyMarkup = { inline_keyboard: rows };
  } else if (link && /^https?:\/\//i.test(link)) {
    replyMarkup = { inline_keyboard: [[{ text: '🌐 Открыть ссылку', url: link }]] };
  }
  bus.log('system', 'Отправляем тестовое сообщение в Telegram (chat_id ' + cfg.allowedUserId + ')…');
  try {
    const result = await tg.sendMessage(cfg.token, cfg.allowedUserId, text, { replyMarkup });
    bus.log('system', '✔ Тестовое сообщение отправлено (message_id ' + result.message_id + ')');
    return { ok: true, messageId: result.message_id, link, mode: ov.tunnel.mode };
  } catch (err) {
    const msg = tg.friendlyTelegramError(err);
    bus.log('system', '✖ Не удалось отправить тестовое сообщение: ' + msg, 'error');
    throw httpError(400, msg);
  }
}

async function apiBridgeOp(op) {
  if (installJob.active) throw httpError(409, 'Идёт установка — дождитесь завершения');
  if (bridgeOpLock) throw httpError(409, 'Уже выполняется операция: ' + bridgeOpLock);
  bridgeOpLock = op;
  const paths = getPaths();
  try {
    if (op === 'start') {
      bus.log('system', '▶ Запуск моста…');
      await bridge.startBridge(paths, (l) => bus.log('system', l));
    } else if (op === 'stop') {
      bus.log('system', '▶ Остановка моста…');
      await bridge.stopBridge(paths, (l) => bus.log('system', l));
      bus.log('system', 'Мост остановлен.');
    } else if (op === 'restart') {
      bus.log('system', '▶ Перезапуск моста…');
      await bridge.restartBridge(paths, (l) => bus.log('system', l));
      bus.log('system', 'Мост перезапущен.');
    } else {
      throw httpError(400, 'Неизвестная операция');
    }
    invalidateCaches();
    return { ok: true, overview: await buildOverview({ fresh: true }) };
  } catch (err) {
    if (err && err.httpStatus) throw err;
    const msg = err && err.message ? err.message : String(err);
    bus.log('system', '✖ Ошибка операции «' + op + '»: ' + msg, 'error');
    throw httpError(500, msg);
  } finally {
    bridgeOpLock = null;
  }
}

async function apiUpdateConfig(body) {
  const paths = getPaths();
  if (!bridge.detectInstalled(paths)) throw httpError(400, 'Мост не установлен');
  const cfg = bridge.readBridgeConfig(paths);
  const userId = body.allowedUserId !== undefined && body.allowedUserId !== null ? String(body.allowedUserId).trim() : cfg.allowedRaw;
  if (!/^\d{1,15}$/.test(userId) || Number(userId) <= 0) throw httpError(400, 'ALLOWED_USER_ID должен состоять только из цифр');
  const updates = { ALLOWED_USER_ID: userId };
  const newToken = String(body.token || '').trim();
  let bot = null;
  if (newToken) {
    if (!tg.isValidTokenFormat(newToken)) throw httpError(400, 'Неверный формат токена TELEGRAM_BOT_TOKEN');
    try {
      bot = await tg.getMe(newToken, { timeoutMs: 9000 });
    } catch (err) {
      throw httpError(400, tg.friendlyTelegramError(err));
    }
    updates.TELEGRAM_BOT_TOKEN = newToken;
  }
  updateEnvFile(paths.envPath, updates);
  invalidateCaches();
  saveWizard({ token: newToken || cfg.token, allowedUserId: userId, bot: bot || loadWizard().bot || null });
  let check = { ok: true, bot };
  if (!bot) {
    check = await getBotCached(newToken || cfg.token);
    bot = check.ok ? check.bot : null;
  }
  bus.log('system', 'Настройки Telegram обновлены: ALLOWED_USER_ID=' + userId + (newToken ? ', токен заменён' + (bot && bot.username ? ' (@' + bot.username + ')' : '') : ', токен без изменений') + '. Мост подхватит изменения автоматически.');
  return { ok: true, bot, allowedUserId: userId, warning: check.ok ? null : check.error };
}

async function apiUninstall() {
  if (installJob.active) throw httpError(409, 'Дождитесь окончания установки');
  if (toolJobs.running) throw httpError(409, 'Дождитесь окончания установки инструмента');
  if (bridgeOpLock) throw httpError(409, 'Дождитесь окончания операции с мостом');
  const paths = getPaths();
  bus.log('system', '▶ Полное удаление OpenCode TG Bridge…');
  await bridge.stopBridge(paths, (l) => bus.log('system', l));
  const removed = [];
  try {
    if (fs.existsSync(paths.bridgeDir)) {
      fs.rmSync(paths.bridgeDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
      removed.push(paths.bridgeDir);
      bus.log('system', 'Удалён каталог ' + paths.bridgeDir + ' (включая backups, .env, state.json и логи)');
    }
  } catch (err) {
    throw httpError(500, 'Не удалось удалить ' + paths.bridgeDir + ': ' + (err.message || err));
  }
  try {
    if (fs.existsSync(paths.pluginPath)) {
      const content = fs.readFileSync(paths.pluginPath, 'utf8');
      if (/tg-bridge|tg-autostart/i.test(content)) {
        fs.rmSync(paths.pluginPath, { force: true });
        removed.push(paths.pluginPath);
        bus.log('system', 'Удалён плагин автозапуска ' + paths.pluginPath);
      }
    }
  } catch (err) {
    bus.log('system', 'Не удалось удалить плагин: ' + (err.message || err), 'warn');
  }
  // Ярлыки (Рабочий стол и меню «Пуск»), запись в «Установленных приложениях» и папка установки
  try {
    const sysRes = integration.uninstallSystemArtifacts((l) => bus.log('system', l));
    for (const p of sysRes.removedShortcuts || []) removed.push(p);
    if (sysRes.scheduledInstallDirRemoval) {
      bus.log('system', 'Каталог установки ' + sysRes.installDir + ' будет удалён после закрытия окна.');
    }
    removed.push(sysRes.uninstallKey);
  } catch (err) {
    bus.log('system', 'Не удалось удалить системные компоненты: ' + ((err && err.message) || err), 'warn');
  }
  try {
    if (fs.existsSync(paths.stateFile)) fs.rmSync(paths.stateFile, { force: true });
  } catch {}
  installJob.options = normalizeInstallOptions();
  installJob.steps = initialSteps(installJob.options);
  installJob.result = null;
  installJob.lastError = null;
  installJob.completedAt = null;
  invalidateCaches();
  bus.log('system', '✔ Полное удаление завершено.');
  return { ok: true, removed };
}

async function apiSystemShortcut(body) {
  const location = String((body && body.location) || '').trim();
  if (location !== 'desktop' && location !== 'startmenu') {
    throw httpError(400, 'Укажите location: desktop или startmenu');
  }
  try {
    const shortcut = integration.createShortcut(location, (l) => bus.log('system', l));
    invalidateCaches();
    return { ok: true, shortcut, system: integration.getSystemStatus({ freshRegistry: true }) };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    bus.log('system', '✖ Не удалось создать ярлык: ' + msg, 'error');
    throw httpError(500, msg);
  }
}

async function apiSystemInstall() {
  try {
    bus.log('system', '▶ Установка панели управления в систему…');
    const res = await integration.installLauncherToSystem({
      log: (l) => bus.log('system', l),
      desktopShortcut: false,
      startMenuShortcut: true,
    });
    invalidateCaches();
    return { ok: true, system: res.system };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    bus.log('system', '✖ Не удалось установить панель управления в систему: ' + msg, 'error');
    throw httpError(500, msg);
  }
}

// ---------------------------------------------------------------------------
// Роутер
// ---------------------------------------------------------------------------
async function handleApi(req, res, url, method) {
  const pathname = url.pathname;
  if (method === 'GET' && pathname === '/api/ping') {
    return sendJson(res, 200, { ok: true, time: Date.now() });
  }
  if (method === 'GET' && pathname === '/api/overview') {
    const fresh = url.searchParams.get('fresh') === '1';
    const ov = await buildOverview({ fresh });
    return sendJson(res, 200, ov);
  }
  if (method === 'GET' && pathname === '/api/diagnostics') {
    const paths = getPaths();
    const items = await getDiagnostics(paths, true);
    return sendJson(res, 200, { ok: true, items, checkedAt: Date.now() });
  }
  if (method === 'GET' && pathname === '/api/events') {
    const channel = url.searchParams.get('channel') === 'bridge' ? 'bridge' : 'installer';
    bus.subscribe(req, res, channel);
    return;
  }
  if (method === 'GET' && pathname === '/api/bridge-log') {
    const lines = Math.max(10, Math.min(1000, Number(url.searchParams.get('lines')) || 200));
    const paths = getPaths();
    return sendJson(res, 200, { ok: true, lines: bridge.readLogTail(paths.bridgeLogPath, lines) });
  }

  if (method !== 'POST') throw httpError(405, 'Метод не поддерживается');
  const body = await readJsonBody(req);

  if (pathname === '/api/tools/install') {
    const out = await installTool(String(body.tool || ''));
    return sendJson(res, 200, out);
  }
  if (pathname === '/api/telegram/verify') {
    const out = await apiVerifyTelegram(body);
    return sendJson(res, 200, out);
  }
  if (pathname === '/api/mode') {
    const out = await apiSetMode(body);
    return sendJson(res, 200, out);
  }
  if (pathname === '/api/install') {
    const out = await startInstallJob(body);
    return sendJson(res, 200, out);
  }
  if (pathname === '/api/test-message') {
    const out = await apiTestMessage();
    return sendJson(res, 200, out);
  }
  if (pathname === '/api/bridge/start') return sendJson(res, 200, await apiBridgeOp('start'));
  if (pathname === '/api/bridge/stop') return sendJson(res, 200, await apiBridgeOp('stop'));
  if (pathname === '/api/bridge/restart') return sendJson(res, 200, await apiBridgeOp('restart'));
  if (pathname === '/api/config') return sendJson(res, 200, await apiUpdateConfig(body));
  if (pathname === '/api/system/shortcut') return sendJson(res, 200, await apiSystemShortcut(body));
  if (pathname === '/api/system/install') return sendJson(res, 200, await apiSystemInstall());
  if (pathname === '/api/uninstall') return sendJson(res, 200, await apiUninstall());
  throw httpError(404, 'Неизвестный метод API: ' + pathname);
}

async function requestHandler(req, res) {
  touch();
  let url;
  try {
    url = new URL(req.url || '/', 'http://127.0.0.1');
  } catch {
    res.writeHead(400).end('Bad request');
    return;
  }
  const method = (req.method || 'GET').toUpperCase();
  const pathname = url.pathname;

  try {
    if (pathname === '/healthz' && method === 'GET') {
      let installed = false;
      try {
        installed = bridge.detectInstalled(getPaths());
      } catch {}
      return sendJson(res, 200, { ok: true, service: SERVICE, version: VERSION, port: serverPort, installed, mode: loadWizard().mode === 'local' ? 'local' : 'auto', uninstall: UNINSTALL_MODE });
    }
    if (pathname.startsWith('/api/')) {
      if (!originAllowed(req)) {
        return sendJson(res, 403, { ok: false, error: 'Запрос с чужого Origin отклонён' });
      }
      if (!isAuthorized(req, url)) {
        return sendJson(res, 401, { ok: false, error: 'Требуется токен запуска мастера' });
      }
      await handleApi(req, res, url, method);
      return;
    }
    if (method === 'GET' || method === 'HEAD') {
      serveStatic(req, res, url);
      return;
    }
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
  } catch (err) {
    const status = Number(err && err.httpStatus) || 500;
    const message = err && err.message ? err.message : 'Внутренняя ошибка';
    if (status >= 500) bus.log('system', 'Ошибка сервера мастера: ' + message, 'error');
    if (!res.headersSent) {
      if (pathname.startsWith('/api/')) sendJson(res, status, { ok: false, error: message });
      else {
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(message);
      }
    } else {
      try {
        res.end();
      } catch {}
    }
  }
}

// ---------------------------------------------------------------------------
// Запуск сервера
// ---------------------------------------------------------------------------
const server = http.createServer((req, res) => {
  requestHandler(req, res).catch((err) => {
    console.error('[installer] requestHandler error:', err);
    try {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Внутренняя ошибка сервера мастера' });
      else res.end();
    } catch {}
  });
});

server.on('clientError', (err, socket) => {
  try {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  } catch {}
});

function listenOnce(port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server.address().port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function main() {
  ensureDir(PUBLIC_DIR);
  initBridgeTail();
  const tailTimer = setInterval(pollBridgeTail, 500);
  if (tailTimer.unref) tailTimer.unref();

  let port;
  try {
    port = await listenOnce(REQUESTED_PORT);
  } catch (err) {
    if (REQUESTED_PORT && err && err.code === 'EADDRINUSE') {
      port = await listenOnce(0);
    } else {
      throw err;
    }
  }
  serverPort = port;
  touch();
  const readyUrl = `http://127.0.0.1:${port}/?t=${encodeURIComponent(TOKEN)}`;
  console.log(`[installer] OpenCode TG Bridge Setup & Control Wizard v${VERSION}`);
  console.log(`[installer] Payload: ${payloadDir()}`);
  console.log(`[installer] Bridge target: ${getPaths().bridgeDir}`);
  console.log(`OPENCODE_TG_INSTALLER_READY ${readyUrl}`);
  bus.log('installer', 'Мастер установки OpenCode TG Bridge v' + VERSION + ' запущен');
  bus.log('installer', 'Локальный сервер: http://127.0.0.1:' + port + ' · каталог установки: ' + getPaths().bridgeDir);
  if (UNINSTALL_MODE) bus.log('installer', 'Режим запуска: --uninstall (подтверждение полного удаления)');

  if (IDLE_MS > 0) {
    const idleTimer = setInterval(() => {
      if (installJob.active || toolJobs.running || bridgeOpLock) return;
      if (sseClients > 0) return;
      if (Date.now() - lastActivity > IDLE_MS) {
        console.log('[installer] Нет активности — завершаем работу сервера мастера.');
        shutdown(0);
      }
    }, 5000);
    if (idleTimer.unref) idleTimer.unref();
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    for (const c of bus.clients) {
      try {
        c.res.end();
      } catch {}
    }
  } catch {}
  try {
    server.close(() => process.exit(code));
  } catch {
    process.exit(code);
  }
  setTimeout(() => process.exit(code), 1500).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGBREAK', () => shutdown(0));
process.on('uncaughtException', (err) => {
  console.error('[installer] uncaughtException:', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (err) => {
  console.error('[installer] unhandledRejection:', err && err.stack ? err.stack : err);
});

main().catch((err) => {
  console.error('[installer] Критическая ошибка запуска:', err);
  process.exit(1);
});
