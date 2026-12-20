// Точка входа моста OpenCode ↔ Telegram.
// Запускается вручную (`npm start`) или плагином ~/.config/opencode/plugins/tg-autostart.ts.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  ensureEnvFile,
  loadEnv,
  getConfig,
  getSecrets,
  describeConfig,
  LOG_PATH,
  PID_PATH,
  STATE_PATH,
  ENV_PATH,
  BACKUPS_DIR,
  BASE_DIR,
  ENTRY_PATH,
  APP_VERSION,
} from './config.js';
import { initLogger, log } from './logger.js';
import { Store } from './store.js';
import { OpenCodeClient, runEventLoop } from './opencode.js';
import { BridgeBot } from './bot.js';
import { createWebApp, listenWithRetry } from './webapp.js';
import { EventHub } from './event-hub.js';
import { TunnelManager } from './tunnel.js';

const startedAt = Date.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

let server = null;
let sseAbort = null;
let restarting = false;
let botManager = null;
let oc = null;
let store = null;
let eventHub = null;
let tunnelManager = null;
let lastEnvHash = '';
let botNextAttemptAt = 0;
let timers = [];

// ---------------------------------------------------------------------------
// PID-файл и проверка живости
// ---------------------------------------------------------------------------

function readPidInfo() {
  try {
    const info = JSON.parse(fs.readFileSync(PID_PATH, 'utf8'));
    return info && typeof info === 'object' ? info : null;
  } catch {
    return null;
  }
}

function isProcessAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

async function checkHealth(port, timeoutMs = 700) {
  try {
    const resp = await fetch(`http://127.0.0.1:${Number(port)}/healthz`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!resp.ok) return null;
    const json = await resp.json();
    return json && json.service === 'tg-bridge' ? json : null;
  } catch {
    return null;
  }
}

async function acquirePidLock() {
  const cfg = getConfig();
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const fd = fs.openSync(PID_PATH, 'wx');
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, port: cfg.port, startedAt: Date.now(), version: APP_VERSION }, null, 2));
      fs.closeSync(fd);
      return { ok: true };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      const info = readPidInfo();
      const oldPid = Number(info?.pid);
      if (Number.isInteger(oldPid) && oldPid > 0 && oldPid !== process.pid && isProcessAlive(oldPid)) {
        const port = Number(info?.port) || cfg.port;
        let health = await checkHealth(port, 1000);
        if (health) return { ok: false, reason: `мост уже запущен (PID ${health.pid}, порт ${health.port})` };
        // Возможен параллельный автозапуск: дадим другому экземпляру время подняться
        for (let i = 0; i < 5; i++) {
          await sleep(400);
          health = await checkHealth(port, 700);
          if (health) return { ok: false, reason: `мост уже запущен (PID ${health.pid}, порт ${health.port})` };
        }
        // Процесс с таким PID жив, но мост не отвечает — вероятно, PID переиспользован ОС.
      }
      try {
        fs.unlinkSync(PID_PATH);
      } catch {}
    }
  }
  return { ok: false, reason: 'не удалось получить PID-блокировку' };
}

/** Удаляет PID-файл, только если он принадлежит текущему процессу (или force). */
function releasePidFile(force = false) {
  try {
    const info = readPidInfo();
    if (force || (info && Number(info.pid) === process.pid)) fs.unlinkSync(PID_PATH);
  } catch {}
}

// ---------------------------------------------------------------------------
// Перезапуск моста (команда /restart_bridge, WebApp, смена порта)
// ---------------------------------------------------------------------------

async function restartBridge(reason = '') {
  if (restarting) return;
  restarting = true;
  log('INFO', `Перезапуск моста: ${reason || 'без причины'}`);
  try {
    sseAbort?.abort();
  } catch {}
  try {
    eventHub?.closeAll();
  } catch {}
  try {
    await tunnelManager?.stop();
  } catch (err) {
    log('WARN', 'Остановка туннеля при перезапуске: ' + (err?.message || err));
  }
  try {
    await botManager?.stop();
  } catch {}
  try {
    if (server) {
      server.close();
      server.closeAllConnections?.();
    }
  } catch {}
  for (const t of timers) {
    try {
      clearInterval(t);
    } catch {}
  }
  timers = [];
  try {
    fs.unwatchFile(ENV_PATH, onFileChanged);
  } catch {}
  // Освобождаем PID-файл до спавна, чтобы новый процесс смог взять блокировку
  releasePidFile(true);
  try {
    const child = spawn(process.execPath, [ENTRY_PATH], {
      cwd: BASE_DIR,
      env: { ...process.env, TG_BRIDGE_AUTOSTART: '1', TG_BRIDGE_RESTARTED_FROM: String(process.pid) },
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', (err) => log('ERROR', 'Не удалось запустить новый процесс моста: ' + err.message));
    child.unref();
    log('INFO', `Запущен новый процесс моста (PID ${child.pid ?? '?'})`);
  } catch (err) {
    log('ERROR', 'spawn нового процесса моста не удался: ' + err.message);
    restarting = false;
    return;
  }
  await sleep(250);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Синхронизация Telegram-бота с .env
// ---------------------------------------------------------------------------

async function syncBot(force = false) {
  const cfg = getConfig();
  const enabled = Boolean(cfg.token) && Number.isFinite(cfg.allowedUserId) && cfg.allowedUserId > 0;
  if (!enabled) {
    if (botManager.isRunning()) {
      log('INFO', 'Telegram-бот отключается: TELEGRAM_BOT_TOKEN/ALLOWED_USER_ID не заполнены');
      await botManager.stop();
    }
    return;
  }
  if (botManager.isRunning() || botManager.starting) return;
  const now = Date.now();
  if (!force && now < botNextAttemptAt) return;
  const ok = await botManager.start();
  if (ok) void botManager.syncPendingPermissions();
  if (!ok) botNextAttemptAt = Date.now() + 30000;
}

async function onEnvChanged() {
  try {
    const raw = fs.readFileSync(ENV_PATH, 'utf8');
    const hash = crypto.createHash('sha256').update(raw).digest('hex');
    if (hash === lastEnvHash) return;
    lastEnvHash = hash;
    const prev = getConfig();
    let next;
    try {
      next = loadEnv();
    } catch (err) {
      log('ERROR', 'Не удалось перечитать .env: ' + err.message);
      return;
    }
    log('INFO', 'Обнаружено изменение .env: ' + JSON.stringify(describeConfig(next)));
    oc.invalidate();
    if (next.port !== prev.port || next.host !== prev.host) {
      await restartBridge('изменение WEBAPP_PORT/WEBAPP_HOST в .env');
      return;
    }
    if (next.publicUrl !== prev.publicUrl) {
      await restartBridge('изменение WEBAPP_PUBLIC_URL в .env');
      return;
    }
    const botChanged =
      next.token !== prev.token ||
      next.allowedUserId !== prev.allowedUserId ||
      next.allowedRaw !== prev.allowedRaw;
    if (botChanged) {
      botNextAttemptAt = 0;
      if (botManager.isRunning() || botManager.starting) {
        log('INFO', 'Настройки Telegram изменились — перезапускаю бота');
        await botManager.stop();
      }
      await syncBot(true);
    }
  } catch (err) {
    log('ERROR', 'onEnvChanged: ' + (err?.message || err));
  }
}

function onFileChanged(curr, prev) {
  if (curr.mtimeMs !== prev.mtimeMs || curr.size !== prev.size) {
    void onEnvChanged();
  }
}

// ---------------------------------------------------------------------------
// Запуск
// ---------------------------------------------------------------------------

async function main() {
  ensureEnvFile();
  const cfg = loadEnv();
  initLogger(LOG_PATH, () => getSecrets(getConfig()));
  log('INFO', `=== OpenCode TG Bridge v${APP_VERSION}: запуск (PID ${process.pid}, Node ${process.version}, ${process.platform}/${process.arch}) ===`);
  log('INFO', 'Конфигурация: ' + JSON.stringify(describeConfig(cfg)));
  try {
    lastEnvHash = crypto.createHash('sha256').update(fs.readFileSync(ENV_PATH, 'utf8')).digest('hex');
  } catch {}
  try {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  } catch {}

  const lock = await acquirePidLock();
  if (!lock.ok) {
    log('INFO', `Мост не запускается: ${lock.reason}`);
    process.exit(0);
  }

  // Глобальные обработчики: сетевые сбои и неожиданные ошибки не должны ронять процесс
  process.on('uncaughtException', (err) => {
    log('ERROR', 'uncaughtException (процесс продолжает работу): ' + (err?.message || err), err);
  });
  process.on('unhandledRejection', (reason) => {
    log('ERROR', 'unhandledRejection: ' + (reason?.message || reason), reason instanceof Error ? reason : undefined);
  });
  process.on('exit', () => {
    try {
      tunnelManager?.killSync();
    } catch {}
    releasePidFile(false);
  });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) {
    try {
      process.on(sig, () => {
        void shutdown(sig);
      });
    } catch {}
  }

  store = new Store(STATE_PATH, (err) => log('WARN', 'store: ' + (err?.message || err)));
  if (store.pruneTokens()) store.save();
  oc = new OpenCodeClient({ getConfig, log });
  eventHub = new EventHub({ log });
  // Автоматический публичный HTTPS-туннель (если WEBAPP_PUBLIC_URL не задан статически)
  tunnelManager = new TunnelManager({
    getConfig,
    store,
    log,
    onUrlChange: (newUrl, oldUrl, info) => {
      log('INFO', `[tunnel] URL обновлён: ${oldUrl || '—'} → ${newUrl || '—'} (${info?.provider || info?.status || '—'})`);
      if (!botManager) return;
      botManager.syncMenuButton().catch((err) => log('WARN', '[bot] syncMenuButton: ' + (err?.message || err)));
      botManager.notifyTunnelUrlChange(newUrl, oldUrl, info).catch((err) => log('WARN', '[bot] notifyTunnelUrlChange: ' + (err?.message || err)));
    },
  });
  botManager = new BridgeBot({
    store,
    oc,
    restartBridge,
    tunnel: tunnelManager,
    getPublicUrl: () => tunnelManager?.getPublicUrl() || '',
    getWebAppClientCount: () => eventHub?.clientCount || 0,
  });

  // HTTP-сервер (WebApp + API). eventHub рассылает SSE-события OpenCode веб-клиентам.
  const app = createWebApp({
    store,
    oc,
    restartBridge,
    log,
    getStartedAt: () => startedAt,
    events: eventHub,
    getPublicUrl: () => tunnelManager?.getPublicUrl() || '',
    getTunnelInfo: () => tunnelManager?.getInfo() || null,
  });
  try {
    server = await listenWithRetry(app, cfg.port, cfg.host, { attempts: 40, delayMs: 250 });
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      const health = await checkHealth(cfg.port, 1000);
      if (health) {
        log('INFO', `Порт ${cfg.port} уже занят другим экземпляром моста (PID ${health.pid}) — выходим`);
        releasePidFile(false);
        process.exit(0);
      }
    }
    log('ERROR', `Не удалось запустить веб-сервер на ${cfg.host}:${cfg.port}: ${err?.message || err}`, err);
    releasePidFile(false);
    process.exit(1);
  }
  server.on('error', (err) => log('ERROR', 'HTTP-сервер: ' + (err?.message || err)));
  log('INFO', `Веб-интерфейс/API: http://${cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host}:${cfg.port}`);

  // SSE-поток событий OpenCode
  sseAbort = new AbortController();
  const ssePromise = runEventLoop({
    client: oc,
    log,
    signal: sseAbort.signal,
    onEvent: (ev) => {
      try {
        eventHub?.broadcast(ev);
      } catch {}
      if (botManager && botManager.isRunning()) return botManager.handleEvent(ev);
    },
    onConnected: () => {
      try {
        eventHub?.broadcast({ type: 'bridge.connected', data: { at: Date.now() } });
      } catch {}
      if (botManager && botManager.isRunning()) return botManager.syncPendingPermissions();
    },
    onConnectionError: (err) => {
      if (botManager && botManager.isRunning()) {
        return botManager.notifyOpenCodeConnectionError(err?.message || err);
      }
    },
  });
  ssePromise
    .then(() => log('INFO', 'Цикл SSE остановлен'))
    .catch((err) => log('ERROR', 'Цикл SSE завершился с ошибкой: ' + (err?.message || err)));

  // Запуск автоматического HTTPS-туннеля (не блокирует старт; при статическом WEBAPP_PUBLIC_URL не запускается)
  void tunnelManager.start().catch((err) => log('ERROR', 'Запуск туннеля: ' + (err?.message || err)));

  // Первичная попытка запуска Telegram-бота (не блокирует старт моста) и периодические проверки
  void syncBot(true).catch((err) => log('ERROR', 'syncBot: ' + (err?.message || err)));
  timers.push(
    setInterval(() => {
      try {
        botManager.cleanupPending();
      } catch (err) {
        log('WARN', 'cleanupPending: ' + (err?.message || err));
      }
      syncBot(false).catch((err) => log('ERROR', 'syncBot: ' + (err?.message || err)));
    }, 15000)
  );
  fs.watchFile(ENV_PATH, { interval: 2000 }, onFileChanged);
  log('INFO', 'Мост запущен и готов к работе');
}

async function shutdown(sig) {
  log('INFO', `Получен сигнал ${sig} — завершение работы`);
  try {
    sseAbort?.abort();
  } catch {}
  try {
    eventHub?.closeAll();
  } catch {}
  try {
    await tunnelManager?.stop();
  } catch {}
  try {
    await botManager?.stop();
  } catch {}
  try {
    if (server) {
      server.close();
      server.closeAllConnections?.();
    }
  } catch {}
  for (const t of timers) {
    try {
      clearInterval(t);
    } catch {}
  }
  try {
    fs.unwatchFile(ENV_PATH, onFileChanged);
  } catch {}
  releasePidFile(false);
  process.exit(0);
}

main().catch((err) => {
  try {
    log('ERROR', 'Критическая ошибка запуска: ' + (err?.message || err), err);
  } catch {
    console.error(err);
  }
  releasePidFile(false);
  process.exit(1);
});
