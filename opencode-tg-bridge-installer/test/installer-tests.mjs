// Изолированные тесты интеграции OpenCode TG Bridge с Windows:
// подмена LOCALAPPDATA, USERPROFILE/OC_TG_HOME, Рабочего стола, меню «Пуск» и тестовая ветка реестра HKCU
// (реальный HKCU\...\Uninstall\OpenCodeTGBridge и реальные ярлыки не затрагиваются).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const INSTALLER_ROOT = path.resolve(TEST_DIR, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const RUN_ID = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;

// Путь с пробелами намеренно — проверяем кавычки в cmd/rmdir/PowerShell/реестре.
const BASE = path.join(os.tmpdir(), `oc tg bridge test ${RUN_ID}`);
const HOME = path.join(BASE, 'home');
const LOCALAPPDATA = path.join(BASE, 'Local App Data');
const APPDATA = path.join(BASE, 'Roaming App Data');
const DESKTOP = path.join(HOME, 'Desktop');
const START_MENU = path.join(APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
const INSTALL_DIR = path.join(LOCALAPPDATA, 'Programs', 'OpenCodeTGBridge');
const REG_PARENT_KEY = `HKCU\\Software\\OpenCodeTGBridgeTests\\${RUN_ID}`;
const REG_KEY = `${REG_PARENT_KEY}\\Uninstall`;
const REG_PARENT_PS = `HKCU:\\Software\\OpenCodeTGBridgeTests\\${RUN_ID}`;
const TOKEN = 'test-installer-token-' + RUN_ID;

fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(LOCALAPPDATA, { recursive: true });
fs.mkdirSync(APPDATA, { recursive: true });
fs.mkdirSync(DESKTOP, { recursive: true });
fs.mkdirSync(START_MENU, { recursive: true });

const isolatedEnv = {
  ...process.env,
  USERPROFILE: HOME,
  HOME,
  OC_TG_HOME: HOME,
  LOCALAPPDATA,
  APPDATA,
  OC_TG_INSTALL_DIR: INSTALL_DIR,
  OC_TG_DESKTOP_DIR: DESKTOP,
  OC_TG_START_MENU_DIR: START_MENU,
  OC_TG_REGISTRY_KEY: REG_KEY,
};

// Подменяем окружение и для текущего процесса (прямые вызовы integration.js),
// и для дочерних серверов/лаунчеров.
for (const [k, v] of Object.entries(isolatedEnv)) process.env[k] = v;

// Подготовим «установленный мост» в изолированном home — для проверки полного удаления.
const BRIDGE_DIR = path.join(HOME, '.config', 'opencode', 'tg-bridge');
const PLUGIN_PATH = path.join(HOME, '.config', 'opencode', 'plugins', 'tg-autostart.ts');
fs.mkdirSync(path.join(BRIDGE_DIR, 'src'), { recursive: true });
fs.mkdirSync(path.dirname(PLUGIN_PATH), { recursive: true });
fs.writeFileSync(path.join(BRIDGE_DIR, 'src', 'index.js'), '// fake isolated bridge\n', 'utf8');
fs.writeFileSync(path.join(BRIDGE_DIR, '.env'), 'WEBAPP_PORT=41397\nWEBAPP_ACCESS_KEY=testkey\n', 'utf8');
fs.writeFileSync(PLUGIN_PATH, '// tg-autostart plugin for isolated test\n', 'utf8');

const DESKTOP_LNK = path.join(DESKTOP, 'OpenCode TG Bridge.lnk');
const START_MENU_LNK = path.join(START_MENU, 'OpenCode TG Bridge.lnk');
const INSTALL_EXE = path.join(INSTALL_DIR, 'OpenCode-TG-Bridge-Setup.exe');
const INSTALL_ICON = path.join(INSTALL_DIR, 'launcher', 'app.ico');

const children = [];
function spawnTracked(cmd, args, opts = {}) {
  const child = spawn(cmd, args, opts);
  children.push(child);
  return child;
}

async function killChild(child) {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill();
  } catch {}
  await sleep(250);
  if (child.exitCode === null) {
    try {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {}
  }
}

function runPowerShell(script, env = {}, timeoutMs = 20000) {
  const r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${script}`],
    { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, cwd: BASE, env: { ...process.env, ...env } }
  );
  return { ok: r.status === 0, status: r.status, stdout: String(r.stdout || '').trim(), stderr: String(r.stderr || '').trim() };
}

function queryRegistry() {
  const script = [
    '$k = $env:OC_TEST_REG_PSKEY;',
    "if (-not (Test-Path -LiteralPath $k)) { Write-Output 'null'; exit 0 };",
    '$p = Get-ItemProperty -LiteralPath $k;',
    '[pscustomobject]@{ DisplayName = $p.DisplayName; DisplayVersion = $p.DisplayVersion; Publisher = $p.Publisher; DisplayIcon = $p.DisplayIcon; InstallLocation = $p.InstallLocation; UninstallString = $p.UninstallString; NoModify = $p.NoModify; NoRepair = $p.NoRepair } | ConvertTo-Json -Compress',
  ].join(' ');
  const res = runPowerShell(script, { OC_TEST_REG_PSKEY: `HKCU:\\Software\\OpenCodeTGBridgeTests\\${RUN_ID}\\Uninstall` });
  if (!res.ok) throw new Error('Registry query failed: ' + (res.stderr || res.stdout));
  const raw = res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop() || '';
  return raw === 'null' ? null : JSON.parse(raw);
}

function registryKeyExists() {
  const res = runPowerShell(
    "if (Test-Path -LiteralPath $env:OC_TEST_REG_PSKEY) { '1' } else { '0' }",
    { OC_TEST_REG_PSKEY: `HKCU:\\Software\\OpenCodeTGBridgeTests\\${RUN_ID}\\Uninstall` }
  );
  return res.ok && res.stdout.includes('1');
}

function queryShortcut(lnkPath) {
  const script =
    '$ws = New-Object -ComObject WScript.Shell; ' +
    '$sc = $ws.CreateShortcut($env:OC_TEST_LNK); ' +
    '[pscustomobject]@{ TargetPath = $sc.TargetPath; WorkingDirectory = $sc.WorkingDirectory; IconLocation = $sc.IconLocation; Description = $sc.Description } | ConvertTo-Json -Compress';
  const res = runPowerShell(script, { OC_TEST_LNK: lnkPath });
  if (!res.ok) throw new Error('Shortcut query failed: ' + (res.stderr || res.stdout));
  const raw = res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop() || '';
  return JSON.parse(raw);
}

function norm(p) {
  return path.resolve(String(p || '')).toLowerCase();
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

async function waitForFile(file, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return true;
    await sleep(100);
  }
  return false;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

async function startServer(extraArgs = []) {
  const child = spawnTracked(
    process.execPath,
    [path.join(INSTALLER_ROOT, 'installer', 'server.js'), '--port', '0', '--token', TOKEN, '--no-idle-exit', ...extraArgs],
    {
      cwd: BASE,
      env: isolatedEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => {
    out += d.toString('utf8');
  });
  child.stderr.on('data', (d) => {
    err += d.toString('utf8');
  });
  const deadline = Date.now() + 10000;
  let port = 0;
  while (Date.now() < deadline) {
    const m = out.match(/OPENCODE_TG_INSTALLER_READY http:\/\/127\.0\.0\.1:(\d+)\/\?t=/);
    if (m) {
      port = Number(m[1]);
      break;
    }
    if (child.exitCode !== null) break;
    await sleep(100);
  }
  if (!port) throw new Error('Server did not become ready.\nstdout: ' + out + '\nstderr: ' + err);
  const api = async (pathname, { method = 'GET', body } = {}) => {
    const headers = { 'X-Installer-Token': TOKEN };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25000),
    });
    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text };
    }
    return { status: resp.status, json };
  };
  return { child, port, api, getLog: () => 'stdout:\n' + out + '\nstderr:\n' + err };
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  \u2714 ' + name);
  } catch (err) {
    failures.push({ name, err });
    console.log('  \u2716 ' + name + '\n    ' + String((err && err.stack) || err).split('\n').join('\n    '));
  }
}

async function main() {
  let server = null;
  try {
    server = await startServer();
    const api = server.api;

    await test('healthz и overview: изолированные пути и начальное состояние системы', async () => {
      const h = await api('/healthz');
      assert.equal(h.status, 200);
      assert.equal(h.json.ok, true);
      assert.equal(h.json.uninstall, false);
      const ov = await api('/api/overview?fresh=1');
      assert.equal(ov.status, 200);
      assert.equal(ov.json.launch.uninstall, false);
      assert.equal(norm(ov.json.paths.bridgeDir), norm(BRIDGE_DIR));
      assert.equal(norm(ov.json.system.installDir), norm(INSTALL_DIR));
      assert.equal(ov.json.system.installed, false);
      assert.equal(ov.json.system.desktopShortcutExists, false);
      assert.equal(ov.json.system.startMenuShortcutExists, false);
      assert.equal(ov.json.system.registered, false);
      assert.equal(ov.json.system.uninstallKey, REG_KEY);
    });

    await test('POST /api/system/install: копирует лаунчер и мастер, пишет реестр и ярлык меню «Пуск»', async () => {
      const res = await api('/api/system/install', { method: 'POST', body: {} });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.equal(res.json.ok, true);
      assert.equal(res.json.system.installed, true);
      assert.equal(res.json.system.registered, true);
      assert.equal(res.json.system.startMenuShortcutExists, true);
      assert.equal(res.json.system.desktopShortcutExists, false);

      for (const rel of [
        'OpenCode-TG-Bridge-Setup.exe',
        'Start-Installer.bat',
        'launcher/launcher.ps1',
        'launcher/launch-hidden.vbs',
        'launcher/OpenCodeTGSetup.cs',
        'launcher/app.ico',
        'launcher/uninstall-cleanup.ps1',
        'installer/server.js',
        'installer/lib/integration.js',
        'installer/lib/paths.js',
        'installer/public/app.js',
        'installer/public/app.css',
        'installer/public/index.html',
        'payload/tg-bridge/src/index.js',
        'payload/plugins/tg-autostart.ts',
      ]) {
        assert.ok(fs.existsSync(path.join(INSTALL_DIR, rel)), 'не скопирован файл: ' + rel);
      }

      const reg = queryRegistry();
      assert.ok(reg, 'ветка реестра не создана');
      assert.equal(reg.DisplayName, 'OpenCode TG Bridge');
      assert.equal(reg.DisplayVersion, '1.1.0');
      assert.equal(reg.Publisher, 'OpenCode Community');
      assert.equal(norm(reg.DisplayIcon), norm(INSTALL_EXE));
      assert.equal(norm(reg.InstallLocation), norm(INSTALL_DIR));
      assert.equal(reg.UninstallString, `"${INSTALL_EXE}" --uninstall`);
      assert.equal(Number(reg.NoModify), 1);
      assert.equal(Number(reg.NoRepair), 1);

      assert.ok(fs.existsSync(START_MENU_LNK), 'нет ярлыка в меню «Пуск»');
      assert.equal(fs.existsSync(DESKTOP_LNK), false);
      const lnk = queryShortcut(START_MENU_LNK);
      assert.equal(norm(lnk.TargetPath), norm(INSTALL_EXE));
      assert.equal(norm(lnk.WorkingDirectory), norm(INSTALL_DIR));
      assert.ok(String(lnk.IconLocation).toLowerCase().startsWith(norm(INSTALL_ICON)), 'иконка ярлыка: ' + lnk.IconLocation);
    });

    await test('POST /api/system/shortcut: создаёт ярлык на Рабочем столе и обновляет меню «Пуск»', async () => {
      const res = await api('/api/system/shortcut', { method: 'POST', body: { location: 'desktop' } });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.equal(res.json.ok, true);
      assert.equal(res.json.shortcut.location, 'desktop');
      assert.equal(res.json.system.desktopShortcutExists, true);
      assert.ok(fs.existsSync(DESKTOP_LNK));
      const lnk = queryShortcut(DESKTOP_LNK);
      assert.equal(norm(lnk.TargetPath), norm(INSTALL_EXE));
      assert.equal(norm(lnk.WorkingDirectory), norm(INSTALL_DIR));
      assert.ok(String(lnk.IconLocation).toLowerCase().startsWith(norm(INSTALL_ICON)), 'иконка ярлыка: ' + lnk.IconLocation);

      const res2 = await api('/api/system/shortcut', { method: 'POST', body: { location: 'startmenu' } });
      assert.equal(res2.status, 200, JSON.stringify(res2.json));
      assert.equal(res2.json.system.startMenuShortcutExists, true);

      const bad = await api('/api/system/shortcut', { method: 'POST', body: { location: 'other' } });
      assert.equal(bad.status, 400);
    });

    await test('POST /api/uninstall: удаляет мост, плагин, ярлыки, реестр и отложенно каталог установки', async () => {
      const res = await api('/api/uninstall', { method: 'POST', body: {} });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      assert.equal(res.json.ok, true);
      assert.equal(fs.existsSync(BRIDGE_DIR), false, 'каталог моста не удалён');
      assert.equal(fs.existsSync(PLUGIN_PATH), false, 'плагин не удалён');
      assert.equal(fs.existsSync(DESKTOP_LNK), false, 'ярлык на Рабочем столе не удалён');
      assert.equal(fs.existsSync(START_MENU_LNK), false, 'ярлык в меню «Пуск» не удалён');
      assert.equal(registryKeyExists(), false, 'ветка реестра не удалена');
      // Отложенное удаление: каталог ещё существует сразу после ответа и исчезает через ~2 секунды.
      assert.equal(fs.existsSync(INSTALL_DIR), true, 'каталог установки удалён слишком рано (ожидалось отложенное удаление)');
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline && fs.existsSync(INSTALL_DIR)) await sleep(250);
      assert.equal(fs.existsSync(INSTALL_DIR), false, 'каталог установки не удалён отложенным cmd');
    });

    await test('сервер с флагом --uninstall сообщает режим удаления', async () => {
      const s2 = await startServer(['--uninstall']);
      try {
        const h = await s2.api('/healthz');
        assert.equal(h.status, 200);
        assert.equal(h.json.uninstall, true);
        const ov = await s2.api('/api/overview');
        assert.equal(ov.status, 200);
        assert.equal(ov.json.launch.uninstall, true);
      } finally {
        await killChild(s2.child);
      }
    });

    await test('POST /api/install: опции шага 4 включают системный шаг, копирование, ярлыки и реестр', async () => {
      const dataDir = path.join(HOME, '.opencode-tg-installer');
      fs.mkdirSync(dataDir, { recursive: true });
      const bridgePort = await getFreePort();
      const wizard = {
        token: '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw',
        allowedUserId: '123456789',
        bot: { id: 123456789, username: 'isolated_test_bot', first_name: 'Isolated Test' },
        verifiedAt: Date.now(),
        mode: 'local',
        localIp: '127.0.0.1',
        port: bridgePort,
      };
      fs.writeFileSync(path.join(dataDir, 'wizard.json'), JSON.stringify(wizard, null, 2), 'utf8');
      const startRes = await api('/api/install', {
        method: 'POST',
        body: { port: bridgePort, installToSystem: true, desktopShortcut: true },
      });
      assert.equal(startRes.status, 200, JSON.stringify(startRes.json));
      assert.equal(startRes.json.ok, true);
      assert.ok(startRes.json.steps.some((s) => s.id === 'system'), 'в шагах установки нет системного шага');

      let ov = null;
      const deadline = Date.now() + 60000;
      while (Date.now() < deadline) {
        const r = await api('/api/overview');
        ov = r.json;
        if (ov.install && ov.install.completedAt && !ov.install.active) break;
        await sleep(350);
      }
      assert.ok(ov && ov.install && ov.install.completedAt && !ov.install.active, 'установка не завершилась вовремя');
      if (ov.install.lastError || !ov.install.result || !ov.install.result.ok) {
        throw new Error('Установка завершилась ошибкой: ' + JSON.stringify({ lastError: ov.install.lastError, result: ov.install.result, steps: ov.install.steps }) + '\n' + server.getLog());
      }
      const systemStep = ov.install.steps.find((s) => s.id === 'system');
      assert.ok(systemStep && systemStep.status === 'done', 'системный шаг не выполнен: ' + JSON.stringify(systemStep));
      assert.equal(ov.installed, true);
      const runningDeadline = Date.now() + 8000;
      while (Date.now() < runningDeadline && !ov.bridge.running) {
        await sleep(300);
        ov = (await api('/api/overview')).json;
      }
      if (!ov.bridge.running) {
        let bridgeLog = '';
        try {
          bridgeLog = fs.readFileSync(path.join(BRIDGE_DIR, 'bridge.log'), 'utf8').slice(-2500);
        } catch {}
        throw new Error('мост не запустился: ' + JSON.stringify(ov.bridge) + '\nbridge.log:\n' + bridgeLog + '\n' + server.getLog());
      }
      assert.equal(ov.system.installed, true);
      assert.equal(ov.system.registered, true);
      assert.equal(ov.system.desktopShortcutExists, true);
      assert.equal(ov.system.startMenuShortcutExists, true);
      assert.ok(fs.existsSync(path.join(INSTALL_DIR, 'OpenCode-TG-Bridge-Setup.exe')));
      assert.ok(fs.existsSync(DESKTOP_LNK));
      assert.ok(fs.existsSync(START_MENU_LNK));
      assert.ok(registryKeyExists());
      assert.ok(fs.existsSync(BRIDGE_DIR));

      const un = await api('/api/uninstall', { method: 'POST', body: {} });
      assert.equal(un.status, 200, JSON.stringify(un.json));
      assert.equal(fs.existsSync(BRIDGE_DIR), false);
      assert.equal(fs.existsSync(PLUGIN_PATH), false);
      assert.equal(fs.existsSync(DESKTOP_LNK), false);
      assert.equal(fs.existsSync(START_MENU_LNK), false);
      assert.equal(registryKeyExists(), false);
      const gone = Date.now() + 15000;
      while (Date.now() < gone && fs.existsSync(INSTALL_DIR)) await sleep(250);
      assert.equal(fs.existsSync(INSTALL_DIR), false, 'каталог установки не удалён после uninstall');
    });

    await test('OpenCode-TG-Bridge-Setup.exe напрямую (без PowerShell) запускает сервер и режим uninstall', async () => {
      const exe = path.join(INSTALLER_ROOT, 'OpenCode-TG-Bridge-Setup.exe');
      assert.ok(fs.existsSync(exe), 'не собран OpenCode-TG-Bridge-Setup.exe');
      // Первый запуск только что скомпилированного неподписанного .exe может задерживаться
      // проверкой безопасности Windows — прогреваем его до замера времени старта.
      const warm = spawnSync(exe, ['--version'], { encoding: 'utf8', timeout: 60000, windowsHide: true, cwd: BASE, env: isolatedEnv });
      assert.equal(warm.status, 0, 'exe launcher --version завершился с ошибкой: ' + warm.stderr + '\n' + warm.stdout);
      assert.match(warm.stdout, /OpenCode TG Bridge/);
      const dataDir = path.join(HOME, '.opencode-tg-installer');
      const sessionFile = path.join(dataDir, 'last-session.json');
      const runExe = async (extraArgs, expectedMode) => {
        try { fs.rmSync(sessionFile, { force: true }); } catch {}
        const t0 = Date.now();
        const r = spawnSync(exe, ['--no-browser', ...extraArgs], { encoding: 'utf8', timeout: 20000, windowsHide: true, cwd: BASE, env: isolatedEnv });
        const elapsed = Date.now() - t0;
        assert.equal(r.status, 0, 'exe launcher завершился с ошибкой: ' + r.stderr + '\n' + r.stdout);
        assert.ok(elapsed < 5000, 'лаунчер запускается слишком долго: ' + elapsed + ' мс');
        const session = readJsonSafe(sessionFile);
        assert.ok(session && session.port && session.token && session.pid, 'нет last-session.json от exe: ' + r.stdout + '\n' + r.stderr);
        assert.equal(session.mode, expectedMode);
        try {
          const h = await fetch(`http://127.0.0.1:${session.port}/healthz`, { signal: AbortSignal.timeout(4000) });
          const hj = await h.json();
          assert.equal(hj.service, 'opencode-tg-bridge-installer');
          assert.equal(hj.uninstall, expectedMode === 'uninstall');
          const ovResp = await fetch(`http://127.0.0.1:${session.port}/api/overview`, {
            headers: { 'X-Installer-Token': session.token },
            signal: AbortSignal.timeout(5000),
          });
          const ov = await ovResp.json();
          assert.equal(ov.launch.uninstall, expectedMode === 'uninstall');
        } finally {
          spawnSync('taskkill.exe', ['/PID', String(session.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        }
        return elapsed;
      };
      const tWizard = await runExe(['--wizard'], 'wizard');
      console.log('    время запуска exe (wizard): ' + tWizard + ' мс');
      await runExe(['--uninstall'], 'uninstall');
    });

    await test('launcher.ps1 -Uninstall -NoBrowser запускает сервер в режиме uninstall', async () => {
      const dataDir = path.join(LOCALAPPDATA, 'OpenCodeTGBridge', 'installer');
      const sessionFile = path.join(dataDir, 'last-session.json');
      try {
        fs.rmSync(sessionFile, { force: true });
      } catch {}
      const ps = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(INSTALLER_ROOT, 'launcher', 'launcher.ps1'), '-NoBrowser', '-NoPrompt', '-Uninstall'],
        { encoding: 'utf8', timeout: 25000, windowsHide: true, cwd: BASE, env: isolatedEnv }
      );
      assert.equal(ps.status, 0, 'launcher.ps1 завершился с ошибкой: ' + ps.stderr + '\n' + ps.stdout);
      assert.match(ps.stdout, /OPENCODE_TG_INSTALLER_READY http:\/\/127\.0\.0\.1:\d+\/\?t=[^&\s]+&mode=uninstall/);
      const session = readJsonSafe(sessionFile);
      assert.ok(session && session.port && session.token, 'нет last-session.json');
      assert.equal(session.mode, 'uninstall');
      try {
        const h = await fetch(`http://127.0.0.1:${session.port}/healthz`, { signal: AbortSignal.timeout(4000) });
        const hj = await h.json();
        assert.equal(hj.uninstall, true);
        assert.equal(hj.service, 'opencode-tg-bridge-installer');
        const ovResp = await fetch(`http://127.0.0.1:${session.port}/api/overview`, {
          headers: { 'X-Installer-Token': session.token },
          signal: AbortSignal.timeout(5000),
        });
        const ov = await ovResp.json();
        assert.equal(ov.launch.uninstall, true);
      } finally {
        if (session && session.pid) {
          spawnSync('taskkill.exe', ['/PID', String(session.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        }
      }
    });
  } finally {
    // Страховка: если тест установки упал до uninstall — завершаем изолированный мост/туннель.
    try {
      const pidFile = path.join(HOME, '.config', 'opencode', 'tg-bridge', 'tg-bridge.pid');
      if (fs.existsSync(pidFile)) {
        const info = JSON.parse(fs.readFileSync(pidFile, 'utf8').replace(/^\uFEFF/, ''));
        if (info && info.pid) spawnSync('taskkill.exe', ['/PID', String(info.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      }
      const stateFile = path.join(HOME, '.config', 'opencode', 'tg-bridge', 'state.json');
      if (fs.existsSync(stateFile)) {
        const st = JSON.parse(fs.readFileSync(stateFile, 'utf8').replace(/^\uFEFF/, ''));
        const tp = st && st.tunnel && Number(st.tunnel.pid);
        if (tp) spawnSync('taskkill.exe', ['/PID', String(tp), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      }
    } catch {}
    for (const child of children) await killChild(child);
    try {
      runPowerShell(
        "Remove-Item -LiteralPath $env:OC_TEST_REG_PSKEY -Recurse -Force -ErrorAction SilentlyContinue; $parent = 'HKCU:\\Software\\OpenCodeTGBridgeTests'; if ((Test-Path -LiteralPath $parent) -and -not (Get-ChildItem -LiteralPath $parent)) { Remove-Item -LiteralPath $parent -Force -ErrorAction SilentlyContinue }",
        { OC_TEST_REG_PSKEY: REG_PARENT_PS }
      );
    } catch {}
    try {
      fs.rmSync(BASE, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    } catch {}
  }

  console.log('');
  if (failures.length) {
    console.error(`\u2716 Тесты интеграции установщика: пройдено ${passed}, ошибок ${failures.length}`);
    for (const f of failures) console.error('  - ' + f.name);
    process.exitCode = 1;
  } else {
    console.log(`\u2714 Тесты интеграции установщика пройдены: ${passed}`);
  }
}

main().catch((err) => {
  console.error('Критическая ошибка тестов:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
