// Интеграция с Windows: установка панели управления в %LOCALAPPDATA%\Programs\OpenCodeTGBridge,
// ярлыки (Рабочий стол и меню «Пуск»), запись в «Установленных приложениях» (HKCU\...\Uninstall)
// и чистое удаление системных следов.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import {
  APP_ROOT,
  getSystemPaths,
  APP_DISPLAY_NAME,
  APP_VERSION,
  APP_PUBLISHER,
  SHORTCUT_NAME,
} from './paths.js';

function pathExists(p) {
  try {
    return Boolean(p) && fs.existsSync(p);
  } catch {
    return false;
  }
}

function normPath(p) {
  const resolved = path.resolve(String(p || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function samePath(a, b) {
  return normPath(a) === normPath(b);
}

function runPowerShell(script, env = {}, timeoutMs = 20000) {
  if (process.platform !== 'win32') {
    return { ok: false, status: -1, stdout: '', stderr: '', error: 'Поддержка Windows недоступна на этой платформе' };
  }
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      env: { ...process.env, ...env },
      maxBuffer: 4 * 1024 * 1024,
    });
    return {
      ok: r.status === 0,
      status: r.status,
      stdout: String(r.stdout || ''),
      stderr: String(r.stderr || ''),
      error: r.error ? String(r.error.message || r.error) : null,
    };
  } catch (err) {
    return { ok: false, status: -1, stdout: '', stderr: '', error: String((err && err.message) || err) };
  }
}

/** Преобразует HKCU\\Software\\... в относительный путь для Microsoft.Win32.Registry.CurrentUser. */
function toHkcuSubKey(key) {
  const raw = String(key || '').trim();
  if (/^HKCU\\/i.test(raw)) return raw.slice(5);
  if (/^HKCU:\\/i.test(raw)) return raw.slice(5).replace(/^\\+/, '');
  if (/^HKEY_CURRENT_USER\\/i.test(raw)) return raw.slice('HKEY_CURRENT_USER\\'.length);
  if (/^Registry::HKEY_CURRENT_USER\\/i.test(raw)) return raw.slice('Registry::HKEY_CURRENT_USER\\'.length);
  return raw;
}

// ---------------------------------------------------------------------------
// Копирование файлов приложения в систему
// ---------------------------------------------------------------------------
function copyTreeAsync(src, dest) {
  if (samePath(src, dest)) return Promise.resolve();
  const fallback = () => fsp.cp(src, dest, { recursive: true, force: true });
  if (process.platform === 'win32') {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn('robocopy.exe', [src, dest, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NC', '/NS', '/NP', '/MT:8', '/R:1', '/W:1'], {
          windowsHide: true,
          stdio: 'ignore',
        });
      } catch {
        fallback().then(resolve, reject);
        return;
      }
      let settled = false;
      child.on('error', () => {
        if (settled) return;
        settled = true;
        fallback().then(resolve, reject);
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        if (typeof code === 'number' && code < 8) resolve();
        else fallback().then(resolve, reject);
      });
    });
  }
  return fallback();
}

async function copyFileAsync(src, dest) {
  if (!pathExists(src) || samePath(src, dest)) return false;
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.copyFile(src, dest);
  return true;
}

async function copyDirAsync(src, dest) {
  if (!pathExists(src) || samePath(src, dest)) return false;
  await fsp.mkdir(dest, { recursive: true });
  await copyTreeAsync(src, dest);
  return true;
}

/**
 * Копирует лаунчер и мастер управления в %LOCALAPPDATA%\Programs\OpenCodeTGBridge:
 * OpenCode-TG-Bridge-Setup.exe, Start-Installer.bat, launcher/, installer/ (+ payload/ для переустановки).
 */
export async function copyLauncherToSystem(log = () => {}) {
  const sys = getSystemPaths();
  const srcRoot = APP_ROOT;
  if (!pathExists(path.join(srcRoot, 'installer', 'server.js'))) {
    throw new Error('Не найден исходный мастер управления: ' + path.join(srcRoot, 'installer', 'server.js'));
  }
  await fsp.mkdir(sys.installDir, { recursive: true });
  await fsp.mkdir(path.join(sys.installDir, 'installer'), { recursive: true });
  await fsp.mkdir(path.join(sys.installDir, 'launcher'), { recursive: true });
  log('Копируем панель управления в ' + sys.installDir + '…');

  const copied = [];
  for (const rel of ['OpenCode-TG-Bridge-Setup.exe', 'Start-Installer.bat', 'README.md']) {
    if (await copyFileAsync(path.join(srcRoot, rel), path.join(sys.installDir, rel))) copied.push(rel);
  }
  for (const rel of ['launcher.ps1', 'launch-hidden.vbs', 'OpenCodeTGSetup.cs', 'app.ico', 'uninstall-cleanup.ps1']) {
    if (await copyFileAsync(path.join(srcRoot, 'launcher', rel), path.join(sys.installDir, 'launcher', rel))) copied.push('launcher/' + rel);
  }
  for (const rel of ['server.js', 'package.json']) {
    if (await copyFileAsync(path.join(srcRoot, 'installer', rel), path.join(sys.installDir, 'installer', rel))) copied.push('installer/' + rel);
  }
  for (const dir of ['lib', 'public', 'vendor']) {
    if (await copyDirAsync(path.join(srcRoot, 'installer', dir), path.join(sys.installDir, 'installer', dir))) copied.push('installer/' + dir + '/');
  }
  for (const dir of ['launcher', 'payload']) {
    if (await copyDirAsync(path.join(srcRoot, dir), path.join(sys.installDir, dir))) copied.push(dir + '/');
  }

  if (!pathExists(path.join(sys.installDir, 'installer', 'server.js'))) {
    throw new Error('Не удалось скопировать мастер управления в ' + sys.installDir);
  }
  if (!pathExists(sys.installExe)) {
    log('Предупреждение: OpenCode-TG-Bridge-Setup.exe не найден в исходной папке — установлен только Start-Installer.bat.');
  } else {
    log('Лаунчер установлен: ' + sys.installExe);
  }
  log('Файлы панели управления установлены в систему (' + copied.length + ' элементов).');
  return { installDir: sys.installDir, exe: sys.installExe, copied };
}

// ---------------------------------------------------------------------------
// Реестр: HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge
// ---------------------------------------------------------------------------
let registryCache = { key: '', value: null, at: 0 };

export function invalidateSystemCache() {
  registryCache = { key: '', value: null, at: 0 };
}

export function isRegistryEntryRegistered(fresh = false) {
  const sys = getSystemPaths();
  const key = sys.uninstallKey;
  if (!fresh && registryCache.key === key && registryCache.value !== null && Date.now() - registryCache.at < 5000) {
    return registryCache.value;
  }
  const res = runPowerShell(
    "$ErrorActionPreference = 'SilentlyContinue'; $sk = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:OC_TG_REG_SUBKEY); if ($sk -ne $null) { $sk.Close(); Write-Output '1' } else { Write-Output '0' }",
    { OC_TG_REG_SUBKEY: toHkcuSubKey(key) },
    8000
  );
  const value = res.ok && res.stdout.trim().split(/\r?\n/).some((line) => line.trim() === '1');
  registryCache = { key, value, at: Date.now() };
  return value;
}

export function registerUninstallEntry(log = () => {}) {
  const sys = getSystemPaths();
  const icon = pathExists(sys.installExe) ? sys.installExe : pathExists(sys.installBat) ? sys.installBat : sys.sourceExe;
  const target = pathExists(sys.installExe) ? sys.installExe : sys.installBat;
  if (!pathExists(target)) {
    throw new Error('Не найден установленный лаунчер для регистрации в системе: ' + target);
  }
  const innoUninstaller = path.join(sys.installDir, 'unins000.exe');
  const uninstallString = pathExists(innoUninstaller)
    ? '"' + innoUninstaller + '"'
    : '"' + target + '" --uninstall';
  const script =
    "$ErrorActionPreference = 'Stop'; " +
    '$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($env:OC_TG_REG_SUBKEY); ' +
    'if ($null -eq $key) { throw "Не удалось открыть ветку реестра" }; ' +
    'try { ' +
    "$key.SetValue('DisplayName', $env:OC_TG_REG_DISPLAYNAME, [Microsoft.Win32.RegistryValueKind]::String); " +
    "$key.SetValue('DisplayVersion', $env:OC_TG_REG_VERSION, [Microsoft.Win32.RegistryValueKind]::String); " +
    "$key.SetValue('Publisher', $env:OC_TG_REG_PUBLISHER, [Microsoft.Win32.RegistryValueKind]::String); " +
    "$key.SetValue('DisplayIcon', $env:OC_TG_REG_ICON, [Microsoft.Win32.RegistryValueKind]::String); " +
    "$key.SetValue('InstallLocation', $env:OC_TG_REG_LOCATION, [Microsoft.Win32.RegistryValueKind]::String); " +
    "$key.SetValue('UninstallString', $env:OC_TG_REG_UNINSTALL, [Microsoft.Win32.RegistryValueKind]::String); " +
    '$key.SetValue("NoModify", 1, [Microsoft.Win32.RegistryValueKind]::DWord); ' +
    '$key.SetValue("NoRepair", 1, [Microsoft.Win32.RegistryValueKind]::DWord); ' +
    '} finally { $key.Close() };';
  const res = runPowerShell(script, {
    OC_TG_REG_SUBKEY: toHkcuSubKey(sys.uninstallKey),
    OC_TG_REG_DISPLAYNAME: APP_DISPLAY_NAME,
    OC_TG_REG_VERSION: APP_VERSION,
    OC_TG_REG_PUBLISHER: APP_PUBLISHER,
    OC_TG_REG_ICON: icon,
    OC_TG_REG_LOCATION: sys.installDir,
    OC_TG_REG_UNINSTALL: uninstallString,
  });
  if (!res.ok) {
    const details = (res.stderr || res.stdout || res.error || '').trim();
    throw new Error('Не удалось записать запись в реестр ' + sys.uninstallKey + (details ? ': ' + details : ''));
  }
  registryCache = { key: sys.uninstallKey, value: true, at: Date.now() };
  log('Приложение зарегистрировано в «Установленных приложениях»: ' + sys.uninstallKey);
  return { key: sys.uninstallKey, installLocation: sys.installDir, displayIcon: icon, uninstallString };
}

export function unregisterUninstallEntry(log = () => {}) {
  const sys = getSystemPaths();
  const existed = isRegistryEntryRegistered(true);
  const res = runPowerShell(
    "$ErrorActionPreference = 'SilentlyContinue'; try { [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($env:OC_TG_REG_SUBKEY, $false) } catch {}",
    { OC_TG_REG_SUBKEY: toHkcuSubKey(sys.uninstallKey) },
    10000
  );
  registryCache = { key: sys.uninstallKey, value: false, at: Date.now() };
  if (!res.ok && res.error) {
    log('Не удалось удалить запись реестра ' + sys.uninstallKey + ': ' + res.error);
  } else if (existed) {
    log('Удалена запись реестра «Установленные приложения»: ' + sys.uninstallKey);
  }
  return { key: sys.uninstallKey, removed: existed, ok: res.ok };
}

// ---------------------------------------------------------------------------
// Ярлыки (.lnk) на Рабочем столе и в меню «Пуск»
// ---------------------------------------------------------------------------
export function createShortcut(location, log = () => {}) {
  if (location !== 'desktop' && location !== 'startmenu') {
    throw new Error('Неизвестное расположение ярлыка: ' + location);
  }
  const sys = getSystemPaths();
  const shortcutPath = location === 'desktop' ? sys.desktopShortcut : sys.startMenuShortcut;
  let target = '';
  let workingDirectory = '';
  let icon = '';
  if (pathExists(sys.installExe)) {
    target = sys.installExe;
    workingDirectory = sys.installDir;
    icon = pathExists(sys.installIcon) ? sys.installIcon : sys.installExe;
  } else if (pathExists(sys.installBat)) {
    target = sys.installBat;
    workingDirectory = sys.installDir;
    icon = pathExists(sys.installIcon) ? sys.installIcon : sys.installBat;
  } else if (pathExists(sys.sourceExe)) {
    target = sys.sourceExe;
    workingDirectory = sys.sourceDir;
    icon = pathExists(sys.sourceIcon) ? sys.sourceIcon : sys.sourceExe;
  } else if (pathExists(sys.sourceBat)) {
    target = sys.sourceBat;
    workingDirectory = sys.sourceDir;
    icon = pathExists(sys.sourceIcon) ? sys.sourceIcon : sys.sourceBat;
  } else {
    throw new Error('Не найден исполняемый файл для ярлыка (OpenCode-TG-Bridge-Setup.exe / Start-Installer.bat)');
  }

  const script =
    "$ErrorActionPreference = 'Stop'; " +
    '$parent = Split-Path -Parent $env:OC_TG_LNK_PATH; ' +
    "if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }; " +
    '$ws = New-Object -ComObject WScript.Shell; ' +
    '$sc = $ws.CreateShortcut($env:OC_TG_LNK_PATH); ' +
    '$sc.TargetPath = $env:OC_TG_LNK_TARGET; ' +
    '$sc.WorkingDirectory = $env:OC_TG_LNK_WORKDIR; ' +
    '$sc.IconLocation = $env:OC_TG_LNK_ICON; ' +
    '$sc.Description = $env:OC_TG_LNK_DESC; ' +
    '$sc.WindowStyle = 1; ' +
    '$sc.Save();';
  const res = runPowerShell(script, {
    OC_TG_LNK_PATH: shortcutPath,
    OC_TG_LNK_TARGET: target,
    OC_TG_LNK_WORKDIR: workingDirectory,
    OC_TG_LNK_ICON: icon,
    OC_TG_LNK_DESC: APP_DISPLAY_NAME + ' — Setup & Control',
  });
  if (!res.ok || !pathExists(shortcutPath)) {
    const details = (res.stderr || res.stdout || res.error || '').trim();
    throw new Error('Не удалось создать ярлык ' + shortcutPath + (details ? ': ' + details : ''));
  }
  const label = location === 'desktop' ? 'на Рабочем столе' : 'в меню «Пуск»';
  log('Создан ярлык ' + label + ': ' + shortcutPath + ' → ' + target);
  return { location, path: shortcutPath, target, icon, workingDirectory, name: SHORTCUT_NAME };
}

export function removeShortcuts(log = () => {}) {
  const sys = getSystemPaths();
  const removed = [];
  const items = [
    ['Рабочий стол', sys.desktopShortcut],
    ['меню «Пуск»', sys.startMenuShortcut],
  ];
  for (const [label, shortcutPath] of items) {
    try {
      if (!pathExists(shortcutPath)) continue;
      fs.rmSync(shortcutPath, { force: true });
      removed.push(shortcutPath);
      log('Удалён ярлык (' + label + '): ' + shortcutPath);
    } catch (err) {
      log('Не удалось удалить ярлык ' + shortcutPath + ': ' + ((err && err.message) || err));
    }
  }
  return removed;
}

// ---------------------------------------------------------------------------
// Отложенное удаление каталога установки (после закрытия окна/процесса)
// ---------------------------------------------------------------------------
export function scheduleInstallDirRemoval(dir, { delaySec = 2, log = () => {} } = {}) {
  if (!dir) return false;
  const resolved = path.resolve(String(dir));
  if (!pathExists(resolved)) return false;
  const parsed = path.parse(resolved);
  if (resolved.length <= parsed.root.length + 2) return false;
  // Защита от катастрофического удаления: никогда не удаляем дерево исходников/сборки проекта.
  const protectedMarkers = ['Build-Portable.ps1', 'installer.iss', path.join('test', 'installer-tests.mjs'), path.join('tools', 'build-payload.mjs')];
  if (protectedMarkers.some((rel) => pathExists(path.join(resolved, rel)))) {
    log('Удаление каталога ' + resolved + ' отменено: это похоже на папку исходников/сборки проекта, а не на установленную копию.');
    return false;
  }
  if (process.platform !== 'win32') {
    try {
      fs.rmSync(resolved, { recursive: true, force: true });
      log('Удалён каталог установки: ' + resolved);
      return true;
    } catch (err) {
      log('Не удалось удалить каталог ' + resolved + ': ' + ((err && err.message) || err));
      return false;
    }
  }
  const delay = Math.max(1, Math.round(Number(delaySec) || 2));
  // timeout в неинтерактивном процессе может сразу завершиться из-за перенаправленного ввода —
  // тогда задержку обеспечивает ping; в любом случае rmdir выполняется после паузы.
  const command =
    'timeout /t ' + delay + ' /nobreak >nul 2>nul || ping -n ' + (delay + 1) + ' 127.0.0.1 >nul & rmdir /s /q "' + resolved + '"';
  try {
    const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], {
      cwd: os.tmpdir(),
      env: process.env,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
    child.on('error', () => {});
    child.unref();
    log('Удаление каталога ' + resolved + ' запланировано после закрытия окна.');
    return true;
  } catch (err) {
    log('Не удалось запустить отложенное удаление ' + resolved + ': ' + ((err && err.message) || err));
    return false;
  }
}

// ---------------------------------------------------------------------------
// Сводка и полное удаление системных компонентов
// ---------------------------------------------------------------------------
export function getSystemStatus({ freshRegistry = false } = {}) {
  const sys = getSystemPaths();
  const installed = pathExists(sys.installExe) && pathExists(path.join(sys.installDir, 'installer', 'server.js'));
  return {
    installDir: sys.installDir,
    installExe: sys.installExe,
    installed,
    desktopShortcut: sys.desktopShortcut,
    startMenuShortcut: sys.startMenuShortcut,
    desktopShortcutExists: pathExists(sys.desktopShortcut),
    startMenuShortcutExists: pathExists(sys.startMenuShortcut),
    uninstallKey: sys.uninstallKey,
    registered: isRegistryEntryRegistered(freshRegistry),
  };
}

export function uninstallSystemArtifacts(log = () => {}) {
  const sys = getSystemPaths();
  const removedShortcuts = removeShortcuts(log);
  let registryRemoved = false;
  try {
    registryRemoved = unregisterUninstallEntry(log).removed;
  } catch (err) {
    log('Не удалось удалить запись реестра: ' + ((err && err.message) || err));
  }
  let scheduledInstallDirRemoval = false;
  try {
    if (pathExists(sys.installDir)) {
      scheduledInstallDirRemoval = scheduleInstallDirRemoval(sys.installDir, { delaySec: 2, log });
    }
  } catch (err) {
    log('Не удалось запланировать удаление каталога установки: ' + ((err && err.message) || err));
  }
  invalidateSystemCache();
  return {
    removedShortcuts,
    registryRemoved,
    scheduledInstallDirRemoval,
    installDir: sys.installDir,
    uninstallKey: sys.uninstallKey,
  };
}

/** Установка панели управления в систему из Dashboard (если пользователь пропустил при первой установке). */
export async function installLauncherToSystem({ log = () => {}, desktopShortcut = false, startMenuShortcut = true } = {}) {
  const res = await copyLauncherToSystem(log);
  registerUninstallEntry(log);
  if (desktopShortcut) createShortcut('desktop', log);
  if (startMenuShortcut) createShortcut('startmenu', log);
  return { ...res, system: getSystemStatus({ freshRegistry: true }) };
}
