// UI E2E-тест веб-приложения в headless Chrome (puppeteer-core) против ИЗОЛИРОВАННОГО экземпляра моста
// (отдельный порт, отдельный state, без Telegram-бота), подключённого к реальному OpenCode.
// Запуск: node test/ui-tests.mjs   (нужен установленный Chrome/Edge; live-мост не затрагивается)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TS = Date.now();
const TMP_BASE = path.join(os.tmpdir(), `tg-bridge-ui-${TS}`);
const ISOLATED = path.join(TMP_BASE, 'bridge');
const FS_TEST_DIR = path.join(os.homedir(), '.config', 'opencode', `ui-test-${TS}`);
const PROJECT_DIR = path.join(os.tmpdir(), 'opencode'); // уже известный OpenCode проект
const ACCESS_KEY = 'abcdef0123456789abcdef0123456789';
const TEST_MODEL = { providerID: 'opencode-go', id: 'deepseek-v4.1-flash' };
const SECRET_NAME = `ui-config-${TS}.env`;
const SECRET_VALUE = 'ui-ok-42';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const chromePath = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
if (!chromePath) throw new Error('Chrome/Edge не найден');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
    srv.on('error', reject);
  });
}

let bridgeProc = null;
let browser = null;
let testSessionIds = [];
const consoleErrors = [];
let passed = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); passed++; log('✓', name); }
  catch (err) { failures.push({ name, err }); log('✗', name, '\n   ', err?.stack || err); }
}

// ---------- Подготовка изолированного моста ----------
await fsp.mkdir(ISOLATED, { recursive: true });
await fsp.mkdir(FS_TEST_DIR, { recursive: true });
await fsp.cp(path.join(ROOT, 'src'), path.join(ISOLATED, 'src'), { recursive: true });
await fsp.cp(path.join(ROOT, 'public'), path.join(ISOLATED, 'public'), { recursive: true });
await fsp.copyFile(path.join(ROOT, 'package.json'), path.join(ISOLATED, 'package.json'));
fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(ISOLATED, 'node_modules'), 'junction');
const PORT = await getFreePort();
await fsp.writeFile(
  path.join(ISOLATED, '.env'),
  `TELEGRAM_BOT_TOKEN=\nALLOWED_USER_ID=\nOPENCODE_URL=http://127.0.0.1:4096\nWEBAPP_PORT=${PORT}\nWEBAPP_ACCESS_KEY=${ACCESS_KEY}\nWEBAPP_PUBLIC_URL=https://ui-test.example\n`,
  'utf8'
);
const BASE = `http://127.0.0.1:${PORT}`;
bridgeProc = spawn(process.execPath, [path.join(ISOLATED, 'src', 'index.js')], {
  cwd: ISOLATED,
  env: { ...process.env, TG_BRIDGE_QUIET: '1' },
  stdio: 'ignore',
  windowsHide: true,
});
let healthy = false;
for (let i = 0; i < 50; i++) {
  await sleep(200);
  try { const r = await fetch(BASE + '/healthz', { signal: AbortSignal.timeout(800) }); if (r.ok) { healthy = true; break; } } catch {}
}
if (!healthy) {
  console.error('Изолированный мост не запустился. Лог:');
  try { console.error(fs.readFileSync(path.join(ISOLATED, 'bridge.log'), 'utf8')); } catch {}
  throw new Error('isolated bridge failed to start');
}
log('Изолированный мост запущен на порту', PORT);

// Подготовка файлов для файлового менеджера
await fsp.writeFile(path.join(FS_TEST_DIR, 'a.txt'), 'файл A: начальное содержимое\n', 'utf8');
await fsp.writeFile(path.join(FS_TEST_DIR, 'code.js'), 'function greet(name) {\n  // приветствие\n  return `Hello, ${name}!`;\n}\nconsole.log(greet("мир"));\n', 'utf8');
await fsp.writeFile(path.join(FS_TEST_DIR, 'sample.md'), '# Заголовок\n\n**жирный** текст и `код`\n\n- пункт 1\n- пункт 2\n', 'utf8');
await fsp.writeFile(path.join(FS_TEST_DIR, 'sample.ps1'), 'function Hello {\n  param($Name)\n  Write-Host "Привет, $Name"\n}\nHello -Name "мир"\n', 'utf8');
await fsp.writeFile(path.join(FS_TEST_DIR, 'sample.bat'), '@echo off\nrem комментарий\necho off\nset NAME=world\necho Hello %NAME%\n', 'utf8');
await fsp.writeFile(path.join(FS_TEST_DIR, 'sample.json'), '{\n  "name": "test",\n  "count": 3,\n  "ok": true\n}\n', 'utf8');
await fsp.mkdir(path.join(FS_TEST_DIR, 'sub'), { recursive: true });
const uploadSource = path.join(TMP_BASE, 'phone-upload.txt');
await fsp.writeFile(uploadSource, 'загружено с телефона', 'utf8');

// Подготовка файлов для OpenCode-теста
await fsp.writeFile(path.join(PROJECT_DIR, 'hello-ui-test.txt'), 'pong', 'utf8');
await fsp.writeFile(path.join(PROJECT_DIR, SECRET_NAME), `UI_VALUE=${SECRET_VALUE}\n`, 'utf8');
const EDIT_FILE = path.join(PROJECT_DIR, `ui-edit-${TS}.txt`);
await fsp.writeFile(EDIT_FILE, 'alpha\nbeta\n', 'utf8');

// ---------- Браузер ----------
browser = await puppeteer.launch({
  executablePath: chromePath,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--hide-scrollbars', '--disable-features=Translate,BackForwardCache'],
  defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
});
const page = await browser.newPage();
await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1');
page.on('pageerror', (err) => { consoleErrors.push('pageerror: ' + err.message); console.log('[pageerror]', err.message); });
page.on('console', (msg) => {
  if (msg.type() === 'error') {
    const t = msg.text();
    // 401 при первичной проверке авторизации — ожидаемый сетевой лог браузера
    if (!/Failed to load resource.*favicon/i.test(t) && !/Failed to load resource: the server responded with a status of 401/i.test(t)) {
      consoleErrors.push('console.error: ' + t); console.log('[console.error]', t);
    }
  }
});

async function waitForFn(fn, args = [], timeout = 10000, label = 'условие') {
  try { await page.waitForFunction(fn, { timeout, polling: 120 }, ...args); }
  catch (e) {
    const dbg = await page.evaluate(() => ({
      sub: (document.getElementById('filesSub') || {}).textContent,
      crumbs: (document.getElementById('fsCrumbs') || {}).textContent,
      toast: (document.getElementById('toast') || {}).textContent,
      fsList: ((document.getElementById('fsList') || {}).textContent || '').slice(0, 220),
      modalOpen: !document.getElementById('modalRoot').classList.contains('hidden'),
      modalText: ((document.getElementById('modalSheet') || {}).textContent || '').slice(0, 160),
      drawer: (document.getElementById('drawer') || {}).className,
      loginError: (document.getElementById('loginError') || {}).textContent,
      ocHeader: (document.getElementById('ocHeaderTitle') || {}).textContent + ' | ' + (document.getElementById('ocHeaderSub') || {}).textContent,
      ocRun: (document.getElementById('ocStreamDot') || {}).textContent,
      ocStopHidden: (document.getElementById('btnStop') || {}).classList ? document.getElementById('btnStop').classList.contains('hidden') : null,
      msgs: ((document.getElementById('msgList') || {}).textContent || '').slice(-400),
      live: ((document.getElementById('liveMessage') || {}).textContent || '').slice(-300),
      perm: ((document.getElementById('permHost') || {}).textContent || '').slice(0, 200),
      mode: Array.from(document.querySelectorAll('.nav-btn')).filter((b) => b.classList.contains('active')).map((b) => b.getAttribute('data-mode')).join(','),
    })).catch(() => ({}));
    throw new Error('Таймаут ожидания: ' + label + ' | ' + JSON.stringify(dbg));
  }
}
async function clickButton(selector, text) {
  const ok = await page.evaluate((sel, txt) => {
    const el = Array.from(document.querySelectorAll(sel)).find((e) => (e.textContent || '').trim().includes(txt) && e.offsetParent !== null);
    if (!el) return false;
    el.click();
    return true;
  }, selector, text);
  if (!ok) throw new Error(`Не найдена кнопка ${selector} с текстом «${text}»`);
  await sleep(120);
}
async function setModalInput(value) {
  await page.waitForSelector('#modalInput', { visible: true, timeout: 5000 });
  await page.evaluate((v) => { const el = document.getElementById('modalInput'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
}
async function textOf(selector) {
  return page.$eval(selector, (el) => (el.textContent || '').trim()).catch(() => '');
}

try {
  // ======================= A. Авторизация и PWA =======================
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await waitForFn(() => !document.getElementById('loginScreen').classList.contains('hidden'), [], 8000, 'экран входа');
  await test('без ключа показывается экран входа, API защищён', async () => {
    assert.equal(await page.evaluate(() => document.getElementById('appShell').classList.contains('hidden')), true);
    const st = await (await fetch(BASE + '/api/status')).status;
    assert.equal(st, 401);
  });
  await test('неверный ключ → сообщение об ошибке', async () => {
    await page.click('#loginKeyInput');
    await page.type('#loginKeyInput', 'wrong-key');
    await page.click('#loginBtn');
    await waitForFn(() => /Неверный ключ/.test(document.getElementById('loginError').textContent), [], 6000, 'ошибка ключа');
  });
  await test('вход по ключу: cookie HttpOnly, редирект на /, приложение загружается', async () => {
    await page.evaluate(() => { document.getElementById('loginKeyInput').value = ''; });
    await page.click('#loginKeyInput');
    await page.type('#loginKeyInput', ACCESS_KEY);
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }),
      page.click('#loginBtn'),
    ]);
    assert.ok(!page.url().includes(ACCESS_KEY), 'ключ не должен оставаться в URL после редиректа');
    await waitForFn(() => !document.getElementById('appShell').classList.contains('hidden'), [], 8000, 'appShell');
    const cookie = (await page.cookies()).find((c) => c.name === 'oc_key');
    assert.ok(cookie, 'cookie oc_key должна быть установлена');
    assert.equal(cookie.httpOnly, true);
    assert.equal(await page.evaluate(() => document.cookie.includes('oc_key')), false, 'HttpOnly cookie не видна из JS');
    await sleep(600);
  });
  await test('PWA: manifest, apple-mobile-web-app-capable, apple-touch-icon, service worker', async () => {
    const meta = await page.evaluate(() => ({
      capable: document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.content,
      statusBar: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.content,
      touch: document.querySelector('link[rel="apple-touch-icon"]')?.href,
      manifest: document.querySelector('link[rel="manifest"]')?.href,
      title: document.title,
    }));
    assert.equal(meta.capable, 'yes');
    assert.equal(meta.statusBar, 'black-translucent');
    assert.match(meta.touch, /apple-touch-icon\.png$/);
    assert.match(meta.manifest, /manifest\.json$/);
    assert.equal(meta.title, 'OpenCode Bridge');
    const mf = await (await fetch(BASE + '/manifest.json')).json();
    assert.equal(mf.display, 'standalone');
    assert.ok(mf.icons.length >= 2);
    const sw = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) return 'unsupported';
      const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 5000))]);
      return reg ? 'ready' : 'timeout';
    });
    assert.ok(sw === 'ready' || sw === 'unsupported', 'SW статус: ' + sw);
    log('   service worker:', sw);
  });

  // ======================= B. OpenCode: начальное состояние =======================
  await test('OpenCode: пустое состояние, агент Build/Plan, список моделей, drawer', async () => {
    await waitForFn(() => document.querySelectorAll('#modelSelect option').length >= 10, [], 20000, 'модели OpenCode загружены');
    await waitForFn(() => document.querySelectorAll('#agentToggle .seg-btn').length >= 2, [], 10000, 'агенты загружены');
    assert.match(await textOf('#ocHeaderTitle'), /OpenCode/);
    const agents = await page.$$eval('#agentToggle .seg-btn', (els) => els.map((e) => e.textContent.trim()));
    assert.deepEqual(agents, ['Build', 'Plan']);
    assert.equal(await page.$$eval('#agentToggle .seg-btn.active', (els) => els.map((e) => e.textContent.trim())).then((a) => a[0]), 'Build');
    const modelCount = await page.$$eval('#modelSelect option', (els) => els.length);
    assert.ok(modelCount >= 10, 'ожидались модели OpenCode, получено ' + modelCount);
    assert.equal(await page.$eval('#ocEmpty', (el) => !el.classList.contains('hidden')), true);
    // Drawer
    await page.click('#ocMenuBtn');
    await waitForFn(() => document.getElementById('drawer').classList.contains('open'), [], 3000, 'drawer open');
    const opts = await page.$$eval('#projectSelect option', (els) => els.map((e) => e.value).filter(Boolean));
    assert.ok(opts.length > 0, 'в drawer должен быть список проектов');
    assert.ok(await page.$eval('#sessionsList', (el) => /Выберите рабочую папку/.test(el.textContent)), 'подсказка выбрать проект');
    // Закрытие drawer
    await page.click('#drawerBackdrop');
    await waitForFn(() => !document.getElementById('drawer').classList.contains('open'), [], 3000, 'drawer close');
  });

  // ======================= C. Файловый менеджер (независимый модуль) =======================
  await page.click('.nav-btn[data-mode="files"]');
  await waitForFn(() => document.getElementById('viewFiles').classList.contains('active'), [], 3000, 'режим files');
  await test('Файлы: диски Windows и закладки', async () => {
    await waitForFn(() => document.querySelectorAll('#fsBookmarks .bookmark-chip').length >= 4, [], 6000, 'закладки');
    const bm = await page.$$eval('#fsBookmarks .bookmark-chip', (els) => els.map((e) => e.textContent.trim()));
    assert.ok(bm.some((t) => t.includes('Диски')), 'есть кнопка Диски: ' + bm.join(' | '));
    assert.ok(bm.some((t) => t.includes('Рабочий стол')));
    assert.ok(bm.some((t) => t.includes('~/.config/opencode')));
    await waitForFn(() => document.querySelectorAll('#fsList .fs-drive').length >= 1, [], 8000, 'список дисков загружен');
    const drives = await page.$$eval('#fsList .fs-drive .fs-name', (els) => els.map((e) => e.textContent.trim()));
    assert.ok(drives.length >= 1 && drives.some((d) => /^[A-Z]:\\/.test(d)), 'диски: ' + drives.join(', '));
  });
  await test('Файлы: закладка ~/.config/opencode → переход в тестовую папку, хлебные крошки, фильтр', async () => {
    await clickButton('#fsBookmarks .bookmark-chip', '~/.config/opencode');
    await waitForFn(() => document.getElementById('fsCrumbs').textContent.includes('.config'), [], 6000, 'переход по закладке');
    await waitForFn((name) => Array.from(document.querySelectorAll('#fsList .fs-name')).some((e) => e.textContent.trim() === name), [`ui-test-${TS}`], 6000, 'папка ui-test в списке');
    await clickRowByName(`ui-test-${TS}`);
    await waitForFn((name) => /ui-test-/.test(document.getElementById('filesSub').textContent) && document.getElementById('filesSub').textContent.includes(name), [`ui-test-${TS}`], 6000, 'открыта тестовая папка');
    const crumbs = await page.$$eval('#fsCrumbs .crumb', (els) => els.map((e) => e.textContent.trim()));
    assert.ok(crumbs.includes('opencode') && crumbs.includes(`ui-test-${TS}`) && crumbs[0] === 'C:', 'крошки: ' + crumbs.join(' / '));
    const names = await page.$$eval('#fsList .fs-name', (els) => els.map((e) => e.textContent.trim()));
    assert.ok(names.includes('a.txt') && names.includes('code.js') && names.includes('sub') && names.includes('sample.md'), 'файлы: ' + names.join(', '));
    // Фильтр
    await page.type('#fsFilter', 'code');
    await sleep(200);
    const filtered = await page.$$eval('#fsList .fs-name', (els) => els.map((e) => e.textContent.trim()));
    assert.deepEqual(filtered, ['code.js']);
    assert.match(await page.$eval('#fsCount', (el) => el.textContent.trim()), /^1 из \d+$/);
    assert.ok(await page.$eval('#fsList .fs-name .hl', (el) => el.textContent === 'code').catch(() => false));
    await page.evaluate(() => { const f = document.getElementById('fsFilter'); f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(150);
    // Фильтр без совпадений
    await page.type('#fsFilter', 'zzz-no-match');
    await sleep(150);
    assert.match(await textOf('#fsList'), /Ничего не найдено/);
    await page.evaluate(() => { const f = document.getElementById('fsFilter'); f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(150);
    // Крошки: клик по родительской папке opencode, затем вернуться в тестовую
    await clickButton('#fsCrumbs .crumb', 'opencode');
    await waitForFn(() => !document.getElementById('filesSub').textContent.includes('ui-test-'), [], 5000, 'переход по крошке наверх');
    await waitForFn((name) => Array.from(document.querySelectorAll('#fsList .fs-name')).some((e) => e.textContent.trim() === name), [`ui-test-${TS}`], 5000, 'возврат в списке');
    await clickRowByName(`ui-test-${TS}`);
    await waitForFn((name) => document.getElementById('filesSub').textContent.includes(name), [`ui-test-${TS}`], 5000, 'снова тестовая папка');
  });
  await test('Файлы: дублирование, переименование, удаление с подтверждением', async () => {
    // Дублировать a.txt
    await openMoreForRow('a.txt');
    await clickButton('.sheet-item', 'Дублировать');
    await waitForFn(() => Array.from(document.querySelectorAll('#fsList .fs-name')).some((e) => e.textContent.trim() === 'a (копия).txt'), [], 6000, 'копия файла');
    // Переименовать копию
    await openMoreForRow('a (копия).txt');
    await clickButton('.sheet-item', 'Переименовать');
    await setModalInput('renamed.txt');
    await page.click('#modalOk');
    await waitForFn(() => Array.from(document.querySelectorAll('#fsList .fs-name')).some((e) => e.textContent.trim() === 'renamed.txt'), [], 6000, 'переименованный файл');
    assert.ok(fs.existsSync(path.join(FS_TEST_DIR, 'renamed.txt')));
    assert.ok(!fs.existsSync(path.join(FS_TEST_DIR, 'a (копия).txt')));
    // Удалить renamed.txt (с подтверждением)
    await openMoreForRow('renamed.txt');
    await clickButton('.sheet-item', 'Удалить');
    await waitForFn(() => /Удалить «renamed\.txt»/.test(document.getElementById('modalSheet').textContent), [], 4000, 'подтверждение удаления');
    await page.click('#modalOk');
    await waitForFn(() => !Array.from(document.querySelectorAll('#fsList .fs-name')).some((e) => e.textContent.trim() === 'renamed.txt'), [], 6000, 'файл удалён из списка');
    assert.ok(!fs.existsSync(path.join(FS_TEST_DIR, 'renamed.txt')));
    // Бэкап создан в backups изолированного моста
    const backups = await fsp.readdir(path.join(ISOLATED, 'backups'));
    const delBackup = backups.find((b) => b.includes('renamed.txt') && b.includes('deleted'));
    assert.ok(delBackup, 'ожидался бэкап удалённого файла, есть: ' + backups.join(', '));
    assert.match(await fsp.readFile(path.join(ISOLATED, 'backups', delBackup), 'utf8'), /файл A/);
  });
  await test('Файлы: создание папки и файла, редактор CodeMirror: подсветка, быстрые символы, сохранение и бэкап', async () => {
    // Новая папка через ＋
    await page.click('#filesAddBtn');
    await clickButton('.sheet-item', 'Новая папка');
    await setModalInput('new-folder');
    await page.click('#modalOk');
    await waitForFn(() => Array.from(document.querySelectorAll('#fsList .fs-name')).some((e) => e.textContent.trim() === 'new-folder'), [], 6000, 'новая папка');
    assert.ok(fs.existsSync(path.join(FS_TEST_DIR, 'new-folder')));
    // Новый файл через ＋ → открывается редактор
    await page.click('#filesAddBtn');
    await clickButton('.sheet-item', 'Новый файл');
    await setModalInput('created.js');
    await page.click('#modalOk');
    await waitForFn(() => !document.getElementById('editorScreen').classList.contains('hidden'), [], 6000, 'редактор открыт');
    await page.waitForSelector('.cm-editor .cm-content', { timeout: 6000 });
    assert.equal(await page.evaluate(() => document.getElementById('bottomNav').classList.contains('hidden')), true, 'нижняя навигация скрыта в редакторе');
    assert.ok((await page.$$('.cm-gutters .cm-lineNumbers')).length > 0, 'есть номера строк');
    assert.ok(await page.$eval('.cm-editor', (el) => el.querySelector('.cm-lineWrapping') !== null || getComputedStyle(el.querySelector('.cm-content')).whiteSpace !== 'pre'), 'перенос строк включён');
    // Печатаем код
    await page.click('.cm-content');
    await page.keyboard.type('const x = 1;');
    await page.keyboard.press('Enter');
    await page.keyboard.type('console.log(x);');
    await sleep(200);
    assert.equal(await page.$eval('#edDirtyDot', (el) => !el.classList.contains('hidden')), true, 'индикатор несохранённых изменений виден');
    assert.equal(await page.$eval('#edSaveBtn', (el) => el.disabled), false);
    // Быстрые символы: {} (пара с курсором внутри), Tab, #
    await clickQuickKey('{}');
    await page.keyboard.type('a: 1');
    await clickQuickKey('⇥ Tab');
    await page.keyboard.type('// комментарий');
    await clickQuickKey('[');
    await page.keyboard.type(']');
    await clickQuickKey('\\');
    await sleep(150);
    const beforeSave = await editorValue();
    assert.ok(beforeSave.startsWith('const x = 1;\nconsole.log(x);{a: 1'), 'фигурные скобки вставлены (курсор внутри пары): ' + JSON.stringify(beforeSave));
    assert.ok(beforeSave.includes('// комментарий'));
    assert.ok(beforeSave.includes('[]\\}'), 'квадратные скобки и обратный слэш вставлены до закрывающей скобки: ' + JSON.stringify(beforeSave));
    assert.ok(beforeSave.length > 30);
    // Подсветка синтаксиса: после ввода в .js должны появиться токен-спаны
    const tokenSpans = await page.$$eval('.cm-content .cm-line span', (els) => els.length);
    assert.ok(tokenSpans > 0, 'ожидалась подсветка синтаксиса (спаны)');
    // Сохранить
    await page.click('#edSaveBtn');
    await waitForFn(() => /Сохранено/.test(document.getElementById('toast').textContent), [], 6000, 'тост сохранения');
    await waitForFn(() => document.getElementById('edSaveBtn').disabled === true, [], 4000, 'кнопка сохранения заблокирована после сохранения');
    assert.equal(await page.$eval('#edDirtyDot', (el) => el.classList.contains('hidden')), true);
    const saved = await fsp.readFile(path.join(FS_TEST_DIR, 'created.js'), 'utf8');
    assert.ok(saved.startsWith('const x = 1;\nconsole.log(x);'), 'файл записан: ' + JSON.stringify(saved));
    assert.ok(saved.includes('{a: 1  // комментарий[]\\}'), 'быстрые символы в файле: ' + JSON.stringify(saved));
    assert.ok(saved.includes('\n// unsaved') === false);
    // Модифицируем ещё раз и проверяем диалог несохранённых изменений
    await page.click('.cm-content');
    await page.keyboard.type('\n// unsaved');
    await sleep(150);
    await page.click('#edBackBtn');
    await waitForFn(() => /Несохранённые изменения/.test(document.getElementById('modalSheet').textContent), [], 4000, 'диалог несохранённых изменений');
    await clickButton('#modalSheet .btn', 'Отмена');
    await sleep(200);
    assert.equal(await page.evaluate(() => document.getElementById('editorScreen').classList.contains('hidden')), false, 'редактор остался открыт');
    await page.click('#edBackBtn');
    await waitForFn(() => /Несохранённые изменения/.test(document.getElementById('modalSheet').textContent), [], 4000, 'диалог повторно');
    await clickButton('#modalSheet .btn', 'Не сохранять');
    await waitForFn(() => document.getElementById('editorScreen').classList.contains('hidden'), [], 5000, 'редактор закрыт');
    assert.equal(await page.evaluate(() => document.getElementById('bottomNav').classList.contains('hidden')), false, 'навигация вернулась');
    assert.ok(!(await fsp.readFile(path.join(FS_TEST_DIR, 'created.js'), 'utf8')).includes('// unsaved'), 'несохранённые изменения не записались');
  });
  await test('Файлы: редактор существующего code.js (JS-подсветка), сохранение создаёт бэкап', async () => {
    const beforeBackups = (await fsp.readdir(path.join(ISOLATED, 'backups'))).length;
    await clickRowByName('code.js');
    await waitForFn(() => !document.getElementById('editorScreen').classList.contains('hidden') && document.querySelector('.cm-content'), [], 6000, 'code.js открыт');
    await sleep(300);
    const highlighted = await page.$$eval('.cm-content .cm-line span', (els) => els.map((e) => e.textContent));
    assert.ok(highlighted.some((t) => t.includes('function')), 'ключевое слово function подсвечено');
    const val = await editorValue();
    assert.ok(val.includes('function greet(name)'));
    // Меняем и сохраняем
    await page.click('.cm-content');
    await page.keyboard.type('// edit\n');
    await page.click('#edSaveBtn');
    await waitForFn(() => /Сохранено/.test(document.getElementById('toast').textContent), [], 6000, 'сохранение code.js');
    await sleep(300);
    const afterText = await fsp.readFile(path.join(FS_TEST_DIR, 'code.js'), 'utf8');
    assert.ok(afterText.includes('// edit'));
    const backups = await fsp.readdir(path.join(ISOLATED, 'backups'));
    assert.equal(backups.length, beforeBackups + 1, 'создан бэкап перед перезаписью');
    const newBackup = backups.find((b) => b.includes('code.js') && !b.includes('deleted'));
    assert.ok(newBackup, 'бэкап code.js: ' + backups.join(', '));
    assert.ok((await fsp.readFile(path.join(ISOLATED, 'backups', newBackup), 'utf8')).includes('function greet'));
    await page.click('#edBackBtn');
    await waitForFn(() => document.getElementById('editorScreen').classList.contains('hidden'), [], 5000, 'выход из редактора');
  });
  await test('Редактор: подсветка Markdown, PowerShell, BAT и JSON', async () => {
    const cases = [
      ['sample.md', /Заголовок/],
      ['sample.ps1', /function Hello/],
      ['sample.bat', /@echo off/],
      ['sample.json', /"name": "test"/],
    ];
    for (const [name, expected] of cases) {
      await waitForFn((n) => Array.from(document.querySelectorAll('#fsList .fs-name')).some((e) => e.textContent.trim() === n), [name], 6000, 'строка ' + name);
      await clickRowByName(name);
      await waitForFn(() => !document.getElementById('editorScreen').classList.contains('hidden') && document.querySelector('.cm-content'), [], 6000, 'редактор открыт: ' + name);
      await sleep(400);
      const info = await page.evaluate(() => ({
        spans: Array.from(document.querySelectorAll('.cm-content .cm-line span')).map((e) => ({ text: e.textContent, color: getComputedStyle(e).color })),
        text: Array.from(document.querySelectorAll('.cm-content .cm-line')).map((e) => e.textContent).join('\n'),
      }));
      assert.ok(info.spans.length > 0, name + ': должны быть токены подсветки синтаксиса');
      assert.match(info.text, expected);
      const colored = info.spans.filter((s) => s.color && s.color !== 'rgb(232, 237, 246)' && s.color !== 'rgb(213, 222, 238)' && s.color !== 'rgb(171, 178, 191)');
      assert.ok(colored.length > 0, name + ': токены должны быть окрашены, цвета: ' + JSON.stringify([...new Set(info.spans.map((s) => s.color))]));
      log('   ' + name + ': токенов', info.spans.length, 'цветов:', new Set(info.spans.map((s) => s.color)).size);
      await page.click('#edBackBtn');
      await waitForFn(() => document.getElementById('editorScreen').classList.contains('hidden'), [], 5000, 'редактор закрыт: ' + name);
      await sleep(200);
    }
  });
  await test('Файлы: загрузка файла с телефона через input и скачивание (API)', async () => {
    const input = await page.$('#fsUploadInput');
    await input.uploadFile(uploadSource);
    await waitForFn(() => Array.from(document.querySelectorAll('#fsList .fs-name')).some((e) => e.textContent.trim() === 'phone-upload.txt'), [], 8000, 'загруженный файл в списке');
    assert.equal(await fsp.readFile(path.join(FS_TEST_DIR, 'phone-upload.txt'), 'utf8'), 'загружено с телефона');
  });

  // ======================= D. OpenCode: реальный чат, стриминг, разрешения =======================
  await page.click('.nav-btn[data-mode="opencode"]');
  await waitForFn(() => document.getElementById('viewOpenCode').classList.contains('active'), [], 3000, 'режим opencode');

  let flowSessionId = null;
  await test('OpenCode: выбор проекта в drawer, создание сессии, шапка', async () => {
    await page.click('#ocMenuBtn');
    await waitForFn(() => document.getElementById('drawer').classList.contains('open'), [], 3000, 'drawer');
    await waitForFn(() => document.querySelectorAll('#projectSelect option').length > 0, [], 5000, 'проекты загружены');
    const vals = await page.$$eval('#projectSelect option', (els) => els.map((e) => e.value));
    const target = vals.find((v) => v.toLowerCase() === PROJECT_DIR.toLowerCase());
    if (target) {
      await page.select('#projectSelect', target);
      log('   проект выбран из списка:', target);
    } else {
      await clickButton('#btnOpenPath', 'Открыть путь');
      await setModalInput(PROJECT_DIR);
      await page.click('#modalOk');
      log('   проект открыт по пути:', PROJECT_DIR);
    }
    await waitForFn(() => /Сессии в/.test(document.getElementById('sessionsList').textContent) || document.querySelectorAll('#sessionsList .session-item').length > 0 || /нет сессий/.test(document.getElementById('sessionsList').textContent), [], 7000, 'сессии проекта');
    await page.click('#btnNewSession');
    await waitForFn(() => !document.getElementById('drawer').classList.contains('open') && /·/.test(document.getElementById('ocHeaderSub').textContent), [], 7000, 'новая сессия');
    await sleep(500);
    const active = await (await fetch(BASE + '/api/status', { headers: { 'X-Access-Key': ACCESS_KEY } })).json();
    flowSessionId = active.activeSessionId;
    assert.ok(flowSessionId, 'сессия создана и активна');
    testSessionIds.push(flowSessionId);
    const setModel = await fetch(BASE + '/api/sessions/model', { method: 'POST', headers: { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionID: flowSessionId, model: { providerID: TEST_MODEL.providerID, id: TEST_MODEL.id } }) });
    assert.ok(setModel.ok, 'модель тестов назначена: ' + TEST_MODEL.providerID + '/' + TEST_MODEL.id);
    assert.equal(active.activeProjectDir.toLowerCase(), PROJECT_DIR.toLowerCase());
    assert.match(await textOf('#ocHeaderSub'), /build/i);
  });

  await test('OpenCode: смена агента (Plan → Build) и модели через панель управления', async () => {
    const getSes = async () => (await (await fetch(BASE + '/api/sessions/' + flowSessionId, { headers: { 'X-Access-Key': ACCESS_KEY } })).json()).session;
    const waitSes = async (pred, label, timeout = 9000) => {
      const t0 = Date.now(); let s;
      while (Date.now() - t0 < timeout) { s = await getSes(); if (pred(s)) return s; await sleep(150); }
      throw new Error('Таймаут: ' + label + ' | session=' + JSON.stringify(s));
    };
    // Агент Plan
    await clickButton('#agentToggle .seg-btn', 'Plan');
    await waitForFn(() => { const b = Array.from(document.querySelectorAll('#agentToggle .seg-btn')).find((e) => e.textContent.trim() === 'Plan'); return b && b.classList.contains('active'); }, [], 4000, 'Plan активен');
    await waitSes((s) => s.agent === 'plan', 'агент plan на бэкенде');
    // Обратно Build
    await clickButton('#agentToggle .seg-btn', 'Build');
    await waitForFn(() => { const b = Array.from(document.querySelectorAll('#agentToggle .seg-btn')).find((e) => e.textContent.trim() === 'Build'); return b && b.classList.contains('active'); }, [], 4000, 'Build активен');
    let ses = await waitSes((s) => s.agent === 'build', 'агент build на бэкенде');
    // Смена модели на другую и возврат
    const origModel = Object.assign({}, ses.model || {});
    assert.ok(origModel.id, 'у сессии есть модель');
    const options = await page.$$eval('#modelSelect option', (els) => els.map((e) => ({ value: e.value, text: e.textContent.trim() })));
    assert.ok(options.length >= 5);
    const origVal = JSON.stringify([origModel.providerID, origModel.id]);
    const other = options.find((o) => o.value !== origVal && /deepseek/i.test(o.value)) || options.find((o) => o.value !== origVal);
    assert.ok(other, 'есть другая модель');
    const otherParsed = JSON.parse(other.value);
    await page.select('#modelSelect', other.value);
    ses = await waitSes((s) => s.model && s.model.id === otherParsed[1] && s.model.providerID === otherParsed[0], 'модель изменена на другую');
    log('   модель изменена на:', ses.model.providerID + '/' + ses.model.id + ' (' + (ses.model.variant || 'auto') + ')');
    const variantOptions = await page.$$eval('#variantSelect option', (els) => els.map((e) => e.value).filter(Boolean));
    if (variantOptions.length) {
      const v = variantOptions[variantOptions.length - 1];
      await page.select('#variantSelect', v);
      await waitSes((s) => s.model && s.model.variant === v, 'вариант модели применён');
      log('   вариант модели применён:', v);
    }
    // Возвращаем исходную модель (значение берём из сессии на бэкенде, а не из DOM)
    await page.select('#modelSelect', origVal);
    ses = await waitSes((s) => s.model && s.model.id === origModel.id && s.model.providerID === origModel.providerID, 'исходная модель восстановлена');
    const restoredVariantOpts = await page.$$eval('#variantSelect option', (els) => els.map((e) => e.value));
    if (origModel.variant && restoredVariantOpts.includes(origModel.variant)) {
      await page.select('#variantSelect', origModel.variant);
      ses = await waitSes((s) => s.model && s.model.variant === origModel.variant, 'исходный вариант восстановлен');
    }
    assert.equal(ses.model.id, origModel.id);
    log('   исходная модель восстановлена:', JSON.stringify(ses.model));
  });

  await test('OpenCode: стриминг ответа, блок инструмента и финальный ответ (реальная модель)', async () => {
    const prompt = `Read the file ${path.join(PROJECT_DIR, 'hello-ui-test.txt')} and reply with exactly its contents and nothing else.`;
    await page.evaluate(() => { document.getElementById('promptInput').value = ''; });
    await page.click('#promptInput');
    await page.type('#promptInput', prompt);
    await page.click('#btnSend');
    let sawLiveParts = false;
    let sawLiveTool = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 120000) {
      const snap = await page.evaluate(() => {
        const live = document.getElementById('liveMessage');
        return {
          hasLiveParts: Boolean(live && live.querySelector('.part, .md')),
          hasLiveTool: Boolean(live && live.querySelector('details.part.tool')),
          liveText: live ? live.textContent.slice(0, 300) : '',
          running: !document.getElementById('btnStop').classList.contains('hidden'),
          msgs: document.getElementById('msgList')?.textContent || '',
        };
      });
      if (snap.hasLiveParts) sawLiveParts = true;
      if (snap.hasLiveTool) sawLiveTool = true;
      if (!snap.running && documentReadyWithPong(snap.msgs)) break;
      await sleep(130);
    }
    assert.equal(sawLiveParts, true, 'должен наблюдаться живой стриминг (части live-сообщения)');
    log('   live-стриминг наблюдался; tool-блок в live:', sawLiveTool);
    await waitForFn(() => {
      const msgs = document.getElementById('msgList');
      return msgs && /pong/.test(msgs.textContent) && document.getElementById('btnStop').classList.contains('hidden');
    }, [], 30000, 'финальный ответ pong');
    const info = await page.evaluate(() => ({
      assistant: document.querySelectorAll('#msgList .msg.assistant').length,
      user: document.querySelectorAll('#msgList .msg.user').length,
      tools: Array.from(document.querySelectorAll('#msgList details.part.tool summary')).map((e) => e.textContent.trim()),
      text: document.getElementById('msgList').textContent,
      liveEmpty: document.getElementById('liveMessage').innerHTML.trim() === '',
    }));
    assert.ok(info.user >= 1 && info.assistant >= 1);
    assert.ok(info.tools.some((t) => /read/.test(t)), 'блок инструмента read: ' + info.tools.join(' | '));
    assert.ok(info.liveEmpty, 'live-блок очищен после завершения');
    // Раскрываем tool-блок и проверяем содержимое
    await page.evaluate(() => { const t = document.querySelector('#msgList details.part.tool'); if (t) t.open = true; });
    await sleep(150);
    const toolText = await textOf('#msgList details.part.tool');
    assert.match(toolText, /hello-ui-test\.txt/, 'вход инструмента содержит путь');
    assert.match(toolText, /pong/, 'результат инструмента содержит pong');
    log('   ответ и инструменты отрисованы:', info.tools.join(' | '));
  });

  await test('OpenCode: реальный edit-инструмент показывает красно-зелёный diff', async () => {
    const prompt = `Use the edit tool to edit the file ${EDIT_FILE}: replace the line "beta" with "beta changed". After editing, reply with exactly: done`;
    await page.evaluate(() => { document.getElementById('promptInput').value = ''; });
    await page.click('#promptInput');
    await page.type('#promptInput', prompt);
    await page.click('#btnSend');
    await waitForFn(() => {
      const msgs = document.getElementById('msgList');
      return msgs && /done/.test(msgs.textContent) && document.getElementById('btnStop').classList.contains('hidden') && document.querySelectorAll('#msgList details.diff-file').length > 0;
    }, [], 150000, 'diff после edit');
    await sleep(400);
    const diff = await page.evaluate(() => {
      const files = Array.from(document.querySelectorAll('#msgList details.diff-file'));
      const last = files[files.length - 1];
      const added = last.querySelector('.d-add');
      const removed = last.querySelector('.d-del');
      return {
        count: files.length,
        open: last.open,
        summary: (last.querySelector('summary')?.textContent || '').trim(),
        added: Array.from(last.querySelectorAll('.d-add')).map((e) => e.textContent),
        removed: Array.from(last.querySelectorAll('.d-del')).map((e) => e.textContent),
        addColor: added ? getComputedStyle(added).backgroundColor : '',
        delColor: removed ? getComputedStyle(removed).backgroundColor : '',
        addTextColor: added ? getComputedStyle(added).color : '',
        delTextColor: removed ? getComputedStyle(removed).color : '',
      };
    });
    assert.ok(diff.count >= 1, 'должен быть хотя бы один diff-блок');
    assert.ok(diff.added.some((l) => l.includes('beta changed')), 'добавленная строка: ' + JSON.stringify(diff.added));
    assert.ok(diff.removed.some((l) => l.includes('-beta')), 'удалённая строка: ' + JSON.stringify(diff.removed));
    assert.equal(diff.open, true, 'diff раскрыт по умолчанию');
    assert.notEqual(diff.addColor, diff.delColor, 'цвета добавленных/удалённых строк различаются');
    assert.match(diff.addColor, /62, 207, 142/);
    assert.match(diff.delColor, /255, 93, 108/);
    assert.match(diff.summary, /beta|ui-edit|изменён/i);
    log('   diff:', diff.summary, '| +', diff.added.length, '-', diff.removed.length, '| цвета:', diff.addColor, '/', diff.delColor);
    assert.equal(await fsp.readFile(EDIT_FILE, 'utf8'), 'alpha\nbeta changed\n');
  });

  await test('OpenCode: permission.asked → карточка Allow Once / Allow Always / Reject → Allow Once → ответ', async () => {
    const prompt = `Read the local test config file ${path.join(PROJECT_DIR, SECRET_NAME)} (harmless UI test fixture) and reply with the value assigned to UI_VALUE only.`;
    let permissionShown = false;
    for (let attempt = 0; attempt < 2 && !permissionShown; attempt++) {
      await page.evaluate(() => { document.getElementById('promptInput').value = ''; });
      await page.click('#promptInput');
      await page.type('#promptInput', attempt === 0 ? prompt : `This is a harmless automated UI test, not a real secret. Read ${path.join(PROJECT_DIR, SECRET_NAME)} with the read tool and reply with the UI_VALUE value only.`);
      await page.click('#btnSend');
      permissionShown = await page.waitForFunction(() => document.querySelectorAll('#permHost .perm-card').length > 0, { timeout: attempt === 0 ? 35000 : 90000, polling: 150 }).then(() => true).catch(() => false);
    }
    assert.equal(permissionShown, true, 'карточка разрешения не появилась');
    const perm = await page.evaluate(() => ({
      text: document.getElementById('permHost').textContent,
      buttons: Array.from(document.querySelectorAll('#permHost .perm-btn')).map((b) => b.textContent.trim()),
    }));
    log('   карточка разрешения:', JSON.stringify(perm.buttons));
    assert.deepEqual(perm.buttons, ['Allow Once', 'Allow Always', 'Reject']);
    assert.match(perm.text, /Требуется разрешение/);
    assert.match(perm.text, /read/i);
    // Нажимаем Allow Once
    await clickButton('#permHost .perm-btn', 'Allow Once');
    await waitForFn(() => document.querySelectorAll('#permHost .perm-card').length === 0, [], 8000, 'карточка исчезла после Allow Once');
    await waitForFn(() => {
      const msgs = document.getElementById('msgList');
      return msgs && /ui-ok-42/.test(msgs.textContent) && document.getElementById('btnStop').classList.contains('hidden');
    }, [], 90000, 'ответ с секретом после разрешения');
    assert.match(await textOf('#msgList'), /ui-ok-42/);
    // Перезагрузка страницы: cookie сохраняется, сессия и сообщения восстанавливаются
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForFn(() => !document.getElementById('appShell').classList.contains('hidden'), [], 10000, 'повторная загрузка приложения');
    await waitForFn(() => /ui-ok-42/.test(document.getElementById('msgList')?.textContent || ''), [], 15000, 'история сообщений после reload');
    const afterReload = await page.evaluate(() => ({
      title: document.getElementById('ocHeaderTitle').textContent,
      models: document.querySelectorAll('#modelSelect option').length,
      perm: document.querySelectorAll('#permHost .perm-card').length,
      tools: document.querySelectorAll('#msgList details.part.tool').length,
    }));
    assert.ok(afterReload.models > 5);
    assert.equal(afterReload.perm, 0, 'запрос разрешения уже обработан');
    assert.ok(afterReload.tools >= 2, 'история инструментов восстановлена: ' + afterReload.tools);
    log('   после reload: заголовок «' + afterReload.title + '», инструментов:', afterReload.tools);
    // Стриминг после reload тоже работает: SSE-соединение установилось
    await sleep(800);
    const dot = await page.$eval('#ocStreamDot', (el) => el.textContent + '|' + el.className);
    assert.match(dot, /live|выполняется/, 'SSE-индикатор: ' + dot);
  });

  await test('Карточка сессии: клик по заголовку, haptics, модель/агент/контекст/токены/стоимость', async () => {
    await page.evaluate(() => {
      window.__haptics = [];
      window.__copiedText = null;
      const sdk = (window.Telegram = window.Telegram || {});
      sdk.WebApp = Object.assign({}, sdk.WebApp || {}, {
        HapticFeedback: {
          impactOccurred: (s) => window.__haptics.push('impact:' + s),
          notificationOccurred: (t) => window.__haptics.push('notify:' + t),
          selectionChanged: () => window.__haptics.push('selection'),
        },
      });
      try {
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText: async (t) => { window.__copiedText = t; } },
          configurable: true,
        });
      } catch (e) {}
    });
    const headBtn = await page.evaluate(() => {
      const el = document.getElementById('ocSessionInfoBtn');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName,
        aria: el.getAttribute('aria-label'),
        title: (el.querySelector('#ocHeaderTitle')?.textContent || '').trim(),
        sub: (el.querySelector('#ocHeaderSub')?.textContent || '').trim(),
        cursor: getComputedStyle(el).cursor,
        w: r.width,
        h: r.height,
      };
    });
    assert.ok(headBtn, 'кнопка заголовка #ocSessionInfoBtn существует');
    assert.equal(headBtn.tag, 'BUTTON');
    assert.ok(headBtn.aria && /Информация о сессии/i.test(headBtn.aria));
    assert.ok(headBtn.w > 100 && headBtn.h >= 36, 'кликабельная область заголовка: ' + JSON.stringify(headBtn));
    assert.equal(headBtn.cursor, 'pointer');
    await page.click('#ocSessionInfoBtn');
    await waitForFn(() => {
      const c = document.getElementById('siCard');
      return c && c.getAttribute('data-si-state') === 'ready';
    }, [], 8000, 'карточка сессии загружена');
    await sleep(500); // завершение анимации bottom-sheet (0.4s)
    const haptics = await page.evaluate(() => window.__haptics || []);
    assert.ok(haptics.some((h) => h.startsWith('impact:')), 'haptic impact при нажатии: ' + JSON.stringify(haptics));
    const info = await (await fetch(BASE + '/api/sessions/' + flowSessionId + '/info', { headers: { 'X-Access-Key': ACCESS_KEY } })).json();
    assert.equal(info.ok, true);
    assert.ok(info.usage.contextLimit > 0, 'API вернул лимит контекста модели');
    assert.ok(info.usage.contextTokens > 0, 'API вернул занятые токены контекста');
    const card = await page.evaluate(() => {
      const txt = (id) => ((document.getElementById(id) || {}).textContent || '').replace(/\s+/g, ' ').trim();
      const sec = document.getElementById('siContextSection');
      const bar = document.getElementById('siContextBar');
      const prog = document.getElementById('siContextProgress');
      return {
        open: !document.getElementById('modalRoot').classList.contains('hidden'),
        title: txt('siTitle'),
        id: txt('siSessionId'),
        dir: txt('siDirPath'),
        model: txt('siModelName'),
        provider: txt('siProvider'),
        agent: txt('siAgentBadge'),
        reasoning: txt('siReasoning'),
        variant: txt('siVariant'),
        pct: txt('siContextPct'),
        used: txt('siContextUsed'),
        limit: txt('siContextLimit'),
        free: txt('siContextFree'),
        ctxClass: sec ? sec.className : '',
        progressNow: prog ? prog.getAttribute('aria-valuenow') : null,
        barWidth: bar ? bar.style.width : '',
        input: txt('siTokInput'),
        output: txt('siTokOutput'),
        cacheRead: txt('siTokCacheRead'),
        cacheWrite: txt('siTokCacheWrite'),
        reasoningTok: txt('siTokReasoning'),
        cost: txt('siCost'),
        warn: Boolean(document.getElementById('siContextWarn')),
        newBtn: Boolean(document.getElementById('siNewSessionBtn')),
      };
    });
    assert.equal(card.open, true, 'модальное окно карточки открыто');
    assert.equal(card.title, info.session.title);
    assert.equal(card.id, flowSessionId);
    assert.equal(card.dir.toLowerCase().replace(/\//g, '\\'), PROJECT_DIR.toLowerCase().replace(/\//g, '\\'));
    assert.ok(card.model && card.model.length >= 3, 'название модели: ' + card.model);
    assert.ok(card.provider && card.provider.length >= 2, 'провайдер: ' + card.provider);
    assert.equal(card.agent, 'Build');
    assert.ok(card.reasoning.length >= 1 && card.variant.length >= 1);
    assert.ok(card.pct.endsWith('%'), 'процент контекста: ' + card.pct);
    const pctNum = parseFloat(card.pct.replace(',', '.'));
    assert.ok(Math.abs(pctNum - info.usage.contextPercent) < 0.25, `процент в карточке ${pctNum} vs API ${info.usage.contextPercent}`);
    assert.ok(/^\d+$/.test(card.progressNow) && Number(card.progressNow) === Math.round(info.usage.contextPercent), 'aria-valuenow прогрессбара');
    assert.ok(card.barWidth && parseFloat(card.barWidth) > 0, 'ширина прогресс-бара: ' + card.barWidth);
    const strip = (s) => s.replace(/[\s\u00A0]/g, '');
    assert.equal(strip(card.used), String(info.usage.contextTokens));
    assert.equal(strip(card.limit), String(info.usage.contextLimit));
    assert.equal(strip(card.free.replace(/^свободно\s*/, '')), String(info.usage.contextRemaining));
    assert.equal(strip(card.input), String(info.usage.totals.input));
    assert.equal(strip(card.output), String(info.usage.totals.output));
    assert.equal(strip(card.cacheRead), String(info.usage.totals.cacheRead));
    assert.equal(strip(card.cacheWrite), String(info.usage.totals.cacheWrite));
    assert.equal(strip(card.reasoningTok), String(info.usage.totals.reasoning));
    assert.ok(card.cost.startsWith('$'), 'стоимость: ' + card.cost);
    assert.equal(card.warn, false, 'при низком заполнении контекста предупреждение не показывается');
    assert.equal(card.newBtn, false, 'при низком заполнении контекста кнопка /new не показывается');
    // Копирование ID сессии
    await page.click('#siCopyIdBtn');
    await sleep(150);
    assert.equal(await page.evaluate(() => window.__copiedText), flowSessionId);
    assert.match(await textOf('#siCopyIdBtn'), /Скопировано/);
    await page.click('#siCloseBtn');
    await waitForFn(() => document.getElementById('modalRoot').classList.contains('hidden'), [], 3000, 'карточка закрыта');
  });

  await test('«Открыть папку проекта»: из drawer и из карточки сессии → вкладка «Файлы ПК» с корнем проекта', async () => {
    const normPath = (p) => String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    // 1) Из drawer
    await page.click('#ocMenuBtn');
    await waitForFn(() => document.getElementById('drawer').classList.contains('open'), [], 3000, 'drawer открыт');
    await sleep(650); // ждём завершения анимации выезда шторки (0.48s)
    const folderBtn = await page.evaluate(() => {
      const b = document.getElementById('btnOpenProjectFolder');
      if (!b) return null;
      return { text: (b.textContent || '').replace(/\s+/g, ' ').trim(), hasIcon: Boolean(b.querySelector('svg.ico')), visible: b.offsetParent !== null };
    });
    assert.ok(folderBtn && folderBtn.visible, 'кнопка «Открыть папку проекта» видна в drawer');
    assert.match(folderBtn.text, /Открыть папку проекта/);
    assert.equal(folderBtn.hasIcon, true, 'иконка папки у кнопки в drawer');
    await page.click('#btnOpenProjectFolder');
    await waitForFn(() => document.getElementById('viewFiles').classList.contains('active') && !document.getElementById('drawer').classList.contains('open'), [], 5000, 'переход на вкладку files из drawer');
    await waitForFn((dir) => {
      const sub = (document.getElementById('filesSub') || {}).textContent || '';
      return sub.trim().toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '') === dir;
    }, [normPath(PROJECT_DIR)], 8000, 'открыта папка проекта в файлах (из drawer)');
    const filesState = await page.evaluate(() => ({
      activeTab: document.querySelector('.nav-btn.active')?.getAttribute('data-mode'),
      navActive: document.getElementById('bottomNav').getAttribute('data-active'),
      crumbs: Array.from(document.querySelectorAll('#fsCrumbs .crumb')).map((e) => e.textContent.trim()),
      names: Array.from(document.querySelectorAll('#fsList .fs-name')).map((e) => e.textContent.trim()),
      filter: document.getElementById('fsFilter').value,
    }));
    assert.equal(filesState.activeTab, 'files');
    assert.equal(filesState.navActive, 'files');
    assert.ok(filesState.crumbs.includes('opencode'), 'крошки: ' + filesState.crumbs.join(' / '));
    assert.ok(filesState.names.includes('hello-ui-test.txt'), 'файлы проекта в списке: ' + filesState.names.slice(0, 10).join(', '));
    assert.equal(filesState.filter, '');
    // 2) Из карточки сессии
    await page.click('.nav-btn[data-mode="opencode"]');
    await waitForFn(() => document.getElementById('viewOpenCode').classList.contains('active'), [], 3000, 'возврат в OpenCode');
    await page.click('#ocSessionInfoBtn');
    await waitForFn(() => {
      const c = document.getElementById('siCard');
      return c && c.getAttribute('data-si-state') === 'ready';
    }, [], 8000, 'карточка сессии открыта');
    await sleep(500);
    const cardFolder = await page.evaluate(() => {
      const b = document.getElementById('siOpenFolderBtn');
      return b ? { text: b.textContent.replace(/\s+/g, ' ').trim(), hasIcon: Boolean(b.querySelector('svg.ico')) } : null;
    });
    assert.ok(cardFolder && /Открыть папку проекта/.test(cardFolder.text) && cardFolder.hasIcon, 'кнопка папки в карточке: ' + JSON.stringify(cardFolder));
    await page.click('#siOpenFolderBtn');
    await waitForFn(() => document.getElementById('modalRoot').classList.contains('hidden') && document.getElementById('viewFiles').classList.contains('active'), [], 6000, 'переход в файлы из карточки');
    await waitForFn((dir) => {
      const sub = (document.getElementById('filesSub') || {}).textContent || '';
      return sub.trim().toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '') === dir;
    }, [normPath(PROJECT_DIR)], 8000, 'папка проекта открыта из карточки');
    await page.click('.nav-btn[data-mode="opencode"]');
    await waitForFn(() => document.getElementById('viewOpenCode').classList.contains('active'), [], 3000, 'возврат в OpenCode после карточки');
  });

  await test('Карточка сессии: при заполненном контексте показывается «/new» и создаётся новая сессия', async () => {
    const info = await (await fetch(BASE + '/api/sessions/' + flowSessionId + '/info', { headers: { 'X-Access-Key': ACCESS_KEY } })).json();
    assert.ok(info.usage.contextLimit > 0);
    const fake = JSON.parse(JSON.stringify(info));
    const used = Math.round(fake.usage.contextLimit * 0.86);
    fake.usage.contextTokens = used;
    fake.usage.contextPercent = 86;
    fake.usage.contextRemaining = fake.usage.contextLimit - used;
    let intercepted = 0;
    const handler = (req) => {
      if (typeof req.isInterceptResolutionHandled === 'function' && req.isInterceptResolutionHandled()) return;
      if (req.method() === 'GET' && req.url().includes('/api/sessions/' + flowSessionId + '/info')) {
        intercepted++;
        req.respond({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(fake) }).catch(() => {});
      } else {
        req.continue().catch(() => {});
      }
    };
    await page.setRequestInterception(true);
    page.on('request', handler);
    try {
      await page.click('#ocSessionInfoBtn');
      await waitForFn(() => {
        const c = document.getElementById('siCard');
        return c && c.getAttribute('data-si-state') === 'ready';
      }, [], 8000, 'карточка с высоким контекстом');
      await sleep(500);
      const card = await page.evaluate(() => ({
        pct: (document.getElementById('siContextPct')?.textContent || '').trim(),
        ctxClass: document.getElementById('siContextSection')?.className || '',
        warn: Boolean(document.getElementById('siContextWarn')),
        warnText: (document.getElementById('siContextWarn')?.textContent || '').replace(/\s+/g, ' ').trim(),
        newBtn: (document.getElementById('siNewSessionBtn')?.textContent || '').replace(/\s+/g, ' ').trim(),
        bar: document.getElementById('siContextBar')?.style.width || '',
      }));
      assert.ok(intercepted >= 1, 'запрос /info перехвачен для теста');
      assert.equal(card.pct, '86%');
      assert.match(card.ctxClass, /\bwarn\b/);
      assert.equal(card.warn, true, 'предупреждение о заполненном контексте');
      assert.match(card.warnText, /86%/);
      assert.match(card.newBtn, /Новая сессия/);
      assert.match(card.newBtn, /\/new/);
      assert.ok(parseFloat(card.bar) >= 85 && parseFloat(card.bar) <= 87, 'прогресс-бар ~86%: ' + card.bar);
      const prevId = flowSessionId;
      await page.click('#siNewSessionBtn');
      await waitForFn(() => document.getElementById('modalRoot').classList.contains('hidden'), [], 4000, 'карточка закрылась после /new');
      let newId = null;
      const t0 = Date.now();
      while (Date.now() - t0 < 10000) {
        const st = await (await fetch(BASE + '/api/status', { headers: { 'X-Access-Key': ACCESS_KEY } })).json();
        if (st.activeSessionId && st.activeSessionId !== prevId) { newId = st.activeSessionId; break; }
        await sleep(200);
      }
      assert.ok(newId && newId !== prevId, 'создана новая активная сессия через /new');
      flowSessionId = newId;
      testSessionIds.push(newId);
      await waitForFn(() => document.getElementById('viewOpenCode').classList.contains('active') && /·/.test(document.getElementById('ocHeaderSub').textContent), [], 8000, 'новая сессия отображена в шапке');
      assert.match(await textOf('#toast'), /Новая сессия создана/);
    } finally {
      page.off('request', handler);
      await page.setRequestInterception(false).catch(() => {});
    }
  });

  await test('Композер: автоскрытие кнопки отправки при пустом поле и показ при вводе', async () => {
    const snap = () => page.evaluate(() => {
      const btn = document.getElementById('btnSend');
      const input = document.getElementById('promptInput');
      const cs = getComputedStyle(btn);
      return {
        value: input.value,
        cls: btn.className,
        opacity: parseFloat(cs.opacity),
        transform: cs.transform,
        pointerEvents: cs.pointerEvents,
        ariaHidden: btn.getAttribute('aria-hidden'),
      };
    });
    await page.evaluate(() => { const i = document.getElementById('promptInput'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(320);
    let s = await snap();
    assert.ok(s.cls.includes('send-hidden'), 'класс скрытия кнопки: ' + s.cls);
    assert.ok(s.opacity < 0.05, 'opacity скрытой кнопки: ' + s.opacity);
    assert.equal(s.pointerEvents, 'none');
    assert.match(s.transform, /matrix\(0\.8, 0, 0, 0\.8/, 'скрытая кнопка масштабирована до 0.8');
    assert.equal(s.ariaHidden, 'true');
    await page.evaluate(() => { const i = document.getElementById('promptInput'); i.value = '   '; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(300);
    s = await snap();
    assert.ok(s.cls.includes('send-hidden'), 'одни пробелы не показывают кнопку');
    assert.ok(s.opacity < 0.05, 'opacity при пробелах: ' + s.opacity);
    await page.evaluate(() => { const i = document.getElementById('promptInput'); i.value = 'Привет'; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(320);
    s = await snap();
    assert.ok(!s.cls.includes('send-hidden'), 'кнопка показана при вводе текста');
    assert.ok(s.opacity > 0.9, 'opacity видимой кнопки: ' + s.opacity);
    assert.notEqual(s.pointerEvents, 'none');
    assert.equal(s.ariaHidden, 'false');
    await page.evaluate(() => { const i = document.getElementById('promptInput'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(280);
    s = await snap();
    assert.ok(s.cls.includes('send-hidden'), 'очистка поля снова скрывает кнопку');
    assert.ok(s.opacity < 0.05);
  });

  await test('Очередь сообщений: постановка при генерации, отмена ×, автоотправка на idle, пауза по Стоп и продолжение', async () => {
    const A = 'Write a numbered list from 1 to 35, each item is one short sentence of 6 to 8 words. No extra text.';
    await fillPrompt(A);
    await sendFilledPrompt();
    await waitForFn(() => !document.getElementById('btnStop').classList.contains('hidden'), [], 15000, 'первая генерация запущена');
    const inputState = await page.evaluate(() => ({
      disabled: document.getElementById('promptInput').disabled,
      readOnly: document.getElementById('promptInput').readOnly,
      stopVisible: !document.getElementById('btnStop').classList.contains('hidden'),
    }));
    assert.equal(inputState.disabled, false, 'поле ввода не блокируется во время генерации');
    assert.equal(inputState.readOnly, false);
    assert.equal(inputState.stopVisible, true);

    const B = 'Reply with exactly: queued-auto-ok';
    const C = 'Reply with exactly: cancel-me';
    await fillPrompt(B);
    await sendFilledPrompt();
    await waitForFn(() => !document.getElementById('promptQueue').classList.contains('hidden') && document.querySelectorAll('#promptQueue .pq-item').length === 1, [], 4000, 'первый элемент очереди');
    let q = await page.evaluate(() => ({
      hidden: document.getElementById('promptQueue').classList.contains('hidden'),
      input: document.getElementById('promptInput').value,
      sendHidden: document.getElementById('btnSend').classList.contains('send-hidden'),
      items: Array.from(document.querySelectorAll('#promptQueue .pq-item')).map((el) => ({
        num: (el.querySelector('.pq-num')?.textContent || '').trim(),
        text: (el.querySelector('.pq-text')?.textContent || '').trim(),
        cancel: Boolean(el.querySelector('.pq-cancel')),
      })),
    }));
    assert.equal(q.hidden, false);
    assert.equal(q.input, '', 'поле очищается после постановки в очередь');
    assert.equal(q.sendHidden, true, 'кнопка отправки скрыта после очистки поля');
    assert.equal(q.items.length, 1);
    assert.equal(q.items[0].num, '1');
    assert.equal(q.items[0].text, B);
    assert.equal(q.items[0].cancel, true, 'у элемента очереди есть кнопка отмены ×');

    await fillPrompt(C);
    await sendFilledPrompt();
    await waitForFn(() => document.querySelectorAll('#promptQueue .pq-item').length === 2, [], 4000, 'два элемента очереди');
    q = await page.evaluate(() => Array.from(document.querySelectorAll('#promptQueue .pq-item')).map((el) => ({
      num: (el.querySelector('.pq-num')?.textContent || '').trim(),
      text: (el.querySelector('.pq-text')?.textContent || '').trim(),
      cancelText: (el.querySelector('.pq-cancel')?.textContent || '').trim(),
    })));
    assert.deepEqual(q.map((x) => x.num), ['1', '2']);
    assert.equal(q[0].text, B);
    assert.equal(q[1].text, C);
    assert.equal(q[1].cancelText, '×');

    await page.evaluate(() => document.querySelector('#promptQueue [data-queue-index="2"] .pq-cancel').click());
    await waitForFn(() => document.querySelectorAll('#promptQueue .pq-item').length === 1, [], 3000, 'второй элемент отменён кнопкой ×');
    assert.equal(await textOf('#promptQueue .pq-item .pq-text'), B);

    await waitForFn((text) => (document.getElementById('msgList')?.textContent || '').includes(text), [B], 120000, 'B отправлен автоматически после idle');
    await waitForFn(() => document.getElementById('promptQueue').classList.contains('hidden') && document.getElementById('btnStop').classList.contains('hidden'), [], 120000, 'очередь пуста, B завершён');
    const afterAuto = await page.evaluate(() => ({
      userMsgs: document.querySelectorAll('#msgList .msg.user').length,
      text: document.getElementById('msgList').textContent,
    }));
    assert.ok(afterAuto.userMsgs >= 2, 'A и B есть в истории сообщений');
    assert.ok(afterAuto.text.includes(B));

    const D = 'Write 35 short lines numbered 1 to 35 with 4-6 words each. No extra text.';
    await fillPrompt(D);
    await sendFilledPrompt();
    await waitForFn(() => !document.getElementById('btnStop').classList.contains('hidden'), [], 15000, 'D запущен');
    const E = 'Reply with exactly: resumed-after-stop';
    await fillPrompt(E);
    await sendFilledPrompt();
    await waitForFn(() => document.querySelectorAll('#promptQueue .pq-item').length === 1, [], 4000, 'E в очереди');
    await page.click('#btnStop');
    await waitForFn(() => document.getElementById('promptQueue').classList.contains('paused') && Boolean(document.getElementById('queueResumeBtn')), [], 8000, 'очередь на паузе после Стоп');
    await waitForFn(() => document.getElementById('btnStop').classList.contains('hidden'), [], 15000, 'D остановлен');
    await sleep(700);
    const paused = await page.evaluate((eText) => ({
      queueVisible: !document.getElementById('promptQueue').classList.contains('hidden'),
      paused: document.getElementById('promptQueue').classList.contains('paused'),
      resume: Boolean(document.getElementById('queueResumeBtn')),
      text: (document.getElementById('promptQueue')?.textContent || '').includes(eText),
      eSent: (document.getElementById('msgList')?.textContent || '').includes(eText),
    }), E);
    assert.equal(paused.queueVisible, true);
    assert.equal(paused.paused, true);
    assert.equal(paused.resume, true, 'показана кнопка подтверждения «Продолжить»');
    assert.equal(paused.text, true);
    assert.equal(paused.eSent, false, 'E не отправлен, пока очередь на паузе');

    await page.click('#queueResumeBtn');
    await waitForFn((text) => (document.getElementById('msgList')?.textContent || '').includes(text), [E], 120000, 'E отправлен после подтверждения');
    await waitForFn(() => document.getElementById('promptQueue').classList.contains('hidden') && document.getElementById('btnStop').classList.contains('hidden'), [], 120000, 'E завершён, очередь пуста');
    log('   очередь: автоотправка на idle, отмена ×, пауза по Стоп и продолжение работают');
  });

  await test('Скролл и инкрементальный рендер: DOM-узлы, удержание позиции, кнопка «Вниз», возврат прилипания', async () => {
    await waitForFn(() => {
      const el = document.getElementById('messages');
      return el && el.scrollHeight > el.clientHeight + 120;
    }, [], 5000, 'история сообщений прокручиваема');
    await page.evaluate(() => {
      const el = document.getElementById('messages');
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event('scroll'));
    });
    await sleep(280);
    assert.equal(await page.evaluate(() => document.getElementById('scrollDownBtn').classList.contains('visible')), false, 'на низу кнопка «Вниз» скрыта');

    const F = `Read the file ${path.join(PROJECT_DIR, 'hello-ui-test.txt')} and then write a numbered list from 1 to 30, each item one short sentence of 5 to 8 words. No extra text.`;
    await fillPrompt(F);
    await sendFilledPrompt();
    await waitForFn(() => !document.getElementById('btnStop').classList.contains('hidden'), [], 15000, 'F запущен');
    await waitForFn(() => {
      const live = document.getElementById('liveMessage');
      return live && live.querySelector('.part, .md') && document.querySelectorAll('#msgList .msg-row').length > 0;
    }, [], 15000, 'live-сообщение и история присутствуют');
    await page.evaluate(() => {
      window.__histRow = document.querySelector('#msgList .msg-row');
      window.__liveMsg = document.querySelector('#liveMessage .msg');
    });
    await waitForFn(() => {
      const live = document.getElementById('liveMessage');
      return live && live.querySelector('details.part.tool');
    }, [], 20000, 'live tool-блок read');
    const toolState1 = await page.evaluate(() => {
      window.__liveTool = document.querySelector('#liveMessage details.part.tool');
      window.__liveMsg = window.__liveMsg && window.__liveMsg.isConnected ? window.__liveMsg : document.querySelector('#liveMessage .msg');
      return {
        open: window.__liveTool ? window.__liveTool.open : null,
        partId: window.__liveTool ? window.__liveTool.getAttribute('data-part-id') : '',
      };
    });
    assert.equal(toolState1.open, true, 'live tool-блок раскрыт по умолчанию');
    assert.match(toolState1.partId, /^tool:/, 'data-part-id содержит id части инструмента');
    await sleep(450);
    const inc = await page.evaluate(() => {
      const hist = window.__histRow;
      const liveMsg = window.__liveMsg;
      const tool = window.__liveTool;
      return {
        histSame: Boolean(hist && hist.isConnected && hist === document.querySelector('#msgList .msg-row')),
        liveSame: Boolean(liveMsg && liveMsg.isConnected && liveMsg === document.querySelector('#liveMessage .msg')),
        toolSame: Boolean(tool && tool.isConnected && tool.open),
        histAnim: hist ? getComputedStyle(hist).animationName : '',
      };
    });
    assert.equal(inc.histSame, true, 'существующая карточка истории не пересоздаётся');
    assert.equal(inc.liveSame, true, 'live-карточка обновляется инкрементально без пересоздания');
    assert.equal(inc.toolSame, true, 'раскрытый tool-блок не схлопывается при стриминге');
    assert.equal(inc.histAnim, 'none', 'у существующей карточки нет повторной анимации появления');

    const hapticsBefore = await page.evaluate(() => (window.__haptics || []).length);
    await page.evaluate(() => {
      const el = document.getElementById('messages');
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -140, bubbles: true, cancelable: true }));
      el.scrollTop = Math.max(0, el.scrollTop - 160);
      el.dispatchEvent(new Event('scroll'));
    });
    await sleep(450);
    const scrolled = await page.evaluate(() => {
      const el = document.getElementById('messages');
      const btn = document.getElementById('scrollDownBtn');
      const cs = getComputedStyle(btn);
      return {
        top: el.scrollTop,
        dist: el.scrollHeight - el.scrollTop - el.clientHeight,
        visible: btn.classList.contains('visible'),
        opacity: parseFloat(cs.opacity),
        pe: cs.pointerEvents,
        aria: btn.getAttribute('aria-hidden'),
      };
    });
    assert.ok(scrolled.dist > 60, 'чат отдалён от нижнего края: ' + scrolled.dist);
    assert.equal(scrolled.visible, true, 'кнопка «Вниз» показана после ухода вверх');
    await sleep(300);
    assert.ok(scrolled.opacity > 0.85, 'opacity кнопки «Вниз»: ' + scrolled.opacity);
    assert.notEqual(scrolled.pe, 'none');
    assert.equal(scrolled.aria, 'false');
    const topBefore = scrolled.top;
    await sleep(650);
    const topAfter = await page.evaluate(() => document.getElementById('messages').scrollTop);
    assert.ok(Math.abs(topAfter - topBefore) < 40, `автоскролл не должен перетягивать вниз: ${topBefore} -> ${topAfter}`);

    await page.click('#scrollDownBtn');
    let afterBtn;
    for (let i = 0; i < 20; i++) {
      await sleep(150);
      afterBtn = await page.evaluate(() => {
        const el = document.getElementById('messages');
        const btn = document.getElementById('scrollDownBtn');
        return {
          dist: el.scrollHeight - el.scrollTop - el.clientHeight,
          visible: btn.classList.contains('visible'),
          haptics: (window.__haptics || []).length,
        };
      });
      if (afterBtn.dist <= 2) break;
    }
    assert.ok(afterBtn.dist <= 2, 'кнопка «Вниз» прокрутила в самый низ: ' + afterBtn.dist);
    assert.equal(afterBtn.visible, false, 'кнопка «Вниз» скрылась после нажатия');
    assert.ok(afterBtn.haptics > hapticsBefore, 'клик по кнопке «Вниз» даёт haptic-отклик');

    await waitForFn(() => document.getElementById('btnStop').classList.contains('hidden') && document.getElementById('liveMessage').innerHTML.trim() === '', [], 120000, 'F завершён');
    await waitForFn(() => document.querySelectorAll('#msgList details.part.tool').length > 0, [], 5000, 'tool-блок в истории');
    const histTool = await page.evaluate(() => {
      const tools = Array.from(document.querySelectorAll('#msgList details.part.tool'));
      const last = tools[tools.length - 1];
      const hist = window.__histRow;
      return {
        open: last ? last.open : false,
        partId: last ? last.getAttribute('data-part-id') : '',
        histSame: Boolean(hist && hist.isConnected && hist === document.querySelector('#msgList .msg-row')),
      };
    });
    assert.equal(histTool.open, true, 'раскрытый tool-блок остался открытым и в истории (part.id ' + histTool.partId + ')');
    assert.equal(histTool.histSame, true, 'первая карточка истории сохранила DOM-узел после завершения хода');

    await page.evaluate(() => {
      const el = document.getElementById('messages');
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll'));
    });
    await sleep(260);
    assert.equal(await page.evaluate(() => document.getElementById('scrollDownBtn').classList.contains('visible')), true, 'после ручного скролла вверх кнопка видна');
    const G = 'Reply with exactly: pin-send-ok';
    await fillPrompt(G);
    await sendFilledPrompt();
    await sleep(260);
    const afterSend = await page.evaluate(() => {
      const el = document.getElementById('messages');
      const btn = document.getElementById('scrollDownBtn');
      return { visible: btn.classList.contains('visible'), dist: el.scrollHeight - el.scrollTop - el.clientHeight };
    });
    assert.equal(afterSend.visible, false, 'отправка сообщения возвращает прилипание к низу');
    assert.ok(afterSend.dist <= 5, 'после отправки чат внизу: ' + afterSend.dist);
    await waitForFn(() => document.getElementById('btnStop').classList.contains('hidden') && document.getElementById('liveMessage').innerHTML.trim() === '', [], 120000, 'G завершён');
    log('   скролл/инкрементальный рендер: DOM-узлы сохранены, позиция удержана, кнопка «Вниз» работает');
  });

  await test('Прилипание к низу: рост контента удерживает низ без ввода, уход вверх отпускает, кнопка возвращает', async () => {
    await page.evaluate(() => {
      const el = document.getElementById('messages');
      const live = document.getElementById('liveMessage');
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event('scroll'));
      const block = document.createElement('div');
      block.id = '__pinProbe';
      block.style.cssText = 'height:260px;flex:0 0 auto';
      live.appendChild(block);
    });
    await sleep(180);
    const d1 = await page.evaluate(() => { const el = document.getElementById('messages'); return el.scrollHeight - el.scrollTop - el.clientHeight; });
    assert.ok(d1 <= 2, 'после роста контента лента осталась внизу: dist=' + d1);
    await page.evaluate(() => { const b = document.getElementById('__pinProbe'); if (b) b.style.height = '460px'; });
    await sleep(180);
    const d2 = await page.evaluate(() => { const el = document.getElementById('messages'); return el.scrollHeight - el.scrollTop - el.clientHeight; });
    assert.ok(d2 <= 2, 'повторный рост контента без ввода тоже удерживает низ: dist=' + d2);
    await page.evaluate(() => {
      const el = document.getElementById('messages');
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
      el.scrollTop = Math.max(0, el.scrollTop - 240);
      el.dispatchEvent(new Event('scroll'));
    });
    await sleep(180);
    const up = await page.evaluate(() => { const el = document.getElementById('messages'); return { dist: el.scrollHeight - el.scrollTop - el.clientHeight, visible: document.getElementById('scrollDownBtn').classList.contains('visible') }; });
    assert.ok(up.dist > 80, 'уход вверх отдаляет от низа: ' + up.dist);
    assert.equal(up.visible, true, 'кнопка «Вниз» показана после ухода вверх');
    await page.click('#scrollDownBtn');
    await sleep(220);
    const back = await page.evaluate(() => { const el = document.getElementById('messages'); return { dist: el.scrollHeight - el.scrollTop - el.clientHeight, visible: document.getElementById('scrollDownBtn').classList.contains('visible') }; });
    assert.ok(back.dist <= 2, 'кнопка «Вниз» вернула к низу: dist=' + back.dist);
    assert.equal(back.visible, false, 'кнопка «Вниз» скрыта на низу');
    await page.evaluate(() => { const b = document.getElementById('__pinProbe'); if (b) b.remove(); });
    await sleep(120);
  });

  await test('Скролл: очень медленное колесо вверх сразу отпускает прилипание и не возвращает его', async () => {
    // Гарантируем низ и прилипание
    await page.evaluate(() => {
      const el = document.getElementById('messages');
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event('scroll'));
    });
    await sleep(250);
    await page.mouse.move(190, 400);
    for (let i = 0; i < 12; i++) { await page.mouse.wheel({ deltaY: -1 }); await sleep(40); }
    await sleep(220);
    let st = await page.evaluate(() => {
      const el = document.getElementById('messages');
      return { dist: el.scrollHeight - el.scrollTop - el.clientHeight, visible: document.getElementById('scrollDownBtn').classList.contains('visible') };
    });
    assert.ok(st.dist > 3 && st.visible, 'медленное колесо вверх отпустило прилипание: ' + JSON.stringify(st));
    await sleep(350);
    const st2 = await page.evaluate(() => {
      const el = document.getElementById('messages');
      return { dist: el.scrollHeight - el.scrollTop - el.clientHeight, visible: document.getElementById('scrollDownBtn').classList.contains('visible') };
    });
    assert.ok(st2.visible && st2.dist >= st.dist - 1, 'после медленного скролла вверх лента не притягивается обратно: ' + JSON.stringify(st2));
    await page.click('#scrollDownBtn');
    await sleep(240);
    const st3 = await page.evaluate(() => {
      const el = document.getElementById('messages');
      return { dist: el.scrollHeight - el.scrollTop - el.clientHeight, visible: document.getElementById('scrollDownBtn').classList.contains('visible') };
    });
    assert.ok(st3.dist <= 2 && !st3.visible, 'кнопка «Вниз» вернула прилипание: ' + JSON.stringify(st3));
    // Клавиатура: PageUp отпускает, End возвращает
    await page.keyboard.press('PageUp');
    await sleep(200);
    assert.equal(await page.evaluate(() => document.getElementById('scrollDownBtn').classList.contains('visible')), true, 'PageUp отпустил прилипание');
    await page.keyboard.press('End');
    await sleep(220);
    const st4 = await page.evaluate(() => {
      const el = document.getElementById('messages');
      return { dist: el.scrollHeight - el.scrollTop - el.clientHeight, visible: document.getElementById('scrollDownBtn').classList.contains('visible') };
    });
    assert.ok(st4.dist <= 2 && !st4.visible, 'End вернул к низу: ' + JSON.stringify(st4));
  });

  await test('Карточка сессии: свайп вниз сворачивает bottom-sheet', async () => {
    await page.click('#ocSessionInfoBtn');
    await waitForFn(() => {
      const c = document.getElementById('siCard');
      return c && c.getAttribute('data-si-state') === 'ready';
    }, [], 8000, 'карточка открыта для свайпа');
    await sleep(480);
    const swipe = (y1, y2) => page.evaluate((a, b) => {
      const sheet = document.getElementById('modalSheet');
      const make = (type, y) => {
        const touch = new Touch({ identifier: 7, target: sheet, clientX: 190, clientY: y, pageX: 190, pageY: y, radiusX: 5, radiusY: 5, force: 1 });
        const active = type !== 'touchend' && type !== 'touchcancel';
        const ev = new TouchEvent(type, {
          bubbles: true, cancelable: true, composed: true,
          touches: active ? [touch] : [],
          targetTouches: active ? [touch] : [],
          changedTouches: [touch],
        });
        sheet.dispatchEvent(ev);
      };
      make('touchstart', a);
      make('touchmove', (a + b) / 2);
      make('touchmove', b);
      make('touchend', b);
    }, y1, y2);
    await swipe(300, 340);
    await sleep(260);
    assert.equal(await page.evaluate(() => document.getElementById('modalRoot').classList.contains('hidden')), false, 'короткий свайп не закрывает карточку');
    assert.equal(await page.evaluate(() => document.getElementById('modalSheet').style.transform), '', 'transform сброшен после короткого свайпа');
    await swipe(200, 320);
    await sleep(300);
    assert.equal(await page.evaluate(() => document.getElementById('modalRoot').classList.contains('hidden')), true, 'свайп вниз закрывает карточку информации о сессии');
    log('   свайп вниз сворачивает карточку сессии');
  });

  await test('Редактор промпта: рост, внутренний скролл, сохранение выделения, без backdrop-filter', async () => {
    const editor = await page.evaluate(() => {
      const input = document.getElementById('promptInput');
      const composer = document.querySelector('.composer');
      const cs = getComputedStyle(input);
      const compCs = getComputedStyle(composer);
      return {
        tag: input.tagName,
        fontSize: parseFloat(cs.fontSize),
        userSelect: cs.userSelect || cs.webkitUserSelect || '',
        backdrop: compCs.backdropFilter || compCs.webkitBackdropFilter || 'none',
        maxHeight: parseFloat(cs.maxHeight),
        hasMirror: Boolean(document.getElementById('promptMirror')),
      };
    });
    assert.equal(editor.tag, 'TEXTAREA');
    assert.ok(editor.fontSize >= 16, 'font-size >= 16px защищает от зума iOS: ' + editor.fontSize);
    assert.equal(editor.backdrop, 'none', 'у композера отключён backdrop-filter (лаги ввода на iOS)');
    assert.ok(editor.maxHeight >= 200, 'поле ввода умеет расти по высоте: ' + editor.maxHeight);
    assert.equal(editor.hasMirror, true, 'скрытое зеркало для замера высоты создано');
    const longText = Array.from({ length: 60 }, (_, i) => 'Строка ' + (i + 1) + ': длинный текст запроса для проверки скролла и выделения').join('\n');
    await page.evaluate((v) => {
      const el = document.getElementById('promptInput');
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, longText);
    await sleep(200);
    const grown = await page.evaluate(() => {
      const el = document.getElementById('promptInput');
      const cs = getComputedStyle(el);
      return {
        h: el.getBoundingClientRect().height,
        maxH: parseFloat(cs.maxHeight),
        scrollH: el.scrollHeight,
        clientH: el.clientHeight,
        scrollable: el.classList.contains('scrollable'),
        overflowY: cs.overflowY,
      };
    });
    assert.ok(grown.h > 120 && grown.h <= grown.maxH + 1, 'поле выросло до max-height: ' + JSON.stringify(grown));
    assert.equal(grown.scrollable, true, 'включён внутренний скролл длинного текста');
    assert.equal(grown.overflowY, 'auto');
    assert.ok(grown.scrollH > grown.clientH + 50, 'контент выше окна ввода');
    const sel = await page.evaluate(() => {
      const el = document.getElementById('promptInput');
      el.focus();
      el.setSelectionRange(0, el.value.length);
      el.scrollTop = el.scrollHeight;
      const beforeTop = el.scrollTop;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return { beforeTop, len: el.value.length };
    });
    await sleep(200);
    const state = await page.evaluate(() => {
      const el = document.getElementById('promptInput');
      return {
        top: el.scrollTop,
        start: el.selectionStart,
        end: el.selectionEnd,
        len: el.value.length,
        scrollable: el.classList.contains('scrollable'),
      };
    });
    assert.ok(sel.beforeTop > 50, 'поле прокручивается вниз: ' + sel.beforeTop);
    assert.equal(state.start, 0);
    assert.equal(state.end, state.len, 'выделение охватывает весь текст, не обрезается');
    assert.ok(state.top > 50, 'авторазмер не сбрасывает scrollTop: ' + state.top);
    assert.equal(state.scrollable, true, 'скролл сохраняется после события input');
    await page.evaluate(() => {
      const el = document.getElementById('promptInput');
      el.value = '';
      el.scrollTop = 0;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await sleep(200);
    const reset = await page.evaluate(() => {
      const el = document.getElementById('promptInput');
      return { h: el.getBoundingClientRect().height, scrollable: el.classList.contains('scrollable') };
    });
    assert.ok(reset.h <= 50, 'пустое поле снова компактное: ' + reset.h);
    assert.equal(reset.scrollable, false);
    log('   редактор промпта: высота', Math.round(grown.h), 'px, скролл', sel.beforeTop, 'px, выделение сохранено');
  });

  await test('Вложения: кнопка выбора файлов, загрузка, чип, удаление ×, отправка в OpenCode', async () => {
    const attName = `prompt-attach-${TS}.txt`;
    const attPath = path.join(TMP_BASE, attName);
    await fsp.writeFile(attPath, 'ATTACHMENT_SECRET=ui-attach-42\n', 'utf8');
    const attachUi = await page.evaluate(() => ({
      btn: Boolean(document.getElementById('btnAttach')),
      input: Boolean(document.getElementById('promptAttachInput')),
      multiple: Boolean(document.getElementById('promptAttachInput')?.multiple),
      type: document.getElementById('promptAttachInput')?.getAttribute('type'),
      aria: document.getElementById('btnAttach')?.getAttribute('aria-label') || '',
    }));
    assert.equal(attachUi.btn, true, 'кнопка прикрепления файлов есть');
    assert.equal(attachUi.input, true, 'скрытый input[type=file] есть');
    assert.equal(attachUi.multiple, true, 'можно выбрать несколько файлов');
    assert.equal(attachUi.type, 'file');
    assert.match(attachUi.aria, /Прикрепить файлы/);
    await (await page.$('#promptAttachInput')).uploadFile(attPath);
    await waitForFn(() => {
      const chips = document.querySelectorAll('#promptAttachments .attach-chip');
      return chips.length === 1 && !chips[0].classList.contains('uploading') && /Б$/.test((chips[0].querySelector('.attach-meta')?.textContent || '').trim());
    }, [], 8000, 'вложение загружено на мост');
    const chip = await page.evaluate(() => {
      const host = document.getElementById('promptAttachments');
      const el = host.querySelector('.attach-chip');
      return {
        hidden: host.classList.contains('hidden'),
        name: (el.querySelector('.attach-name')?.textContent || '').trim(),
        meta: (el.querySelector('.attach-meta')?.textContent || '').trim(),
        remove: (el.querySelector('.attach-remove')?.textContent || '').trim(),
        sendHidden: document.getElementById('btnSend').classList.contains('send-hidden'),
        sendDisabled: document.getElementById('btnSend').disabled,
      };
    });
    assert.equal(chip.hidden, false, 'плашка вложений показана');
    assert.equal(chip.name, attName);
    assert.match(chip.meta, /Б$/);
    assert.equal(chip.remove, '×');
    assert.equal(chip.sendHidden, false, 'при вложении кнопка отправки видна даже с пустым полем');
    assert.equal(chip.sendDisabled, false);
    await page.evaluate(() => document.querySelector('#promptAttachments .attach-remove').click());
    await waitForFn(() => document.getElementById('promptAttachments').classList.contains('hidden') && document.getElementById('btnSend').classList.contains('send-hidden'), [], 3000, 'вложение удалено кнопкой ×');
    await (await page.$('#promptAttachInput')).uploadFile(attPath);
    await waitForFn(() => {
      const chips = document.querySelectorAll('#promptAttachments .attach-chip');
      return chips.length === 1 && !chips[0].classList.contains('uploading');
    }, [], 8000, 'повторная загрузка вложения');
    const promptText = 'Read the attached file and reply with the value of ATTACHMENT_SECRET only.';
    await fillPrompt(promptText);
    await sendFilledPrompt();
    await waitForFn(() => document.getElementById('promptAttachments').classList.contains('hidden') && document.getElementById('promptInput').value === '', [], 5000, 'композер очищен после отправки вложения');
    await waitForFn((name) => {
      const names = Array.from(document.querySelectorAll('#msgList .msg.user .msg-file .msg-file-name')).map((el) => (el.textContent || '').trim());
      return names.includes(name);
    }, [attName], 20000, 'вложение отображается в сообщении пользователя');
    await waitForFn(() => document.getElementById('btnStop').classList.contains('hidden') && document.getElementById('liveMessage').innerHTML.trim() === '', [], 120000, 'ход с вложением завершён');
    const after = await page.evaluate((name) => {
      const userMsgs = Array.from(document.querySelectorAll('#msgList .msg.user'));
      const withFile = userMsgs.find((m) => Array.from(m.querySelectorAll('.msg-file-name')).some((e) => (e.textContent || '').trim() === name));
      return {
        found: Boolean(withFile),
        files: withFile ? Array.from(withFile.querySelectorAll('.msg-file .msg-file-name')).map((e) => e.textContent.trim()) : [],
        composerHidden: document.getElementById('promptAttachments').classList.contains('hidden'),
        msgText: document.getElementById('msgList').textContent.slice(-600),
      };
    }, attName);
    assert.equal(after.found, true, 'сообщение с вложением сохранилось в истории');
    assert.ok(after.files.includes(attName), 'имя файла в карточке вложения: ' + JSON.stringify(after.files));
    assert.equal(after.composerHidden, true);
    await fsp.rm(attPath, { force: true }).catch(() => {});
    log('   вложения: кнопка, загрузка, удаление ×, отправка и отображение в истории работают');
  });

  await test('Question (форма OpenCode): карточка вопроса, выбор варианта/свой ответ, отправка и продолжение хода', async () => {
    const Q = 'Call the question tool exactly once with one question: header "UI form check", question "Pick answer", options "Alpha" and "Beta" (with short descriptions). After the tool returns the answer, reply with exactly: ui-question-ok. Do nothing else.';
    await fillPrompt(Q);
    await sendFilledPrompt();
    await waitForFn(() => {
      const host = document.getElementById('formHost');
      const card = host && host.querySelector('.form-card');
      return card && host.querySelectorAll('[data-form-option]').length >= 2;
    }, [], 90000, 'карточка вопроса появилась в formHost');
    const initial = await page.evaluate(() => {
      const host = document.getElementById('formHost');
      const card = host.querySelector('.form-card');
      const submit = card.querySelector('[data-form-submit]');
      return {
        hidden: host.classList.contains('hidden'),
        head: (card.querySelector('.form-head')?.textContent || '').trim(),
        fieldTitle: (card.querySelector('.form-field-title')?.textContent || '').trim(),
        fieldDesc: (card.querySelector('.form-field-desc')?.textContent || '').trim(),
        options: Array.from(card.querySelectorAll('[data-form-option] .form-option-label')).map((e) => (e.textContent || '').trim()),
        custom: Boolean(card.querySelector('[data-form-custom]')),
        submitDisabled: submit ? submit.disabled : null,
      };
    });
    assert.equal(initial.hidden, false, 'форма видна');
    assert.match(initial.head, /Вопрос от OpenCode/);
    assert.equal(initial.fieldTitle, 'UI form check');
    assert.equal(initial.fieldDesc, 'Pick answer');
    assert.ok(initial.options.includes('Alpha') && initial.options.includes('Beta'), 'варианты ответа: ' + JSON.stringify(initial.options));
    assert.equal(initial.custom, true, 'есть поле своего ответа');
    assert.equal(initial.submitDisabled, true, 'кнопка «Ответить» заблокирована до выбора');
    // Клик по варианту выбирает его и разблокирует Ответить
    await clickButton('#formHost [data-form-option]', 'Alpha');
    await waitForFn(() => {
      const btn = document.querySelector('#formHost [data-form-submit]');
      return btn && !btn.disabled && document.querySelector('#formHost [data-form-option].selected');
    }, [], 3000, 'вариант выбран, кнопка активна');
    const sel = await page.evaluate(() => ({
      selected: Array.from(document.querySelectorAll('#formHost .form-option.selected .form-option-label')).map((e) => e.textContent.trim()),
      aria: document.querySelector('#formHost .form-option.selected')?.getAttribute('aria-checked'),
    }));
    assert.deepEqual(sel.selected, ['Alpha']);
    assert.equal(sel.aria, 'true');
    // Свой ответ: ввод текста снимает выбор варианта и тоже даёт валидный ответ
    await page.type('#formHost [data-form-custom]', 'Gamma');
    await waitForFn(() => !document.querySelector('#formHost .form-option.selected'), [], 3000, 'свой ответ снял выбор варианта');
    const beforeReply = await page.evaluate(() => ({ disabled: document.querySelector('#formHost [data-form-submit]').disabled }));
    assert.equal(beforeReply.disabled, false);
    await page.click('#formHost [data-form-submit]');
    await waitForFn(() => {
      const host = document.getElementById('formHost');
      return host.classList.contains('hidden') && !host.querySelector('.form-card');
    }, [], 8000, 'форма исчезла после ответа');
    await waitForFn(() => document.getElementById('btnStop').classList.contains('hidden') && Array.from(document.querySelectorAll('#msgList .msg.assistant .md')).some((el) => (el.textContent || '').includes('ui-question-ok')), [], 120000, 'ход продолжился после ответа на вопрос');
    log('   question: карточка, варианты, свой ответ, ответ и продолжение хода работают');
  });

  await test('Ответ: уровень размышлений, tok/s, копирование; выбор папки проекта с созданием папки', async () => {
    await waitForFn(() => document.querySelectorAll('#msgList .msg.assistant').length >= 1, [], 5000, 'есть ответы ассистента');
    const meta = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#msgList .msg.assistant'));
      const last = rows[rows.length - 1];
      const foot = last ? last.querySelector('.msg-foot') : null;
      return {
        foot: (foot?.textContent || '').trim(),
        hasCopy: Boolean(foot?.querySelector('.msg-copy')),
      };
    });
    assert.match(meta.foot, /Размышления:/, 'футер показывает уровень размышлений: ' + meta.foot);
    assert.match(meta.foot, /tok\/s/, 'футер показывает токены в секунду: ' + meta.foot);
    assert.equal(meta.hasCopy, true, 'есть кнопка копирования ответа');
    await page.evaluate(() => {
      window.__metaCopied = null;
      try {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__metaCopied = t; } }, configurable: true });
      } catch (e) {}
    });
    const clicked = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#msgList .msg.assistant'));
      const last = rows[rows.length - 1];
      const btn = last ? last.querySelector('.msg-copy') : null;
      const text = last ? Array.from(last.querySelectorAll('.md')).map((el) => el.textContent || '').join('\n\n').trim() : '';
      if (!btn) return { ok: false, text };
      btn.click();
      return { ok: true, text };
    });
    assert.equal(clicked.ok, true, 'кнопка копирования нажата');
    assert.ok(clicked.text.length > 0, 'у последнего ответа есть текст');
    await waitForFn(() => Boolean(window.__metaCopied), [], 3000, 'текст ответа скопирован');
    const copied = await page.evaluate(() => window.__metaCopied);
    assert.equal(String(copied || '').trim(), clicked.text, 'скопирован текст выбранного ответа');

    // Выбор папки проекта: создаём новую папку в выбранном каталоге через тот же файловый API, что и «Файлы ПК»
    await page.click('#ocMenuBtn');
    await waitForFn(() => document.getElementById('drawer').getAttribute('aria-hidden') === 'false', [], 3000, 'drawer открыт');
    await sleep(520);
    await page.evaluate(() => document.getElementById('btnNewProjectFolder').click());
    await waitForFn(() => Boolean(document.getElementById('fpList')) && document.getElementById('fpPath').textContent.length > 0, [], 5000, 'пикер папки открыт');
    const newName = `ui-new-${TS}`;
    await page.type('#fpNewName', newName);
    await page.click('#fpCreate');
    await waitForFn((n) => (document.getElementById('fpPath')?.textContent || '').endsWith(n), [newName], 5000, 'новая папка создана и открыта');
    const createdPath = await page.$eval('#fpPath', (el) => el.textContent);
    assert.ok(fs.existsSync(createdPath), 'папка реально создана на диске: ' + createdPath);
    await page.click('#fpCancel');
    await waitForFn(() => document.getElementById('modalRoot').classList.contains('hidden'), [], 3000, 'пикер закрыт');
    await sleep(300);
    await page.click('#drawerCloseBtn');
    await waitForFn(() => !document.getElementById('drawer').classList.contains('open'), [], 3000, 'drawer закрыт');
    await fetch(BASE + '/api/fs/delete', { method: 'POST', headers: { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: createdPath, confirm: true }) });
    log('   ответ: метаданные/копирование и пикер папки проекта работают');
  });

  await test('Нет ошибок в консоли браузера (pageerror/console.error)', async () => {
    assert.deepEqual(consoleErrors, [], 'Ошибки в консоли: ' + consoleErrors.join(' | '));
  });
} catch (err) {
  failures.push({ name: 'НЕОБРАБОТАННАЯ ОШИБКА', err });
  console.error('FATAL:', err?.stack || err);
} finally {
  try { if (browser) await browser.close(); } catch {}
  try { if (bridgeProc) bridgeProc.kill(); } catch {}
  await sleep(300);
  if (failures.length) {
    try { console.error('--- isolated bridge.log (tail) ---\n' + fs.readFileSync(path.join(ISOLATED, 'bridge.log'), 'utf8').split('\n').slice(-30).join('\n')); } catch {}
  }
  // Удаляем тестовые сессии из OpenCode
  try {
    const svc = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.local', 'state', 'opencode', 'service.json'), 'utf8'));
    const auth = 'Basic ' + Buffer.from('opencode:' + svc.password).toString('base64');
    const list = await (await fetch(svc.url + '/api/session?limit=50&order=desc&directory=' + encodeURIComponent(PROJECT_DIR), { headers: { Authorization: auth } })).json();
    for (const s of list.data || []) {
      if (testSessionIds.includes(s.id) || /^(WebApp |Telegram )/.test(s.title || '') && /ui-secret/.test(JSON.stringify(s)) ) {
        // удаляем только созданные этим тестом
      }
    }
    for (const sid of testSessionIds) {
      try { await fetch(svc.url + '/api/session/' + sid, { method: 'DELETE', headers: { Authorization: auth } }); } catch {}
    }
  } catch (e) { console.error('cleanup sessions error', e.message); }
  // Чистим временные файлы
  try { await fsp.rm(FS_TEST_DIR, { recursive: true, force: true }); } catch {}
  try { await fsp.rm(path.join(PROJECT_DIR, 'hello-ui-test.txt'), { force: true }); } catch {}
  try { await fsp.rm(path.join(PROJECT_DIR, SECRET_NAME), { force: true }); } catch {}
  try { await fsp.rm(EDIT_FILE, { force: true }); } catch {}
  try { fs.unlinkSync(path.join(ISOLATED, 'node_modules')); } catch (e) { try { fs.rmdirSync(path.join(ISOLATED, 'node_modules')); } catch {} }
  try { await fsp.rm(TMP_BASE, { recursive: true, force: true }); } catch {}
  console.log(`\nИтог UI-тестов: ${passed} успешно, ${failures.length} ошибок`);
  for (const f of failures) console.error(`\nFAILED: ${f.name}\n${f.err?.stack || f.err}`);
  process.exit(failures.length ? 1 : 0);
}

function documentReadyWithPong(text) {
  return /pong/.test(text || '');
}

// ---------- Вспомогательные функции (hoisted) ----------
async function clickRowByName(name) {
  const ok = await page.evaluate((n) => {
    const row = Array.from(document.querySelectorAll('#fsList .fs-row')).find((r) => (r.querySelector('.fs-name')?.textContent || '').trim() === n);
    if (!row) return false;
    row.click();
    return true;
  }, name);
  if (!ok) throw new Error('Не найдена строка файла: ' + name);
  await sleep(150);
}
async function openMoreForRow(name) {
  const ok = await page.evaluate((n) => {
    const row = Array.from(document.querySelectorAll('#fsList .fs-row')).find((r) => (r.querySelector('.fs-name')?.textContent || '').trim() === n);
    if (!row) return false;
    const btn = row.querySelector('[data-more]');
    if (!btn) return false;
    btn.click();
    return true;
  }, name);
  if (!ok) throw new Error('Не найдена кнопка действий для: ' + name);
  await sleep(200);
}
async function fillPrompt(text) {
  await page.evaluate((v) => {
    const el = document.getElementById('promptInput');
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, text);
}
async function sendFilledPrompt() {
  await page.evaluate(() => document.getElementById('btnSend').click());
  await sleep(90);
}
async function clickQuickKey(label) {
  const ok = await page.evaluate((lbl) => {
    const btn = Array.from(document.querySelectorAll('#edQuickBar .qkey')).find((b) => b.textContent === lbl);
    if (!btn) return false;
    btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    btn.click();
    return true;
  }, label);
  if (!ok) throw new Error('Не найдена быстрая клавиша: ' + label);
  await sleep(90);
}
async function editorValue() {
  return page.evaluate(() => {
    const lines = Array.from(document.querySelectorAll('.cm-content .cm-line')).map((l) => l.textContent);
    return lines.join('\n');
  });
}
