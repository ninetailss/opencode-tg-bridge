#!/usr/bin/env node
// Сборка payload для установщика: копирует runtime-файлы tg-bridge и плагин автозапуска,
// устанавливает только production-зависимости (offline-дистрибутив).
// Личные файлы (.env, backups/, bridge.log, state.json, PID-файлы) НИКОГДА не попадают в payload.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TG_BRIDGE = process.env.TG_BRIDGE_SRC || path.join(os.homedir(), '.config', 'opencode', 'tg-bridge');
const PLUGIN = process.env.TG_PLUGIN_SRC || path.join(os.homedir(), '.config', 'opencode', 'plugins', 'tg-autostart.ts');
const PAYLOAD = path.join(ROOT, 'payload');
const DEST = path.join(PAYLOAD, 'tg-bridge');
const skipDeps = process.argv.includes('--no-deps');

// Белый список runtime-файлов: только то, что нужно мосту для работы.
const FILES = ['src', 'public', 'scripts', 'web', 'package.json', 'package-lock.json', '.env.example', 'README.md', '.gitignore'];

// Запрещённые личные/служебные файлы, которые не должны оказаться в дистрибутиве.
const FORBIDDEN_EXACT = new Set(['.env', 'backups', 'bridge.log', 'state.json', 'tg-bridge.pid', '.autostart.lock']);

function fail(msg) {
  console.error('✖ ' + msg);
  process.exit(1);
}

function isForbiddenName(name) {
  const n = String(name || '');
  if (n === '.env.example') return false;
  if (FORBIDDEN_EXACT.has(n)) return true;
  if (n === '.env' || n.startsWith('.env.') || n.startsWith('.env-')) return true;
  if (/\.log$/i.test(n)) return true;
  return false;
}

/** Удаляет из payload любые личные файлы (кроме node_modules — там только production-пакеты). */
function sanitizePayload() {
  const removed = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (isForbiddenName(ent.name)) {
        fs.rmSync(p, { recursive: true, force: true });
        removed.push(path.relative(PAYLOAD, p).replace(/\\/g, '/'));
        continue;
      }
      if (ent.isDirectory() && ent.name !== 'node_modules') walk(p);
    }
  };
  walk(PAYLOAD);
  return removed;
}

function findForbidden() {
  const found = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (isForbiddenName(ent.name)) {
        found.push(path.relative(PAYLOAD, p).replace(/\\/g, '/'));
        continue;
      }
      if (ent.isDirectory() && ent.name !== 'node_modules') walk(p);
    }
  };
  walk(PAYLOAD);
  return found;
}

if (!fs.existsSync(path.join(TG_BRIDGE, 'src', 'index.js'))) fail('Не найден tg-bridge: ' + TG_BRIDGE);
if (!fs.existsSync(PLUGIN)) fail('Не найден плагин автозапуска: ' + PLUGIN);

fs.mkdirSync(PAYLOAD, { recursive: true });
fs.mkdirSync(path.join(PAYLOAD, 'plugins'), { recursive: true });

// Чистим только копируемые элементы, не трогая node_modules (если --no-deps)
for (const item of [...FILES, 'test']) {
  const p = path.join(DEST, item);
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}
fs.mkdirSync(DEST, { recursive: true });
for (const item of FILES) {
  const src = path.join(TG_BRIDGE, item);
  if (!fs.existsSync(src)) continue;
  if (isForbiddenName(item)) continue;
  fs.cpSync(src, path.join(DEST, item), { recursive: true, force: true });
  console.log('  copied', item);
}
fs.copyFileSync(PLUGIN, path.join(PAYLOAD, 'plugins', 'tg-autostart.ts'));
console.log('  copied plugins/tg-autostart.ts');

// Страховка: вычищаем случайно попавшие личные файлы из скопированных данных.
const removed = sanitizePayload();
if (removed.length) console.log('  removed forbidden:', removed.join(', '));

const requiredDeps = ['express', 'grammy', 'dotenv', 'https-proxy-agent'];
const devDeps = ['esbuild', 'puppeteer-core'];
const depsOk = () =>
  requiredDeps.every((d) => fs.existsSync(path.join(DEST, 'node_modules', d, 'package.json'))) &&
  !devDeps.some((d) => fs.existsSync(path.join(DEST, 'node_modules', d)));

if (!skipDeps) {
  const nm = path.join(DEST, 'node_modules');
  const lockPath = path.join(DEST, 'package-lock.json');
  const lockHash = fs.existsSync(lockPath) ? crypto.createHash('sha256').update(fs.readFileSync(lockPath)).digest('hex') : '';
  const stampPath = path.join(nm, '.payload-deps-hash');
  let stamp = '';
  try {
    stamp = fs.readFileSync(stampPath, 'utf8').trim();
  } catch {}
  if (lockHash && stamp === lockHash && depsOk()) {
    console.log('  production dependencies up to date (npm ci skipped)');
  } else {
    if (fs.existsSync(nm)) fs.rmSync(nm, { recursive: true, force: true });
    const nodeDir = path.dirname(process.execPath);
    const npmCli = path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (!fs.existsSync(npmCli)) fail('Не найден npm-cli.js рядом с Node.js: ' + npmCli);
    console.log('  installing production dependencies (npm ci --omit=dev)…');
    const res = spawnSync(process.execPath, [npmCli, 'ci', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts'], {
      cwd: DEST,
      stdio: 'inherit',
      env: { ...process.env, NODE_ENV: 'production' },
    });
    if (res.status !== 0) fail('npm ci --omit=dev завершился с кодом ' + res.status);
    // Убеждаемся, что esbuild/puppeteer (devDependencies) не попали в payload
    for (const dev of devDeps) {
      const p = path.join(nm, dev);
      if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
    }
    if (lockHash) fs.writeFileSync(stampPath, lockHash + '\n', 'utf8');
  }
}

function dirSize(dir) {
  let total = 0;
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else {
        try {
          total += fs.statSync(p).size;
        } catch {}
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return total;
}

const missing = requiredDeps.filter((d) => !fs.existsSync(path.join(DEST, 'node_modules', d, 'package.json')));
if (missing.length) fail('В payload/tg-bridge/node_modules отсутствуют зависимости: ' + missing.join(', '));

// Финальная проверка: никаких личных файлов в payload (включая корень payload и plugins).
const leftovers = findForbidden();
if (leftovers.length) fail('В payload обнаружены запрещённые файлы: ' + leftovers.join(', '));
if (!fs.existsSync(path.join(PAYLOAD, 'plugins', 'tg-autostart.ts'))) fail('Не найден payload/plugins/tg-autostart.ts');
if (fs.existsSync(path.join(DEST, '.env'))) fail('В payload попал личный .env!');

console.log('✔ Payload готов:', DEST);
console.log('✔ Проверка чистоты: .env, backups/, bridge.log, state.json отсутствуют');
console.log('  размер tg-bridge:', (dirSize(DEST) / 1048576).toFixed(2), 'МБ');
console.log('  размер node_modules:', (dirSize(path.join(DEST, 'node_modules')) / 1048576).toFixed(2), 'МБ');
