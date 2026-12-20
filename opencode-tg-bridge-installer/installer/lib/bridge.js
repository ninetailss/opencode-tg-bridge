// Управление жизненным циклом моста OpenCode TG Bridge: конфиг, здоровье, старт/стоп/рестарт, хвост лога.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { readEnvFile, readJsonSafe } from './paths.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

export function readBridgeConfig(paths) {
  const env = readEnvFile(paths.envPath);
  const portNum = Number(env.WEBAPP_PORT || 4097);
  const port = Number.isInteger(portNum) && portNum > 0 && portNum < 65536 ? portNum : 4097;
  const allowedRaw = String(env.ALLOWED_USER_ID || '').trim();
  const allowedUserId = /^\d+$/.test(allowedRaw) ? Number(allowedRaw) : NaN;
  return {
    token: String(env.TELEGRAM_BOT_TOKEN || '').trim(),
    allowedUserId,
    allowedRaw,
    opencodeUrl: String(env.OPENCODE_URL || 'http://127.0.0.1:4096').trim(),
    opencodePassword: String(env.OPENCODE_PASSWORD || '').trim(),
    port,
    accessKey: String(env.WEBAPP_ACCESS_KEY || '').trim(),
    publicUrl: String(env.WEBAPP_PUBLIC_URL || '').trim().replace(/\/+$/, ''),
    host: String(env.WEBAPP_HOST || '127.0.0.1').trim() || '127.0.0.1',
    telegramApiIp: String(env.TELEGRAM_API_IP || '').trim(),
    telegramProxyUrl: String(env.TELEGRAM_PROXY_URL || '').trim(),
  };
}

export function detectInstalled(paths) {
  try {
    if (!fs.existsSync(path.join(paths.bridgeDir, 'src', 'index.js'))) return false;
    if (!fs.existsSync(paths.envPath)) return false;
    const cfg = readBridgeConfig(paths);
    return Boolean(cfg.token) && Number.isFinite(cfg.allowedUserId) && cfg.allowedUserId > 0 && Boolean(cfg.accessKey);
  } catch {
    return false;
  }
}

export function readPidInfo(paths) {
  const j = readJsonSafe(paths.pidPath, null);
  const pid = Number(j && j.pid);
  return j && Number.isInteger(pid) && pid > 0 ? { ...j, pid } : null;
}

export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function processCommandLine(pid) {
  try {
    if (process.platform === 'win32') {
      const res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`],
        { encoding: 'utf8', timeout: 5000, windowsHide: true }
      );
      return String(res.stdout || '').trim();
    }
    const res = spawnSync('ps', ['-p', String(Number(pid)), '-o', 'command='], { encoding: 'utf8', timeout: 3000 });
    return String(res.stdout || '').trim();
  } catch {
    return '';
  }
}

export function killTree(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('taskkill.exe', ['/PID', String(n), '/T', '/F'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
      return r.status === 0;
    }
    try {
      process.kill(n, 'SIGTERM');
      return true;
    } catch {
      return false;
    }
  } catch {
    return false;
  }
}

export async function checkHealth(port, timeoutMs = 1200) {
  try {
    const resp = await fetch(`http://127.0.0.1:${Number(port)}/healthz`, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
    if (!resp.ok) return null;
    const json = await resp.json();
    return json && json.service === 'tg-bridge' ? json : null;
  } catch {
    return null;
  }
}

export async function fetchBridgeStatus(cfg, timeoutMs = 2600) {
  try {
    const headers = { Accept: 'application/json' };
    if (cfg.accessKey) headers['X-Access-Key'] = cfg.accessKey;
    const resp = await fetch(`http://127.0.0.1:${cfg.port}/api/status`, { headers, signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
    if (!resp.ok) return null;
    const json = await resp.json();
    return json && json.ok ? json : null;
  } catch {
    return null;
  }
}

function normDir(p) {
  return path.resolve(String(p || '')).toLowerCase().replace(/\//g, '\\');
}

function cmdMatchesDir(cmd, dir) {
  const c = String(cmd || '').toLowerCase().replace(/\//g, '\\');
  return Boolean(c) && c.includes(normDir(dir));
}

/** Останавливает мост (дерево процессов) и процесс туннеля из state.json. */
export async function stopBridge(paths, log = () => {}) {
  const cfg = readBridgeConfig(paths);
  const health = await checkHealth(cfg.port, 900);
  const pidInfo = readPidInfo(paths);
  const candidates = new Set();
  if (pidInfo && isPidAlive(pidInfo.pid)) candidates.add(pidInfo.pid);
  if (health && Number.isInteger(Number(health.pid)) && Number(health.pid) > 0 && isPidAlive(Number(health.pid))) {
    const hp = Number(health.pid);
    const cmd = processCommandLine(hp);
    if (candidates.has(hp) || cmdMatchesDir(cmd, paths.bridgeDir)) candidates.add(hp);
  }

  const state = readJsonSafe(paths.bridgeStatePath, null);
  const tunnelPid = Number(state && state.tunnel && state.tunnel.pid);
  const tunnelProvider = state && state.tunnel ? String(state.tunnel.provider || '') : '';

  let stoppedAny = false;
  for (const pid of candidates) {
    const cmd = processCommandLine(pid);
    const fromPidFile = Boolean(pidInfo && pidInfo.pid === pid);
    const looksLikeBridge = cmd ? cmdMatchesDir(cmd, paths.bridgeDir) : fromPidFile;
    if (!looksLikeBridge) {
      log(`PID ${pid} не относится к мосту в ${paths.bridgeDir} — пропускаем`);
      continue;
    }
    log(`Останавливаем мост (PID ${pid})…`);
    killTree(pid);
    stoppedAny = true;
  }

  if (Number.isInteger(tunnelPid) && tunnelPid > 0 && isPidAlive(tunnelPid) && !candidates.has(tunnelPid)) {
    const cmd = processCommandLine(tunnelPid);
    const looksLikeTunnel = !cmd || /cloudflared/i.test(cmd) || /pinggy|ssh/i.test(cmd);
    if (looksLikeTunnel) {
      log(`Останавливаем туннель ${tunnelProvider || 'auto'} (PID ${tunnelPid})…`);
      killTree(tunnelPid);
    }
  }

  const deadline = Date.now() + 7000;
  while (Date.now() < deadline) {
    const h = await checkHealth(cfg.port, 500);
    const anyAlive = [...candidates].some((p) => isPidAlive(p));
    if (!h && !anyAlive) break;
    if (!h && !anyAlive) break;
    await sleep(180);
  }
  const still = await checkHealth(cfg.port, 600);
  if (still) {
    // Процесс мог не совпасть с PID-файлом — добиваем только если он из нашего каталога
    const hp = Number(still.pid);
    if (hp && isPidAlive(hp) && cmdMatchesDir(processCommandLine(hp), paths.bridgeDir)) {
      log(`Мост всё ещё отвечает (PID ${hp}) — завершаем принудительно`);
      killTree(hp);
      await sleep(500);
    }
  }
  try {
    if (!(await checkHealth(cfg.port, 500)) && fs.existsSync(paths.pidPath)) fs.unlinkSync(paths.pidPath);
  } catch {}
  if (stoppedAny) log('Мост остановлен.');
  return { stopped: stoppedAny, running: Boolean(await checkHealth(cfg.port, 500)) };
}

/** Запускает мост в фоне и ждёт /healthz. */
export async function startBridge(paths, log = () => {}) {
  const cfg = readBridgeConfig(paths);
  const entry = path.join(paths.bridgeDir, 'src', 'index.js');
  if (!fs.existsSync(entry)) throw new Error('Не найден ' + entry + ' — сначала выполните установку.');
  const existing = await checkHealth(cfg.port, 900);
  if (existing) {
    const existingCmd = processCommandLine(Number(existing.pid));
    if (cmdMatchesDir(existingCmd, paths.bridgeDir)) {
      log(`Мост уже запущен (PID ${existing.pid}, порт ${existing.port}).`);
      return { ok: true, alreadyRunning: true, health: existing };
    }
    throw new Error('Порт ' + cfg.port + ' уже занят другим экземпляром моста (PID ' + existing.pid + '). Укажите другой WEBAPP_PORT.');
  }
  const env = { ...process.env, TG_BRIDGE_AUTOSTART: '1' };
  if (paths.isolatedHome) {
    env.USERPROFILE = paths.home;
    env.HOME = paths.home;
  }
  const child = spawn(process.execPath, [entry], {
    cwd: paths.bridgeDir,
    env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  let spawnErr = null;
  child.on('error', (err) => {
    spawnErr = err;
  });
  child.unref();
  log(`Запускаем мост: node src/index.js (PID ${child.pid ?? '?'}, порт ${cfg.port})…`);
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (spawnErr) throw new Error('Не удалось запустить процесс моста: ' + spawnErr.message);
    const health = await checkHealth(cfg.port, 900);
    if (health) {
      log(`Мост запущен и отвечает на /healthz (PID ${health.pid}, порт ${health.port}).`);
      return { ok: true, health };
    }
    await sleep(300);
  }
  const tail = readLogTail(paths.bridgeLogPath, 12);
  throw new Error('Мост не ответил на /healthz за 30 секунд.' + (tail.length ? '\n' + tail.join('\n') : ''));
}

export async function restartBridge(paths, log = () => {}) {
  await stopBridge(paths, log);
  await sleep(250);
  return startBridge(paths, log);
}

export async function getBridgeRuntime(paths) {
  const cfg = readBridgeConfig(paths);
  if (!fs.existsSync(paths.envPath)) return { cfg, running: false, health: null, status: null };
  const health = await checkHealth(cfg.port, 1100);
  const running = Boolean(health);
  const status = running ? await fetchBridgeStatus(cfg, 2600) : null;
  return { cfg, running, health, status };
}

/** Читает последние строки файла, не загружая его целиком. */
export function readLogTail(file, maxLines = 200, maxBytes = 96 * 1024) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size <= 0) return [];
    const size = Math.min(st.size, maxBytes);
    const start = st.size - size;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, start);
    fs.closeSync(fd);
    let text = buf.toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      if (nl >= 0) text = text.slice(nl + 1);
    }
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines.slice(-maxLines);
  } catch {
    return [];
  }
}

export { sleep };
