// Независимый файловый менеджер ПК: чтение, запись, дописывание, копирование,
// перемещение, удаление и резервное копирование в tg-bridge/backups/.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BACKUPS_DIR } from './config.js';
import { humanSize } from './formatting.js';

const execFileAsync = promisify(execFile);

export const MAX_TG_FILE = 50 * 1024 * 1024; // лимит отправки документа Telegram
export const MAX_TG_DOWNLOAD = 20 * 1024 * 1024; // лимит Bot API getFile
export const SHORT_TEXT_LIMIT = 4000;
export const DIR_BACKUP_MAX_BYTES = 1024 * 1024 * 1024; // 1 ГБ — предел резервной копии папки
export const DIR_BACKUP_MAX_ENTRIES = 20000;
const MAX_BACKUPS_KEEP = 500;
const TREE_STATS_LIMIT = 50000;

export function isWindows() {
  return process.platform === 'win32';
}

/** Ошибка валидации пользовательского ввода с HTTP-статусом для веб-API. */
function inputError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** Разворачивает ~, снимает кавычки, приводит к абсолютному пути. */
export function expandUserPath(input) {
  let s = String(input ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (!s) throw inputError('Путь не указан');
  if (s === '~') s = os.homedir();
  else if (s.startsWith('~/') || s.startsWith('~\\')) s = path.join(os.homedir(), s.slice(2));
  return path.resolve(s);
}

export function normalizeForCompare(p) {
  const resolved = path.resolve(String(p));
  return isWindows() ? resolved.toLowerCase() : resolved;
}

export function samePath(a, b) {
  return normalizeForCompare(a) === normalizeForCompare(b);
}

/** Является ли child строго вложенным в parent. */
export function isSubPath(child, parent) {
  const rel = path.relative(normalizeForCompare(parent), normalizeForCompare(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function isRootPath(p) {
  const resolved = path.resolve(String(p));
  return path.dirname(resolved) === resolved;
}

export function sanitizeFileName(name) {
  let base = String(name ?? '').replace(/\\/g, '/');
  base = base.split('/').filter(Boolean).pop() || '';
  base = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  if (!base || base === '.' || base === '..') base = `file_${Date.now()}`;
  return base.slice(0, 200);
}

export async function statOrNull(p) {
  try {
    return await fsp.lstat(p);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Диски и листинг каталогов
// ---------------------------------------------------------------------------

export async function getDrives() {
  if (!isWindows()) {
    const list = [{ path: path.parse(process.cwd()).root || '/', label: '/', volume: '', driveType: 0, total: 0, free: 0, kind: 'drive' }];
    const home = os.homedir();
    if (!list.some((d) => d.path === home)) {
      list.push({ path: home, label: '~', volume: home, driveType: 0, total: 0, free: 0, kind: 'home' });
    }
    return list;
  }
  try {
    const script =
      'Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,VolumeName,DriveType,Size,FreeSpace | ConvertTo-Json -Compress';
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 8000,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    const text = String(stdout || '').trim();
    if (text) {
      let arr = JSON.parse(text);
      if (!Array.isArray(arr)) arr = [arr];
      const drives = arr
        .filter((d) => d && d.DeviceID)
        .map((d) => ({
          path: `${d.DeviceID}\\`,
          label: `${d.DeviceID}\\`,
          volume: d.VolumeName ? String(d.VolumeName) : '',
          driveType: Number(d.DriveType) || 0,
          total: Number(d.Size) || 0,
          free: Number(d.FreeSpace) || 0,
          kind: 'drive',
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
      if (drives.length) return drives;
    }
  } catch {
    // fallback ниже
  }
  const fallback = [];
  for (let c = 65; c <= 90; c++) {
    const letter = String.fromCharCode(c);
    const root = `${letter}:\\`;
    if (fs.existsSync(root)) {
      fallback.push({ path: root, label: root, volume: '', driveType: 0, total: 0, free: 0, kind: 'drive' });
    }
  }
  return fallback;
}

export function describeDriveType(type) {
  switch (type) {
    case 2:
      return 'съёмный';
    case 3:
      return 'локальный';
    case 4:
      return 'сетевой';
    case 5:
      return 'CD/DVD';
    case 6:
      return 'RAM-диск';
    default:
      return '';
  }
}

/** Список содержимого папки: сначала папки, потом файлы, по алфавиту. */
export async function listDirectory(dirPath) {
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    let isDir = entry.isDirectory();
    let isSymlink = entry.isSymbolicLink();
    let size = 0;
    let mtimeMs = 0;
    let ok = true;
    try {
      if (isSymlink) {
        const target = await fsp.stat(fullPath);
        isDir = target.isDirectory();
        size = target.isDirectory() ? 0 : target.size;
        mtimeMs = target.mtimeMs;
      } else {
        const st = await fsp.lstat(fullPath);
        isDir = st.isDirectory();
        size = st.isDirectory() ? 0 : st.size;
        mtimeMs = st.mtimeMs;
      }
    } catch {
      ok = false;
    }
    if (!ok) continue;
    out.push({ name: entry.name, fullPath, isDir, isSymlink, size, mtimeMs });
  }
  out.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'ru', { numeric: true, sensitivity: 'base' });
  });
  return out;
}

export async function treeStats(targetPath) {
  const p = path.resolve(targetPath);
  const st = await fsp.lstat(p);
  if (!st.isDirectory()) {
    return { type: st.isDirectory() ? 'dir' : 'file', files: st.isDirectory() ? 0 : 1, dirs: 0, bytes: st.isDirectory() ? 0 : st.size, entries: 1, truncated: false };
  }
  let files = 0;
  let dirs = 0;
  let bytes = 0;
  let entries = 0;
  let truncated = false;
  const stack = [p];
  outer: while (stack.length) {
    const dir = stack.pop();
    let list;
    try {
      list = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of list) {
      entries++;
      if (entries > TREE_STATS_LIMIT) {
        truncated = true;
        break outer;
      }
      const full = path.join(dir, d.name);
      let s;
      try {
        s = await fsp.lstat(full);
      } catch {
        continue;
      }
      if (s.isDirectory()) {
        dirs++;
        stack.push(full);
      } else {
        files++;
        bytes += s.size;
      }
    }
  }
  return { type: 'dir', files, dirs, bytes, entries, truncated };
}

// ---------------------------------------------------------------------------
// Определение текста / отправка в Telegram
// ---------------------------------------------------------------------------

export function detectText(buffer) {
  if (!buffer || buffer.length === 0) return { isText: true, text: '' };
  // UTF-16 с BOM (внутри есть нулевые байты)
  if (buffer.length >= 2) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) {
      try {
        const text = new TextDecoder('utf-16le').decode(buffer).replace(/^\uFEFF/, '');
        return { isText: !looksBinaryText(text), text };
      } catch {
        return { isText: false };
      }
    }
    if (buffer[0] === 0xfe && buffer[1] === 0xff) {
      try {
        const text = new TextDecoder('utf-16be').decode(buffer).replace(/^\uFEFF/, '');
        return { isText: !looksBinaryText(text), text };
      } catch {
        return { isText: false };
      }
    }
  }
  if (buffer.includes(0)) return { isText: false };
  let text;
  try {
    if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
      text = new TextDecoder('utf-8').decode(buffer).replace(/^\uFEFF/, '');
    } else {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    }
  } catch {
    return { isText: false };
  }
  if (looksBinaryText(text)) return { isText: false };
  return { isText: true, text };
}

function looksBinaryText(text) {
  const sample = Math.min(text.length, 4000);
  if (sample === 0) return false;
  let bad = 0;
  for (let i = 0; i < sample; i++) {
    const c = text.charCodeAt(i);
    if (c === 0) return true;
    if (c < 9 || (c > 13 && c < 32)) bad++;
  }
  return bad / sample > 0.05;
}

/**
 * Готовит файл к отправке в Telegram.
 * kind='text' — короткий текст (<= 4000 символов), 'document' — бинарный или длинный текст,
 * 'too_large' — превышен лимит Telegram.
 */
export async function readForTelegram(inputPath) {
  const p = expandUserPath(inputPath);
  const st = await fsp.stat(p);
  const name = path.basename(p) || 'file';
  if (st.isDirectory()) throw inputError('Это папка. Используйте /files, чтобы открыть её.');
  if (!st.isFile()) throw inputError('Это не обычный файл');
  if (st.size > MAX_TG_FILE) {
    return { kind: 'too_large', path: p, name, size: st.size };
  }
  const buffer = await fsp.readFile(p);
  const det = detectText(buffer);
  let filename = name;
  if (det.isText && !path.extname(name)) filename = name + '.txt';
  if (det.isText && det.text.length <= SHORT_TEXT_LIMIT) {
    return { kind: 'text', text: det.text, buffer, path: p, size: st.size, name, filename };
  }
  return { kind: 'document', buffer, path: p, size: st.size, name, filename, isText: det.isText };
}

// ---------------------------------------------------------------------------
// Резервное копирование
// ---------------------------------------------------------------------------

function backupStamp(d = new Date()) {
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    `_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`
  );
}

function sanitizeBackupBase(name) {
  const s = String(name || 'item').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '');
  return s || 'item';
}

/** Создаёт копию файла/папки в backups/ с датой и временем в имени. Возвращает путь копии. */
export async function backupPath(targetPath, { tag = '' } = {}) {
  const p = path.resolve(targetPath);
  let st;
  try {
    st = await fsp.lstat(p);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  await fsp.mkdir(BACKUPS_DIR, { recursive: true });
  const base = sanitizeBackupBase(path.basename(p) || 'root');
  const tagPart = tag ? `_${sanitizeBackupBase(tag)}` : '';
  const stamp = backupStamp();
  let dest = path.join(BACKUPS_DIR, `${stamp}_${base}${tagPart}`);
  let counter = 1;
  while (fs.existsSync(dest)) {
    dest = path.join(BACKUPS_DIR, `${stamp}_${base}${tagPart}_${counter++}`);
  }
  if (st.isSymbolicLink()) {
    const link = await fsp.readlink(p);
    await fsp.writeFile(dest + '.symlink.txt', link, 'utf8');
  } else if (st.isDirectory()) {
    await fsp.cp(p, dest, { recursive: true, force: false, errorOnExist: false, dereference: false });
  } else {
    await fsp.copyFile(p, dest);
  }
  await pruneBackups().catch(() => {});
  return dest;
}

export async function pruneBackups(keep = MAX_BACKUPS_KEEP) {
  let entries;
  try {
    entries = await fsp.readdir(BACKUPS_DIR);
  } catch {
    return 0;
  }
  if (entries.length <= keep) return 0;
  entries.sort(); // имена начинаются с YYYY-MM-DD_HH-mm-ss-SSS
  const remove = entries.slice(0, entries.length - keep);
  let removed = 0;
  for (const name of remove) {
    try {
      await fsp.rm(path.join(BACKUPS_DIR, name), { recursive: true, force: true });
      removed++;
    } catch {}
  }
  return removed;
}

// ---------------------------------------------------------------------------
// Запись / дописывание / создание папок
// ---------------------------------------------------------------------------

/**
 * Перезапись или дописывание файла. Создаёт недостающие папки.
 * Существующий файл предварительно копируется в backups/.
 */
export async function writeFileSafe(inputPath, data, { append = false } = {}) {
  const p = expandUserPath(inputPath);
  let existing = null;
  try {
    existing = await fsp.stat(p);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  if (existing && existing.isDirectory()) {
    throw inputError('По этому пути находится папка — записать файл нельзя');
  }
  await fsp.mkdir(path.dirname(p), { recursive: true });
  let backup = null;
  if (existing && existing.isFile()) {
    backup = await backupPath(p, { tag: append ? 'before-append' : 'before-overwrite' });
  }
  let payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ''), 'utf8');
  if (append) {
    const parts = [];
    if (existing && existing.size > 0) {
      const fh = await fsp.open(p, 'r');
      try {
        const last = Buffer.alloc(1);
        await fh.read(last, 0, 1, existing.size - 1);
        if (last[0] !== 0x0a) parts.push(Buffer.from('\n', 'utf8'));
      } finally {
        await fh.close();
      }
    }
    parts.push(payload);
    if (payload.length > 0 && payload[payload.length - 1] !== 0x0a) parts.push(Buffer.from('\n', 'utf8'));
    payload = Buffer.concat(parts);
    await fsp.appendFile(p, payload);
  } else {
    await fsp.writeFile(p, payload);
  }
  const st = await fsp.stat(p);
  return {
    path: p,
    bytesWritten: payload.length,
    totalSize: st.size,
    created: !existing,
    appended: append,
    backupPath: backup,
  };
}

export async function mkdirSafe(inputPath) {
  const p = expandUserPath(inputPath);
  const existing = await statOrNull(p);
  if (existing) {
    if (existing.isDirectory()) return { path: p, created: false, existed: true };
    throw inputError('По этому пути уже существует файл', 409);
  }
  await fsp.mkdir(p, { recursive: true });
  return { path: p, created: true, existed: false };
}

// ---------------------------------------------------------------------------
// Копирование / перемещение / удаление
// ---------------------------------------------------------------------------

export async function movePath(fromInput, toInput) {
  const src = expandUserPath(fromInput);
  const dst = expandUserPath(toInput);
  const srcStat = await fsp.lstat(src);
  if (isRootPath(src)) throw inputError('Нельзя переместить корень диска');
  if (samePath(src, dst)) throw inputError('Источник и назначение совпадают');
  const dstStat = await statOrNull(dst);
  let target = dst;
  if (dstStat && dstStat.isDirectory()) target = path.join(dst, path.basename(src));
  if (samePath(src, target)) throw inputError('Источник и назначение совпадают');
  if (srcStat.isDirectory() && (isSubPath(target, src) || samePath(target, src))) {
    throw inputError('Нельзя переместить папку внутрь самой себя');
  }
  const targetStat = await statOrNull(target);
  let backup = null;
  if (targetStat) {
    if (targetStat.isDirectory()) throw inputError('Назначение уже существует (папка): ' + target, 409);
    if (srcStat.isDirectory()) throw inputError('Нельзя заменить файл папкой: ' + target, 409);
    backup = await backupPath(target, { tag: 'before-overwrite' });
    await fsp.unlink(target);
  }
  await fsp.mkdir(path.dirname(target), { recursive: true });
  try {
    await fsp.rename(src, target);
  } catch (err) {
    if (err && err.code === 'EXDEV') {
      await fsp.cp(src, target, { recursive: true, force: false, errorOnExist: true, dereference: false });
      await fsp.rm(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
  return { from: src, to: target, backupPath: backup };
}

export async function copyPath(fromInput, toInput) {
  const src = expandUserPath(fromInput);
  const dst = expandUserPath(toInput);
  const srcStat = await fsp.lstat(src);
  if (isRootPath(src)) throw inputError('Нельзя скопировать корень диска');
  if (samePath(src, dst)) throw inputError('Источник и назначение совпадают');
  const dstStat = await statOrNull(dst);
  let target = dst;
  if (dstStat && dstStat.isDirectory()) target = path.join(dst, path.basename(src));
  if (samePath(src, target)) throw inputError('Источник и назначение совпадают');
  if (srcStat.isDirectory() && (isSubPath(target, src) || samePath(target, src))) {
    throw inputError('Нельзя скопировать папку внутрь самой себя');
  }
  const targetStat = await statOrNull(target);
  let backup = null;
  if (targetStat) {
    if (targetStat.isDirectory()) throw inputError('Назначение уже существует (папка): ' + target, 409);
    if (srcStat.isDirectory()) throw inputError('Нельзя заменить файл папкой: ' + target, 409);
    backup = await backupPath(target, { tag: 'before-overwrite' });
    await fsp.unlink(target);
  }
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.cp(src, target, { recursive: true, force: false, errorOnExist: true, dereference: false });
  return { from: src, to: target, backupPath: backup };
}

/** Удаляет файл/папку, предварительно создав резервную копию в backups/. */
export async function deletePath(inputPath) {
  const p = expandUserPath(inputPath);
  const st = await fsp.lstat(p);
  if (isRootPath(p)) throw inputError('Нельзя удалить корень диска');
  const stats = await treeStats(p);
  if (st.isDirectory() && (stats.bytes > DIR_BACKUP_MAX_BYTES || stats.entries > DIR_BACKUP_MAX_ENTRIES || stats.truncated)) {
    throw inputError(
      `Папка слишком большая для безопасного резервного копирования (${humanSize(stats.bytes)}, ${stats.entries} эл.). Удаление отменено.`
    );
  }
  const backup = await backupPath(p, { tag: 'deleted' });
  if (st.isDirectory()) {
    await fsp.rm(p, { recursive: true, force: false });
  } else {
    await fsp.unlink(p);
  }
  return {
    path: p,
    type: st.isDirectory() ? 'dir' : 'file',
    files: stats.files,
    dirs: stats.dirs,
    bytes: stats.bytes,
    backupPath: backup,
  };
}

/** Оценка удаления до подтверждения (для сообщения с кнопкой). */
export async function previewDelete(inputPath) {
  const p = expandUserPath(inputPath);
  const st = await fsp.lstat(p);
  if (isRootPath(p)) throw inputError('Нельзя удалить корень диска');
  const stats = await treeStats(p);
  const isDir = st.isDirectory();
  const tooBigForBackup = isDir && (stats.bytes > DIR_BACKUP_MAX_BYTES || stats.entries > DIR_BACKUP_MAX_ENTRIES || stats.truncated);
  return { path: p, isDir, isSymlink: st.isSymbolicLink(), ...stats, tooBigForBackup };
}

export { MAX_BACKUPS_KEEP, TREE_STATS_LIMIT };
