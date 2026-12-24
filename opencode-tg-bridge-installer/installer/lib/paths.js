// Пути установки, чтение/запись .env и служебного состояния мастера.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const INSTALLER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const APP_ROOT = path.resolve(INSTALLER_DIR, '..');
export const PUBLIC_DIR = path.join(INSTALLER_DIR, 'public');

export const APP_DISPLAY_NAME = 'OpenCode TG Bridge';
export const APP_VERSION = '1.1.0';
export const APP_PUBLISHER = 'OpenCode Community';
export const DEFAULT_UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OpenCodeTGBridge';
export const SHORTCUT_NAME = 'OpenCode TG Bridge.lnk';

export function payloadDir() {
  return process.env.OC_TG_PAYLOAD_DIR ? path.resolve(process.env.OC_TG_PAYLOAD_DIR) : path.join(APP_ROOT, 'payload');
}

let knownDesktopDir = null;
function resolveKnownDesktopDir() {
  if (knownDesktopDir) return knownDesktopDir;
  if (process.platform !== 'win32') return '';
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('Desktop')"], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    });
    const value = String(r.stdout || '').trim();
    if (value && path.isAbsolute(value)) {
      knownDesktopDir = value;
      return value;
    }
  } catch {}
  return '';
}

/**
 * Системные пути Windows: каталог установки приложения, ярлыки и ветка реестра.
 * Все пути можно изолировать переменными окружения (используется в тестах):
 *   OC_TG_INSTALL_DIR — каталог установки (по умолчанию %LOCALAPPDATA%\Programs\OpenCodeTGBridge)
 *   OC_TG_DESKTOP_DIR — каталог Рабочего стола
 *   OC_TG_START_MENU_DIR — каталог меню «Пуск» → Программы
 *   OC_TG_REGISTRY_KEY — ветка реестра Uninstall (по умолчанию HKCU\...\Uninstall\OpenCodeTGBridge)
 */
export function getSystemPaths() {
  const isolatedHome = process.env.OC_TG_HOME ? path.resolve(process.env.OC_TG_HOME) : '';
  const home = isolatedHome || os.homedir();
  const localAppData = process.env.LOCALAPPDATA ? path.resolve(process.env.LOCALAPPDATA) : path.join(home, 'AppData', 'Local');
  const appData = process.env.APPDATA ? path.resolve(process.env.APPDATA) : path.join(home, 'AppData', 'Roaming');
  // Если приложение запущено из установленной Inno Setup копии (рядом лежит unins000.exe),
  // считаем её каталогом установки — в том числе если пользователь выбрал нестандартный путь.
  // Но только если это не дерево исходников/сборки (иначе случайные unins000.* в репозитории
  // приведут к тому, что установка/удаление будут работать с папкой проекта).
  const looksLikeSourceTree =
    fs.existsSync(path.join(APP_ROOT, 'Build-Portable.ps1')) ||
    fs.existsSync(path.join(APP_ROOT, 'installer.iss')) ||
    fs.existsSync(path.join(APP_ROOT, 'test', 'installer-tests.mjs')) ||
    fs.existsSync(path.join(APP_ROOT, 'tools', 'build-payload.mjs'));
  const innoInstalledRoot = !looksLikeSourceTree && fs.existsSync(path.join(APP_ROOT, 'unins000.exe')) ? path.resolve(APP_ROOT) : '';
  const installDir = process.env.OC_TG_INSTALL_DIR
    ? path.resolve(process.env.OC_TG_INSTALL_DIR)
    : innoInstalledRoot || path.join(localAppData, 'Programs', 'OpenCodeTGBridge');

  let desktopDir;
  if (process.env.OC_TG_DESKTOP_DIR) desktopDir = path.resolve(process.env.OC_TG_DESKTOP_DIR);
  else if (isolatedHome) desktopDir = path.join(isolatedHome, 'Desktop');
  else desktopDir = resolveKnownDesktopDir() || path.join(home, 'Desktop');

  const startMenuDir = process.env.OC_TG_START_MENU_DIR
    ? path.resolve(process.env.OC_TG_START_MENU_DIR)
    : isolatedHome
      ? path.join(isolatedHome, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      : path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs');

  const installExe = path.join(installDir, 'OpenCode-TG-Bridge-Setup.exe');
  const installBat = path.join(installDir, 'Start-Installer.bat');
  const installIcon = path.join(installDir, 'launcher', 'app.ico');
  const sourceExe = path.join(APP_ROOT, 'OpenCode-TG-Bridge-Setup.exe');
  const sourceBat = path.join(APP_ROOT, 'Start-Installer.bat');
  const sourceIcon = path.join(APP_ROOT, 'launcher', 'app.ico');
  const desktopShortcut = path.join(desktopDir, SHORTCUT_NAME);
  const startMenuShortcut = path.join(startMenuDir, SHORTCUT_NAME);
  const uninstallKey = String(process.env.OC_TG_REGISTRY_KEY || DEFAULT_UNINSTALL_KEY).trim() || DEFAULT_UNINSTALL_KEY;

  return {
    home,
    isolatedHome,
    localAppData,
    appData,
    installDir,
    installExe,
    installBat,
    installIcon,
    sourceDir: APP_ROOT,
    sourceExe,
    sourceBat,
    sourceIcon,
    desktopDir,
    desktopShortcut,
    startMenuDir,
    startMenuShortcut,
    uninstallKey,
  };
}

export function getPaths() {
  const isolatedHome = process.env.OC_TG_HOME ? path.resolve(process.env.OC_TG_HOME) : '';
  const home = isolatedHome || os.homedir();
  const opencodeDir = path.join(home, '.config', 'opencode');
  const bridgeDir = path.join(opencodeDir, 'tg-bridge');
  const pluginPath = path.join(opencodeDir, 'plugins', 'tg-autostart.ts');
  const dataDir = process.env.OC_TG_INSTALLER_DATA
    ? path.resolve(process.env.OC_TG_INSTALLER_DATA)
    : isolatedHome
      ? path.join(home, '.opencode-tg-installer')
      : path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'OpenCodeTGBridge', 'installer');
  return {
    home,
    isolatedHome,
    opencodeDir,
    bridgeDir,
    pluginDir: path.dirname(pluginPath),
    pluginPath,
    dataDir,
    stateFile: path.join(dataDir, 'wizard.json'),
    envPath: path.join(bridgeDir, '.env'),
    pidPath: path.join(bridgeDir, 'tg-bridge.pid'),
    bridgeStatePath: path.join(bridgeDir, 'state.json'),
    bridgeLogPath: path.join(bridgeDir, 'bridge.log'),
    payload: payloadDir(),
  };
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJsonSafe(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file));
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** Простой парсер .env в стиле dotenv (KEY=VALUE, кавычки, комментарии). */
export function parseEnv(raw) {
  const out = {};
  for (const line of String(raw || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      const q = v[0];
      v = v.slice(1, -1);
      if (q === '"') v = v.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"');
    } else {
      const hash = v.search(/\s+#/);
      if (hash >= 0) v = v.slice(0, hash).trim();
    }
    out[m[1]] = v;
  }
  return out;
}

export function readEnvFile(file) {
  try {
    return parseEnv(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

/** Обновляет/добавляет ключи в существующем тексте .env, сохраняя комментарии и порядок. */
export function updateEnvText(raw, updates) {
  let text = String(raw || '').replace(/\r\n/g, '\n');
  for (const [key, value] of Object.entries(updates)) {
    const safe = value == null ? '' : String(value);
    const re = new RegExp('^\\s*' + key + '\\s*=.*$', 'm');
    if (re.test(text)) text = text.replace(re, key + '=' + safe);
    else text = text.replace(/\s*$/, '\n') + key + '=' + safe + '\n';
  }
  if (text && !text.endsWith('\n')) text += '\n';
  return text;
}

export function writeTextAtomic(file, content) {
  ensureDir(path.dirname(file));
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

export function updateEnvFile(file, updates) {
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    raw = '';
  }
  writeTextAtomic(file, updateEnvText(raw, updates));
}

/** Шаблон .env, создаваемый мастером установки. */
export function buildBridgeEnv(values) {
  const lines = [
    '# OpenCode TG Bridge — конфигурация (создано мастером установки)',
    '# Изменения подхватываются мостом на лету (проверка каждые 2 секунды).',
    'TELEGRAM_BOT_TOKEN=' + (values.token || ''),
    'ALLOWED_USER_ID=' + (values.allowedUserId || ''),
    'OPENCODE_URL=' + (values.opencodeUrl || 'http://127.0.0.1:4096'),
    'WEBAPP_PORT=' + (values.port || 4097),
    'WEBAPP_ACCESS_KEY=' + (values.accessKey || ''),
    'WEBAPP_HOST=' + (values.host || '127.0.0.1'),
    '',
    '# Публичный HTTPS-URL. Пусто = автотуннель (Cloudflare Tunnel → SSH Pinggy).',
    '# Для режима «Локальная сеть / Tailscale» здесь указан локальный адрес — автотуннель отключён.',
    'WEBAPP_PUBLIC_URL=' + (values.publicUrl || ''),
    '',
    '# Необязательно: IP или HTTP/HTTPS-прокси для api.telegram.org (если Bot API заблокирован).',
    '# TELEGRAM_API_IP=149.154.167.220',
    '# TELEGRAM_PROXY_URL=',
    '',
  ];
  return lines.join('\n');
}
