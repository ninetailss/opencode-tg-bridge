// Автономные тесты моста: форматирование, файловые операции, WebApp API и авторизация.
// Запуск: npm test (из каталога tg-bridge). Не требует запущенного OpenCode/Telegram.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const TEST_ROOT = path.join(os.tmpdir(), `tg-bridge-tests-${Date.now()}`);
process.env.TG_BRIDGE_BACKUPS_DIR = path.join(TEST_ROOT, 'backups');
process.env.TG_BRIDGE_QUIET = '1';

const fmt = await import('../src/formatting.js');
const files = await import('../src/files.js');
const { Store } = await import('../src/store.js');
const { validateTelegramInitData, createWebApp, normalizeTokenCounts, describeModelForSession } = await import('../src/webapp.js');
const { EventHub } = await import('../src/event-hub.js');

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.log(`  ✗ ${name}\n    ${err?.stack || err}`);
  }
}
function makeInitData(token, user, authDate = Math.floor(Date.now() / 1000)) {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDate));
  params.set('query_id', 'AAHdF6IQAAAAAN0XohDhrOrc');
  params.set('user', JSON.stringify(user));
  const pairs = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort();
  const dcs = pairs.join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

await fsp.mkdir(TEST_ROOT, { recursive: true });
console.log(`TEST_ROOT: ${TEST_ROOT}`);

// ---------------------------------------------------------------------------
console.log('\n[formatting]');
await test('humanSize', () => {
  assert.equal(fmt.humanSize(0), '0 Б');
  assert.equal(fmt.humanSize(512), '512 Б');
  assert.equal(fmt.humanSize(1024), '1.00 КБ');
  assert.equal(fmt.humanSize(1536), '1.50 КБ');
  assert.equal(fmt.humanSize(10 * 1024 * 1024), '10.0 МБ');
  assert.equal(fmt.humanSize(150 * 1024 * 1024), '150 МБ');
  assert.equal(fmt.humanSize(-1), '?');
});
await test('splitMessage: короткий текст не режется', () => {
  assert.deepEqual(fmt.splitMessage('привет', 4000), ['привет']);
  assert.deepEqual(fmt.splitMessage('', 4000), []);
});
await test('splitMessage: длинный текст сохраняет содержимое и лимит', () => {
  const text = Array.from({ length: 400 }, (_, i) => `Строка номер ${i}: ${'x'.repeat(30)}`).join('\n');
  const chunks = fmt.splitMessage(text, 4000);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(c.length <= 4000, `chunk length ${c.length}`);
  assert.equal(chunks.join(''), text);
  const hard = 'a'.repeat(9500);
  const chunks2 = fmt.splitMessage(hard, 4000);
  assert.equal(chunks2.join(''), hard);
  for (const c of chunks2) assert.ok(c.length <= 4000);
});
await test('splitMessage: не разрывает суррогатные пары (эмодзи)', () => {
  const text = '😀'.repeat(3000); // 6000 UTF-16 единиц
  const chunks = fmt.splitMessage(text, 4000);
  for (const c of chunks) {
    assert.ok(c.length <= 4000);
    assert.ok(!/[\uD800-\uDBFF]$/.test(c), 'chunk must not end with high surrogate');
    assert.ok(!/^[\uDC00-\uDFFF]/.test(c), 'chunk must not start with low surrogate');
  }
  assert.equal(chunks.join(''), text);
});
await test('splitMessage: режет по переводу строки, если возможно', () => {
  const text = 'A'.repeat(2000) + '\n' + 'B'.repeat(2500);
  const chunks = fmt.splitMessage(text, 4000);
  assert.equal(chunks.length, 2);
  assert.ok(chunks[0].endsWith('\n'));
  assert.equal(chunks.join(''), text);
});
await test('plainFromMarkdown: чистит разметку ответа модели для Telegram', () => {
  const md = [
    '## Проверка `bot.js`',
    '',
    '**Важно**: _готово_ и ~~старое~~, [ссылка](https://example.com).',
    '',
    '- пункт 1',
    '- [x] сделано',
    '',
    '| Приоритет | Проблема | Статус |',
    '| --- | --- | --- |',
    '| Важно | `passiveTexts` не работал | Исправлено |',
    '',
    '```js',
    'const x = a ** b; // ## не трогаем',
    '```',
  ].join('\n');
  const plain = fmt.plainFromMarkdown(md);
  assert.ok(!/^#{1,6}\s/m.test(plain), 'нет заголовков: ' + plain);
  const nonCodeLines = plain.split('\n').filter((l) => !l.includes('const x ='));
  assert.ok(!nonCodeLines.some((l) => /\*\*|__|`/.test(l)), 'нет маркеров вне кода: ' + plain);
  assert.ok(plain.includes('Проверка bot.js'));
  assert.ok(plain.includes('Важно') && plain.includes('passiveTexts не работал'));
  assert.ok(plain.includes('• Важно') && plain.includes('Статус: Исправлено'), 'таблица преобразована: ' + plain);
  assert.ok(plain.includes('const x = a ** b; // ## не трогаем'), 'код сохранён как есть');
  assert.ok(plain.includes('✓ сделано'), 'чекбокс');
  assert.ok(plain.includes('ссылка (https://example.com)'));
  assert.equal(fmt.plainFromMarkdown(''), '');
});

// ---------------------------------------------------------------------------
console.log('\n[files]');
await test('getDrives возвращает диски', async () => {
  const drives = await files.getDrives();
  assert.ok(Array.isArray(drives) && drives.length >= 1);
  if (process.platform === 'win32') assert.ok(drives.some((d) => /^[A-Z]:\\$/.test(d.path)));
});
await test('detectText: utf8 / binary / utf16 / empty', () => {
  assert.deepEqual(files.detectText(Buffer.from('привет мир')), { isText: true, text: 'привет мир' });
  assert.equal(files.detectText(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01])).isText, false);
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello', 'utf16le')]);
  const d = files.detectText(utf16);
  assert.equal(d.isText, true);
  assert.equal(d.text, 'hello');
  assert.deepEqual(files.detectText(Buffer.alloc(0)), { isText: true, text: '' });
  assert.equal(files.detectText(Buffer.from([0xc3, 0x28, 0xff])).isText, false);
});
await test('sanitizeFileName убирает опасные символы и пути', () => {
  assert.equal(files.sanitizeFileName('../../etc/passwd'), 'passwd');
  assert.equal(files.sanitizeFileName('a<b>c:d|e?.txt'), 'a_b_c_d_e_.txt');
  assert.ok(files.sanitizeFileName('..') !== '..');
});

const work = path.join(TEST_ROOT, 'work');
await fsp.mkdir(work, { recursive: true });

await test('writeFileSafe: создание нового файла с папками', async () => {
  const target = path.join(work, 'new', 'sub', 'note.txt');
  const res = await files.writeFileSafe(target, 'первая строка');
  assert.equal(res.created, true);
  assert.equal(res.backupPath, null);
  assert.equal(await fsp.readFile(target, 'utf8'), 'первая строка');
});
await test('writeFileSafe: перезапись создаёт резервную копию с датой/временем', async () => {
  const target = path.join(work, 'new', 'sub', 'note.txt');
  const res = await files.writeFileSafe(target, 'вторая строка');
  assert.equal(res.created, false);
  assert.ok(res.backupPath && fs.existsSync(res.backupPath));
  assert.match(path.basename(res.backupPath), /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3}_note\.txt/);
  assert.equal(await fsp.readFile(res.backupPath, 'utf8'), 'первая строка');
  assert.equal(await fsp.readFile(target, 'utf8'), 'вторая строка');
});
await test('writeFileSafe append: добавляет с новой строки и делает backup', async () => {
  const target = path.join(work, 'AGENTS.md');
  await files.writeFileSafe(target, '# Правила');
  const r1 = await files.writeFileSafe(target, 'Правило 1', { append: true });
  assert.equal(r1.created, false);
  assert.ok(r1.backupPath);
  assert.equal(await fsp.readFile(target, 'utf8'), '# Правила\nПравило 1\n');
  const r2 = await files.writeFileSafe(target, 'Правило 2\n', { append: true });
  assert.equal(await fsp.readFile(target, 'utf8'), '# Правила\nПравило 1\nПравило 2\n');
  assert.equal(r2.backupPath !== r1.backupPath, true);
  const r3 = await files.writeFileSafe(target, 'Правило 3', { append: true });
  assert.equal(await fsp.readFile(target, 'utf8'), '# Правила\nПравило 1\nПравило 2\nПравило 3\n');
  const created = path.join(work, 'brand-new.txt');
  const r4 = await files.writeFileSafe(created, 'старт', { append: true });
  assert.equal(r4.created, true);
  assert.equal(await fsp.readFile(created, 'utf8'), 'старт\n');
});
await test('writeFileSafe: нельзя записать поверх папки', async () => {
  const dir = path.join(work, 'somedir');
  await fsp.mkdir(dir, { recursive: true });
  await assert.rejects(() => files.writeFileSafe(dir, 'x'), /папка/i);
});
await test('readForTelegram: короткий текст, длинный текст, бинарник', async () => {
  const short = path.join(work, 'short.txt');
  await fsp.writeFile(short, 'короткий текст');
  let r = await files.readForTelegram(short);
  assert.equal(r.kind, 'text');
  assert.equal(r.text, 'короткий текст');

  const long = path.join(work, 'long.txt');
  const longText = 'абвгд '.repeat(1500); // 9000 символов
  await fsp.writeFile(long, longText);
  r = await files.readForTelegram(long);
  assert.equal(r.kind, 'document');
  assert.equal(r.filename, 'long.txt');
  assert.equal(r.isText, true);

  const bin = path.join(work, 'data.bin');
  await fsp.writeFile(bin, Buffer.from([0, 1, 2, 3, 255, 0, 4]));
  r = await files.readForTelegram(bin);
  assert.equal(r.kind, 'document');
  assert.equal(r.filename, 'data.bin');
  assert.equal(r.isText, false);
});
await test('listDirectory: папки выше файлов, сортировка', async () => {
  const d = path.join(work, 'listing');
  await fsp.mkdir(path.join(d, 'b_dir'), { recursive: true });
  await fsp.mkdir(path.join(d, 'a_dir'), { recursive: true });
  await fsp.writeFile(path.join(d, 'b.txt'), 'b');
  await fsp.writeFile(path.join(d, 'a.txt'), 'a');
  const list = await files.listDirectory(d);
  assert.deepEqual(list.map((e) => e.name), ['a_dir', 'b_dir', 'a.txt', 'b.txt']);
  assert.deepEqual(list.map((e) => e.isDir), [true, true, false, false]);
});
await test('mkdirSafe', async () => {
  const p = path.join(work, 'mkdirs', 'a', 'b');
  const r1 = await files.mkdirSafe(p);
  assert.equal(r1.created, true);
  const r2 = await files.mkdirSafe(p);
  assert.equal(r2.created, false);
  const f = path.join(work, 'afile.txt');
  await fsp.writeFile(f, 'x');
  await assert.rejects(() => files.mkdirSafe(f), /файл/i);
});
await test('copyPath: файл, в папку, перезапись с backup, папка', async () => {
  const src = path.join(work, 'cp-src.txt');
  await fsp.writeFile(src, 'source');
  const dst = path.join(work, 'cp-dst.txt');
  let r = await files.copyPath(src, dst);
  assert.equal(r.backupPath, null);
  assert.equal(await fsp.readFile(dst, 'utf8'), 'source');

  // в существующую папку
  const into = path.join(work, 'cp-into');
  await fsp.mkdir(into, { recursive: true });
  r = await files.copyPath(src, into);
  assert.equal(r.to, path.join(into, 'cp-src.txt'));
  assert.equal(await fsp.readFile(r.to, 'utf8'), 'source');

  // перезапись существующего файла → backup
  await fsp.writeFile(dst, 'old content');
  r = await files.copyPath(src, dst);
  assert.ok(r.backupPath);
  assert.equal(await fsp.readFile(r.backupPath, 'utf8'), 'old content');
  assert.equal(await fsp.readFile(dst, 'utf8'), 'source');

  // папка рекурсивно
  const srcdir = path.join(work, 'cp-dir');
  await fsp.mkdir(path.join(srcdir, 'nested'), { recursive: true });
  await fsp.writeFile(path.join(srcdir, 'nested', 'f.txt'), 'nested');
  const dstdir = path.join(work, 'cp-dir-copy');
  r = await files.copyPath(srcdir, dstdir);
  assert.equal(await fsp.readFile(path.join(dstdir, 'nested', 'f.txt'), 'utf8'), 'nested');

  // нельзя копировать папку внутрь себя
  await assert.rejects(() => files.copyPath(srcdir, path.join(srcdir, 'inside')), /самой себя/i);
});
await test('movePath: переименование, в папку, перезапись с backup, папка', async () => {
  const src = path.join(work, 'mv-src.txt');
  await fsp.writeFile(src, 'move me');
  const dst = path.join(work, 'mv-dst.txt');
  let r = await files.movePath(src, dst);
  assert.equal(fs.existsSync(src), false);
  assert.equal(await fsp.readFile(dst, 'utf8'), 'move me');
  assert.equal(r.backupPath, null);

  const into = path.join(work, 'mv-into');
  await fsp.mkdir(into, { recursive: true });
  r = await files.movePath(dst, into);
  assert.equal(r.to, path.join(into, 'mv-dst.txt'));
  assert.equal(fs.existsSync(r.to), true);

  // перезапись существующего файла
  const src2 = path.join(work, 'mv-src2.txt');
  await fsp.writeFile(src2, 'new');
  const dst2 = path.join(work, 'mv-target.txt');
  await fsp.writeFile(dst2, 'old');
  r = await files.movePath(src2, dst2);
  assert.ok(r.backupPath);
  assert.equal(await fsp.readFile(r.backupPath, 'utf8'), 'old');
  assert.equal(await fsp.readFile(dst2, 'utf8'), 'new');

  // папка
  const dirA = path.join(work, 'mv-dir-a');
  await fsp.mkdir(dirA, { recursive: true });
  await fsp.writeFile(path.join(dirA, 'x.txt'), 'x');
  const dirB = path.join(work, 'mv-dir-b');
  await files.movePath(dirA, dirB);
  assert.equal(fs.existsSync(dirA), false);
  assert.equal(await fsp.readFile(path.join(dirB, 'x.txt'), 'utf8'), 'x');
  await assert.rejects(() => files.movePath(dirB, path.join(dirB, 'sub')), /самой себя/i);
  await assert.rejects(() => files.movePath(dirB, dirB), /совпадают/i);
});
await test('deletePath: файл и папка удаляются только с резервной копией', async () => {
  const f = path.join(work, 'del-me.txt');
  await fsp.writeFile(f, 'важные данные');
  const preview = await files.previewDelete(f);
  assert.equal(preview.isDir, false);
  assert.equal(preview.bytes, Buffer.byteLength('важные данные'));
  const r = await files.deletePath(f);
  assert.equal(fs.existsSync(f), false);
  assert.ok(r.backupPath && fs.existsSync(r.backupPath));
  assert.equal(await fsp.readFile(r.backupPath, 'utf8'), 'важные данные');
  assert.match(path.basename(r.backupPath), /_del-me\.txt_deleted$/);

  const d = path.join(work, 'del-dir');
  await fsp.mkdir(path.join(d, 'sub'), { recursive: true });
  await fsp.writeFile(path.join(d, 'a.txt'), 'A');
  await fsp.writeFile(path.join(d, 'sub', 'b.txt'), 'B');
  const rd = await files.deletePath(d);
  assert.equal(fs.existsSync(d), false);
  assert.equal(rd.type, 'dir');
  assert.equal(rd.files, 2);
  assert.equal(await fsp.readFile(path.join(rd.backupPath, 'sub', 'b.txt'), 'utf8'), 'B');
});
await test('pruneBackups ограничивает количество копий', async () => {
  const backupsDir = process.env.TG_BRIDGE_BACKUPS_DIR;
  const before = (await fsp.readdir(backupsDir)).length;
  assert.ok(before > 3);
  const removed = await files.pruneBackups(2);
  assert.ok(removed > 0);
  const after = await fsp.readdir(backupsDir);
  assert.equal(after.length, 2);
});

// ---------------------------------------------------------------------------
console.log('\n[webapp]');

const TOKEN = '123456:TEST_TOKEN_FOR_TESTS';
const ACCESS_KEY = '0123456789abcdef0123456789abcdef';
const ALLOWED = 424242;
process.env.TELEGRAM_BOT_TOKEN = TOKEN;
process.env.ALLOWED_USER_ID = String(ALLOWED);
process.env.WEBAPP_ACCESS_KEY = ACCESS_KEY;
process.env.WEBAPP_PORT = '0';
process.env.WEBAPP_PUBLIC_URL = '';
process.env.OPENCODE_URL = 'http://127.0.0.1:4096';

await test('validateTelegramInitData: валидный/невалидный/чужой пользователь', () => {
  const good = makeInitData(TOKEN, { id: ALLOWED, first_name: 'Test' });
  const user = validateTelegramInitData(good, TOKEN, ALLOWED);
  assert.equal(user.id, ALLOWED);
  assert.equal(validateTelegramInitData(good, TOKEN, 777), null);
  assert.equal(validateTelegramInitData(good, 'другой:токен', ALLOWED), null);
  const tampered = good.replace('Test', 'Hacker');
  assert.equal(validateTelegramInitData(tampered, TOKEN, ALLOWED), null);
  const old = makeInitData(TOKEN, { id: ALLOWED }, Math.floor(Date.now() / 1000) - 3 * 86400);
  assert.equal(validateTelegramInitData(old, TOKEN, ALLOWED), null);
  assert.equal(validateTelegramInitData('', TOKEN, ALLOWED), null);
});

const statePath = path.join(TEST_ROOT, 'state.json');
const store = new Store(statePath);
const calls = { prompt: [], createSession: [], restart: 0, agent: [], model: [], permission: [], form: [] };
const hub = new EventHub();
const stubSession = {
  id: 'ses_test',
  title: 'Тестовая сессия',
  agent: 'build',
  model: { providerID: 'prov', id: 'm1', variant: 'high' },
  cost: 0.05,
  tokens: { input: 2000, output: 400, reasoning: 100, cache: { read: 9000, write: 200 } },
  time: { created: 100, updated: 200 },
  location: { directory: work },
};
const stubOc = {
  async resolve() {
    return { url: 'http://127.0.0.1:12345', version: '2.5.1', source: 'test', info: { version: '2.5.1' } };
  },
  async listProjects() {
    return [{ id: 'p1', canonical: work, time: { created: 1, updated: 2, active: 3 } }];
  },
  async resolveLocation(dir) {
    return { directory: dir || work, project: { id: 'p1', canonical: dir || work, directory: dir || work } };
  },
  async listSessions() {
    return { items: [{ ...stubSession, time: { created: 1, updated: 2 } }], cursor: null };
  },
  async getSession(id) {
    return { ...stubSession, id };
  },
  async listActiveSessions() {
    return {};
  },
  async listMessages() {
    return {
      // API вызывается с order=desc → новые сообщения первыми; отдаём в хронологическом порядке
      items: [
        { id: 'm3', type: 'idle', time: { created: 12 }, outcome: 'succeeded' },
        { id: 'm2', type: 'assistant', time: { created: 11 }, model: { providerID: 'prov', id: 'm1', variant: 'high' }, cost: 0.012, tokens: { input: 1000, output: 200, reasoning: 50, cache: { read: 5000, write: 100 } }, content: [
          { type: 'text', text: 'ответ' },
          { type: 'reasoning', text: 'размышление модели' },
          { type: 'tool', id: 'call_1', name: 'read', state: { status: 'completed', input: { path: 'a' }, content: [{ type: 'text', text: 'file' }] } },
          { type: 'tool', id: 'call_2', name: 'edit', state: { status: 'completed', input: { path: 'a' }, content: [{ type: 'text', text: 'Edited a' }], metadata: { files: [{ file: 'a', patch: '--- a\n+++ b\n@@ -1 +1 @@\n-old line\n+new line\n', status: 'modified', additions: 1, deletions: 1 }] } } },
          { type: 'text', text: 'готово' },
        ] },
        { id: 'm1', type: 'user', time: { created: 10 }, text: 'привет', files: [{ name: 'note.txt', mime: 'text/plain', data: Buffer.from('hello').toString('base64') }] },
      ],
      cursor: null,
    };
  },
  async createSession(args) {
    calls.createSession.push(args);
    return { ...stubSession, title: args.title || stubSession.title, agent: args.agent || stubSession.agent, model: args.model || stubSession.model };
  },
  async prompt(sid, text, files) {
    const rec = { sid, text };
    if (Array.isArray(files) && files.length) rec.files = files;
    calls.prompt.push(rec);
    if (calls.promptFailNext) {
      calls.promptFailNext = false;
      throw new Error('fake prompt failure');
    }
    return { id: 'msg_1' };
  },
  async interrupt() {
    return { interrupted: true };
  },
  async listAgents() {
    return [
      { id: 'compaction', name: 'Compaction', mode: 'primary', hidden: true },
      { id: 'plan', name: 'Plan', mode: 'primary', hidden: false, description: 'Planning' },
      { id: 'build', name: 'Build', mode: 'primary', hidden: false, description: 'Default' },
      { id: 'explore', name: 'Explore', mode: 'subagent', hidden: false },
    ];
  },
  async listModels() {
    return [
      { id: 'm1', modelID: 'm1', providerID: 'prov', name: 'Model One', type: 'chat', enabled: true, variants: [{ id: 'low', settings: { reasoningEffort: 'low' } }, { id: 'high', settings: { reasoningEffort: 'high' } }], limit: { context: 100000, output: 32000 } },
      { id: 'm2', modelID: 'm2', providerID: 'prov', name: 'Model Two', type: 'chat', enabled: true, variants: [] },
      { id: 'emb', providerID: 'prov', name: 'Embed', type: 'embedding', enabled: true },
      { id: 'off', providerID: 'prov', name: 'Disabled', type: 'chat', enabled: false },
    ];
  },
  async getDefaultModel() {
    return { id: 'm1', providerID: 'prov', name: 'Model One', variants: [{ id: 'low' }, { id: 'high' }] };
  },
  async switchAgent(sid, agent) {
    calls.agent.push({ sid, agent });
  },
  async switchModel(sid, model) {
    calls.model.push({ sid, model });
  },
  async getSessionDiff() {
    return [{ file: 'src/a.js', patch: '@@ -1 +1 @@\n-old\n+new\n', additions: 1, deletions: 1, status: 'modified' }];
  },
  async listPendingPermissions() {
    return [
      { id: 'per_1', sessionID: 'ses_test', action: 'edit', resources: ['a.txt'], save: ['*'] },
      { id: 'per_2', sessionID: 'other', action: 'read', resources: ['b.txt'] },
    ];
  },
  async replyPermission(sid, rid, decision) {
    calls.permission.push({ sid, rid, decision });
  },
  async listForms(sid) {
    calls.form.push({ op: 'list', sid });
    return [
      {
        id: 'frm_1',
        sessionID: sid,
        title: 'Questions',
        metadata: { kind: 'question' },
        fields: [{ key: 'q0', title: 'Выбор', description: 'Продолжить?', type: 'string', options: [{ value: 'Да', label: 'Да' }, { value: 'Нет', label: 'Нет' }], custom: true }],
      },
      { id: '', sessionID: sid, title: 'bad', fields: [] },
    ];
  },
  async replyForm(sid, fid, answer) {
    calls.form.push({ op: 'reply', sid, fid, answer });
  },
  async cancelForm(sid, fid, message) {
    calls.form.push({ op: 'cancel', sid, fid, message });
  },
};
let publicUrlOverride = '';
let tunnelInfoOverride = null;
const app = createWebApp({
  store,
  oc: stubOc,
  restartBridge: async () => { calls.restart++; },
  log: () => {},
  getStartedAt: () => Date.now(),
  events: hub,
  getPublicUrl: () => publicUrlOverride,
  getTunnelInfo: () => tunnelInfoOverride,
});
const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const BASE = `http://127.0.0.1:${server.address().port}`;
async function jfetch(url, opts = {}) {
  const resp = await fetch(BASE + url, { redirect: 'manual', ...opts });
  const text = await resp.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: resp.status, headers: resp.headers, json, text };
}

await test('Store: блок notifications с дефолтами и нормализацией в state.json', async () => {
  const { normalizeNotifications, NOTIFICATION_DEFAULTS } = await import('../src/notifications.js');
  assert.deepEqual(normalizeNotifications(null), NOTIFICATION_DEFAULTS);
  const p = path.join(TEST_ROOT, 'notify-state.json');
  await fsp.writeFile(p, JSON.stringify({ version: 1, notifications: { permissions: true, errors: 'nope', extra: 1 } }), 'utf8');
  const s = new Store(p);
  assert.deepEqual(s.state.notifications, {
    permissions: true,
    taskCompleted: true,
    userInputRequired: true,
    errors: true,
    onlyWhenWebAppClosed: false,
  });
  const saved = JSON.parse(await fsp.readFile(p, 'utf8'));
  assert.deepEqual(saved.notifications, s.state.notifications);
  // Файл без блока notifications получает дефолты и сохраняется
  const p2 = path.join(TEST_ROOT, 'notify-state-empty.json');
  await fsp.writeFile(p2, JSON.stringify({ version: 1 }), 'utf8');
  const s2 = new Store(p2);
  assert.deepEqual(s2.state.notifications, NOTIFICATION_DEFAULTS);
  const saved2 = JSON.parse(await fsp.readFile(p2, 'utf8'));
  assert.deepEqual(saved2.notifications, NOTIFICATION_DEFAULTS);
});

await test('healthz публичный', async () => {
  const r = await jfetch('/healthz');
  assert.equal(r.status, 200);
  assert.equal(r.json.service, 'tg-bridge');
});
await test('API без ключа/с неверным ключом → 401', async () => {
  assert.equal((await jfetch('/api/status')).status, 401);
  assert.equal((await jfetch('/api/status', { headers: { 'X-Access-Key': 'wrong' } })).status, 401);
  assert.equal((await jfetch('/api/status?key=wrong')).status, 401);
});
await test('GET /?key=... ставит cookie и редиректит; cookie авторизует API', async () => {
  const r = await jfetch('/?key=' + ACCESS_KEY);
  assert.equal(r.status, 302);
  const setCookie = r.headers.get('set-cookie') || '';
  assert.match(setCookie, /oc_key=/);
  const cookie = setCookie.split(';')[0];
  const s = await jfetch('/api/status', { headers: { Cookie: cookie } });
  assert.equal(s.status, 200);
  assert.equal(s.json.ok, true);
  assert.equal(s.json.opencode.connected, true);
  assert.equal(s.json.opencode.version, '2.5.1');
});
await test('API с X-Access-Key работает; /api/status содержит данные', async () => {
  const r = await jfetch('/api/status', { headers: { 'X-Access-Key': ACCESS_KEY } });
  assert.equal(r.status, 200);
  assert.equal(r.json.bridge.pid, process.pid);
  assert.equal(typeof r.json.bridge.port, 'number');
});
await test('/api/status: эффективный publicUrl и статус туннеля', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY };
  publicUrlOverride = 'https://demo-tunnel.trycloudflare.com/';
  tunnelInfoOverride = { mode: 'auto', status: 'active', provider: 'cloudflared', protocol: 'quic', url: 'https://demo-tunnel.trycloudflare.com', updatedAt: Date.now(), lastError: null };
  try {
    const r = await jfetch('/api/status', { headers: H });
    assert.equal(r.status, 200);
    assert.equal(r.json.bridge.publicUrl, 'https://demo-tunnel.trycloudflare.com');
    assert.equal(r.json.bridge.tunnel.provider, 'cloudflared');
    assert.equal(r.json.bridge.tunnel.protocol, 'quic');
    assert.equal(r.json.bridge.tunnel.url, 'https://demo-tunnel.trycloudflare.com');
  } finally {
    publicUrlOverride = '';
    tunnelInfoOverride = null;
  }
  const r2 = await jfetch('/api/status', { headers: H });
  assert.equal(r2.json.bridge.publicUrl, null);
  assert.equal(r2.json.bridge.tunnel, null);
});
await test('авторизация через Telegram initData (только белый список)', async () => {
  const good = makeInitData(TOKEN, { id: ALLOWED, first_name: 'T' });
  const r = await jfetch('/api/status', { headers: { 'X-Telegram-Init-Data': good } });
  assert.equal(r.status, 200);
  const other = makeInitData(TOKEN, { id: ALLOWED + 1, first_name: 'X' });
  const r2 = await jfetch('/api/status', { headers: { 'X-Telegram-Init-Data': other } });
  assert.equal(r2.status, 401);
});
await test('/api/settings: уведомления GET/POST, валидация и персистентность', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' };
  const unauth = await jfetch('/api/settings');
  assert.equal(unauth.status, 401);
  const g = await jfetch('/api/settings', { headers: H });
  assert.equal(g.status, 200);
  assert.deepEqual(g.json.notifications, {
    permissions: false,
    taskCompleted: true,
    userInputRequired: true,
    errors: true,
    onlyWhenWebAppClosed: false,
  });
  const p = await jfetch('/api/settings', { method: 'POST', headers: H, body: JSON.stringify({ notifications: { permissions: true, onlyWhenWebAppClosed: true } }) });
  assert.equal(p.status, 200);
  assert.equal(p.json.notifications.permissions, true);
  assert.equal(p.json.notifications.onlyWhenWebAppClosed, true);
  assert.equal(p.json.notifications.taskCompleted, true);
  assert.equal(store.state.notifications.permissions, true);
  assert.deepEqual(store.state.notifications, p.json.notifications);
  const saved = JSON.parse(await fsp.readFile(statePath, 'utf8'));
  assert.equal(saved.notifications.permissions, true);
  const patchResp = await jfetch('/api/settings', { method: 'PATCH', headers: H, body: JSON.stringify({ errors: false }) });
  assert.equal(patchResp.status, 200);
  assert.equal(patchResp.json.notifications.errors, false);
  const bad = await jfetch('/api/settings', { method: 'POST', headers: H, body: JSON.stringify({ notifications: { nope: true } }) });
  assert.equal(bad.status, 400);
  // Возвращаем значения по умолчанию для остальных тестов
  const reset = await jfetch('/api/settings', { method: 'POST', headers: H, body: JSON.stringify({ permissions: false, errors: true, onlyWhenWebAppClosed: false }) });
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.json.notifications, {
    permissions: false,
    taskCompleted: true,
    userInputRequired: true,
    errors: true,
    onlyWhenWebAppClosed: false,
  });
});

await test('HTML-оболочка отдаётся без данных', async () => {
  const r = await jfetch('/');
  assert.equal(r.status, 200);
  assert.match(r.text, /OpenCode Bridge/);
  assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors/);
});
await test('/api/projects, /api/projects/select, /api/sessions, /api/sessions/select', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY };
  const pr = await jfetch('/api/projects', { headers: H });
  assert.equal(pr.json.projects[0].canonical, work);
  const sel = await jfetch('/api/projects/select', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory: work }) });
  assert.equal(sel.status, 200);
  assert.equal(store.state.activeProjectDir, work);
  assert.equal(store.state.activeSessionId, null);
  const ss = await jfetch('/api/sessions', { headers: H });
  assert.equal(ss.json.sessions[0].id, 'ses_test');
  const ssSel = await jfetch('/api/sessions/select', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionID: 'ses_test' }) });
  assert.equal(ssSel.status, 200);
  assert.equal(store.state.activeSessionId, 'ses_test');
});
await test('/api/messages нормализует сообщения', async () => {
  const r = await jfetch('/api/messages?sessionID=ses_test', { headers: { 'X-Access-Key': ACCESS_KEY } });
  assert.equal(r.status, 200);
  const types = r.json.messages.map((m) => m.type);
  assert.deepEqual(types, ['user', 'assistant', 'idle']);
  assert.equal(r.json.messages[0].text, 'привет');
  assert.deepEqual(r.json.messages[0].attachments, [{ name: 'note.txt', mime: 'text/plain', size: 5 }]);
  assert.equal(r.json.messages[0].files, undefined, 'base64-данные вложений не утекают в клиент');
  assert.ok(r.json.messages[1].parts.length > 0 && Array.isArray(r.json.messages[1].tools) && r.json.messages[1].tools[0].name === 'read' && r.json.messages[1].tools[0].status === 'completed');
  assert.equal(r.json.messages[1].text, 'ответ\n\nготово');
  assert.deepEqual(r.json.messages[1].parts.map((p) => p.type), ['text', 'reasoning', 'tool', 'tool', 'text']);
  assert.equal(r.json.messages[1].reasoning, 'размышление модели');
  assert.equal(r.json.messages[1].tools[0].output, 'file');
  assert.equal(r.json.messages[1].diffs.length, 1);
  assert.equal(r.json.messages[1].diffs[0].file, 'a');
  assert.match(r.json.messages[1].diffs[0].patch, /\+new line/);
  assert.equal(r.json.messages[1].parts[3].files[0].additions, 1);
  assert.equal(r.json.messages[1].tools[1].name, 'edit');
  // Метаданные ответа для футера WebApp (уровень размышлений/токены в секунду) и ordinal частей
  assert.equal(r.json.messages[1].tokens.output, 200);
  assert.equal(r.json.messages[1].tokens.reasoning, 50);
  assert.equal(r.json.messages[1].tokens.total, 6350);
  assert.deepEqual(r.json.messages[1].timing, { created: 11, firstToken: null, completed: null });
  assert.equal(r.json.messages[1].parts[0].ordinal, 0);
  assert.equal(r.json.messages[1].parts[1].ordinal, 0);
  assert.equal(r.json.messages[1].parts[4].ordinal, 1);
  assert.equal(r.json.messages[2].outcome, 'succeeded');
  // Компактный режим для WebApp: без дублирования tools/text/reasoning, части на месте
  const rc = await jfetch('/api/messages?sessionID=ses_test&compact=1', { headers: { 'X-Access-Key': ACCESS_KEY } });
  assert.equal(rc.status, 200);
  const a = rc.json.messages.find((m) => m.type === 'assistant');
  assert.ok(a && Array.isArray(a.parts) && a.parts.length === 5);
  assert.equal(a.tools, undefined);
  assert.equal(a.reasoning, undefined);
  assert.equal(a.diffs, undefined);
  assert.equal(a.parts[3].files[0].additions, 1, 'диффы остаются в parts');
  assert.equal(rc.json.messages[0].text, 'привет');
  // state=1 — лёгкий опрос состояния хода без истории
  const st = await jfetch('/api/messages?sessionID=ses_test&state=1', { headers: { 'X-Access-Key': ACCESS_KEY } });
  assert.equal(st.status, 200);
  assert.equal(st.json.running, false);
  assert.equal(st.json.messages, undefined);
  const ts = await jfetch('/api/turn-state?sessionID=ses_test', { headers: { 'X-Access-Key': ACCESS_KEY } });
  assert.equal(ts.status, 200);
  assert.equal(ts.json.running, false);
  const tsNoAuth = await jfetch('/api/turn-state?sessionID=ses_test');
  assert.equal(tsNoAuth.status, 401);
});
await test('/api/prompt отправляет промпт в выбранную сессию', async () => {
  const r = await jfetch('/api/prompt', { method: 'POST', headers: { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'ping' }) });
  assert.equal(r.status, 200);
  assert.equal(r.json.sessionID, 'ses_test');
  assert.deepEqual(calls.prompt.at(-1), { sid: 'ses_test', text: 'ping' });
});
await test('/api/attachments/upload + /api/prompt: вложения передаются в OpenCode как data URL', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY };
  const up = await fetch(BASE + '/api/attachments/upload?name=' + encodeURIComponent('заметка.txt') + '&mime=' + encodeURIComponent('text/plain'), {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/octet-stream' },
    body: Buffer.from('hello attach'),
  });
  assert.equal(up.status, 200);
  const j = await up.json();
  assert.match(j.id, /^[a-f0-9]{32}$/);
  assert.equal(j.name, 'заметка.txt');
  assert.equal(j.size, 12);
  assert.equal(j.mime, 'text/plain');
  const pr = await jfetch('/api/prompt', {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'смотри файл', attachments: [{ id: j.id, name: j.name, mime: j.mime }] }),
  });
  assert.equal(pr.status, 200);
  const last = calls.prompt.at(-1);
  assert.equal(last.sid, 'ses_test');
  assert.equal(last.text, 'смотри файл');
  assert.equal(last.files.length, 1);
  assert.equal(last.files[0].name, 'заметка.txt');
  assert.equal(last.files[0].uri, 'data:text/plain;base64,' + Buffer.from('hello attach').toString('base64'));
  // Временный файл вложения удаляется сразу после успешной отправки в OpenCode
  const attachDir = path.join(os.tmpdir(), 'tg-bridge-attachments');
  assert.equal(fs.existsSync(path.join(attachDir, j.id)), false, 'временный файл вложения удалён после отправки');
  // Ошибка OpenCode не должна оставлять временный файл вложения на диске
  const upFail = await fetch(BASE + '/api/attachments/upload?name=fail.txt&mime=text/plain', {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/octet-stream' },
    body: Buffer.from('fail attach'),
  });
  const jf = await upFail.json();
  assert.equal(fs.existsSync(path.join(attachDir, jf.id)), true, 'вложение сохранено во временной папке');
  calls.promptFailNext = true;
  const failedPrompt = await jfetch('/api/prompt', {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'ошибка', attachments: [{ id: jf.id, name: jf.name, mime: jf.mime }] }),
  });
  assert.equal(failedPrompt.status, 500);
  assert.equal(fs.existsSync(path.join(attachDir, jf.id)), false, 'временный файл вложения удалён и при ошибке');
  const bad = await jfetch('/api/prompt', {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'x', attachments: [{ id: '../../etc/passwd', name: 'x' }] }),
  });
  assert.equal(bad.status, 400);
  const empty = await jfetch('/api/prompt', {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '   ' }),
  });
  assert.equal(empty.status, 400);
  const up2 = await fetch(BASE + '/api/attachments/upload?name=only.txt&mime=text/plain', {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/octet-stream' },
    body: Buffer.from('only'),
  });
  const j2 = await up2.json();
  const only = await jfetch('/api/prompt', {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: '', attachments: [{ id: j2.id, name: j2.name, mime: j2.mime }] }),
  });
  assert.equal(only.status, 200);
  assert.equal(calls.prompt.at(-1).text, '');
  assert.equal(calls.prompt.at(-1).files.length, 1);
  const unauth = await fetch(BASE + '/api/attachments/upload?name=x.txt', { method: 'POST', body: 'x' });
  assert.equal(unauth.status, 401);
});
await test('/api/bridge/restart вызывает restartBridge', async () => {
  const r = await jfetch('/api/bridge/restart', { method: 'POST', headers: { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 400));
  assert.equal(calls.restart, 1);
});
await test('/api/fs: drives, list, mkdir, write (с backup), read, download', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' };
  const fd = path.join(TEST_ROOT, 'webapp-fs');
  await fsp.mkdir(fd, { recursive: true });
  const drives = await jfetch('/api/fs/drives', { headers: H });
  assert.equal(drives.status, 200);
  assert.ok(Array.isArray(drives.json.drives));
  const mk = await jfetch('/api/fs/mkdir', { method: 'POST', headers: H, body: JSON.stringify({ path: path.join(fd, 'sub') }) });
  assert.equal(mk.json.created, true);
  const target = path.join(fd, 'sub', 'hello.txt');
  const w1 = await jfetch('/api/fs/write', { method: 'POST', headers: H, body: JSON.stringify({ path: target, content: 'версия 1' }) });
  assert.equal(w1.status, 200);
  assert.equal(w1.json.created, true);
  const w2 = await jfetch('/api/fs/write', { method: 'POST', headers: H, body: JSON.stringify({ path: target, content: 'версия 2' }) });
  assert.equal(w2.json.created, false);
  assert.ok(w2.json.backupPath && fs.existsSync(w2.json.backupPath));
  const rd = await jfetch('/api/fs/read?path=' + encodeURIComponent(target), { headers: H });
  assert.equal(rd.json.kind, 'text');
  assert.equal(rd.json.text, 'версия 2');
  const dl = await fetch(BASE + '/api/fs/read?download=1&path=' + encodeURIComponent(target), { headers: H });
  assert.equal(dl.status, 200);
  assert.equal(await dl.text(), 'версия 2');
  assert.match(dl.headers.get('content-disposition') || '', /attachment/);
  const lst = await jfetch('/api/fs/list?path=' + encodeURIComponent(fd), { headers: H });
  assert.equal(lst.json.entries.length, 1);
  assert.equal(lst.json.entries[0].isDir, true);
  const bad = await jfetch('/api/fs/read?path=' + encodeURIComponent(fd), { headers: H });
  assert.equal(bad.status, 400);
  const binTarget = path.join(fd, 'bin.dat');
  await fsp.writeFile(binTarget, Buffer.from([0, 1, 2, 0, 3]));
  const rb = await jfetch('/api/fs/read?path=' + encodeURIComponent(binTarget), { headers: H });
  assert.equal(rb.json.kind, 'binary');
});
await test('некорректный JSON → 400', async () => {
  const r = await jfetch('/api/prompt', { method: 'POST', headers: { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' }, body: '{bad json' });
  assert.equal(r.status, 400);
  assert.equal(r.json.ok, false);
});

// ---- Новые API: агенты, модели, смена, диффы, разрешения, SSE ----
await test('/api/agents и /api/models (только видимые primary-агенты и chat-модели)', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY };
  const ag = await jfetch('/api/agents', { headers: H });
  assert.equal(ag.status, 200);
  assert.deepEqual(ag.json.agents.map((a) => a.id), ['build', 'plan']);
  assert.equal(ag.json.defaultAgent, 'build');
  const md = await jfetch('/api/models', { headers: H });
  assert.equal(md.status, 200);
  assert.deepEqual(md.json.models.map((m) => m.id), ['m1', 'm2']);
  assert.deepEqual(md.json.models[0].variants, ['low', 'high']);
  assert.equal(md.json.defaultModel.id, 'm1');
});
await test('/api/sessions/agent и /api/sessions/model переключают агента и модель', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' };
  const ra = await jfetch('/api/sessions/agent', { method: 'POST', headers: H, body: JSON.stringify({ sessionID: 'ses_test', agent: 'plan' }) });
  assert.equal(ra.status, 200);
  assert.deepEqual(calls.agent.at(-1), { sid: 'ses_test', agent: 'plan' });
  const rm = await jfetch('/api/sessions/model', { method: 'POST', headers: H, body: JSON.stringify({ sessionID: 'ses_test', model: { providerID: 'prov', id: 'm1', variant: 'high' } }) });
  assert.equal(rm.status, 200);
  assert.deepEqual(calls.model.at(-1), { sid: 'ses_test', model: { providerID: 'prov', id: 'm1', variant: 'high' } });
  const bad = await jfetch('/api/sessions/model', { method: 'POST', headers: H, body: JSON.stringify({ sessionID: 'ses_test', model: {} }) });
  assert.equal(bad.status, 400);
  const badA = await jfetch('/api/sessions/agent', { method: 'POST', headers: H, body: JSON.stringify({ sessionID: 'ses_test' }) });
  assert.equal(badA.status, 400);
});
await test('GET /api/sessions/:id и /api/sessions/:id/diff', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY };
  const s = await jfetch('/api/sessions/ses_test', { headers: H });
  assert.equal(s.status, 200);
  assert.equal(s.json.session.id, 'ses_test');
  const d = await jfetch('/api/sessions/ses_test/diff', { headers: H });
  assert.equal(d.status, 200);
  assert.equal(d.json.diffs.length, 1);
  assert.equal(d.json.diffs[0].file, 'src/a.js');
  assert.match(d.json.diffs[0].patch, /\+new/);
});
await test('normalizeTokenCounts / describeModelForSession: устойчивость к отсутствующим полям', () => {
  assert.deepEqual(normalizeTokenCounts(null), { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
  assert.deepEqual(normalizeTokenCounts({ input: '10', output: -5, reasoning: 2, cache: { read: 3 } }), { input: 10, output: 0, reasoning: 2, cacheRead: 3, cacheWrite: 0, total: 15 });
  const unknown = describeModelForSession([], { providerID: 'x', id: 'y', variant: 'max' });
  assert.equal(unknown.contextLimit, null);
  assert.equal(unknown.reasoningEffort, 'max');
  const noRef = describeModelForSession(null, null);
  assert.equal(noRef.id, '');
  assert.equal(noRef.reasoningEffort, null);
});
await test('GET /api/sessions/:id/info: контекст, токены, стоимость, модель и reasoning effort', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY };
  const r = await jfetch('/api/sessions/ses_test/info', { headers: H });
  assert.equal(r.status, 200);
  const j = r.json;
  assert.equal(j.session.id, 'ses_test');
  assert.equal(j.session.directory, work);
  assert.equal(j.session.agent, 'build');
  assert.equal(j.session.cost, 0.05);
  assert.deepEqual(j.session.tokens, { input: 2000, output: 400, reasoning: 100, cache: { read: 9000, write: 200 } });
  assert.equal(j.model.name, 'Model One');
  assert.equal(j.model.providerID, 'prov');
  assert.equal(j.model.contextLimit, 100000);
  assert.equal(j.model.outputLimit, 32000);
  assert.equal(j.model.variant, 'high');
  assert.equal(j.model.reasoningEffort, 'high');
  assert.equal(j.usage.contextTokens, 6350);
  assert.equal(j.usage.contextLimit, 100000);
  assert.equal(j.usage.contextPercent, 6.4);
  assert.equal(j.usage.contextRemaining, 93650);
  assert.equal(j.usage.totals.total, 11700);
  assert.equal(j.usage.lastTurn.input, 1000);
  assert.equal(j.usage.lastTurn.cacheRead, 5000);
  assert.equal(j.usage.cost, 0.05);
  const unauth = await jfetch('/api/sessions/ses_test/info');
  assert.equal(unauth.status, 401);
});
await test('/api/prompt: создание сессии с агентом и моделью', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' };
  store.update((s) => { s.activeSessionId = null; });
  const r = await jfetch('/api/prompt', { method: 'POST', headers: H, body: JSON.stringify({ text: 'новая задача', agent: 'plan', model: { providerID: 'prov', id: 'm2', variant: 'low' } }) });
  assert.equal(r.status, 200);
  assert.equal(r.json.created, true);
  assert.equal(r.json.sessionID, 'ses_test');
  const lastCreate = calls.createSession.at(-1);
  assert.equal(lastCreate.agent, 'plan');
  assert.deepEqual(lastCreate.model, { providerID: 'prov', id: 'm2', variant: 'low' });
  assert.equal(calls.prompt.at(-1).text, 'новая задача');
  assert.equal(store.state.activeSessionId, 'ses_test');
});
await test('/api/permissions: список по сессии и ответ (Allow Once / Always / Reject)', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' };
  const list = await jfetch('/api/permissions?sessionID=ses_test&directory=' + encodeURIComponent(work), { headers: H });
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.permissions.map((p) => p.id), ['per_1']);
  const rep = await jfetch('/api/permissions/reply', { method: 'POST', headers: H, body: JSON.stringify({ sessionID: 'ses_test', requestID: 'per_1', decision: 'always' }) });
  assert.equal(rep.status, 200);
  assert.deepEqual(calls.permission.at(-1), { sid: 'ses_test', rid: 'per_1', decision: 'always' });
  const bad = await jfetch('/api/permissions/reply', { method: 'POST', headers: H, body: JSON.stringify({ sessionID: 'ses_test', requestID: 'per_1', decision: 'maybe' }) });
  assert.equal(bad.status, 400);
  const unauth = await jfetch('/api/permissions?sessionID=ses_test');
  assert.equal(unauth.status, 401);
});
await test('/api/forms: список форм сессии, ответ и пропуск (question tool)', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' };
  const list = await jfetch('/api/forms?sessionID=ses_test', { headers: H });
  assert.equal(list.status, 200);
  assert.equal(list.json.forms.length, 1, 'пустые/битые формы отфильтрованы');
  assert.equal(list.json.forms[0].id, 'frm_1');
  assert.equal(list.json.forms[0].metadata.kind, 'question');
  assert.equal(list.json.forms[0].fields[0].options[0].label, 'Да');
  const rep = await jfetch('/api/forms/reply', { method: 'POST', headers: H, body: JSON.stringify({ sessionID: 'ses_test', formID: 'frm_1', answer: { q0: 'Да' } }) });
  assert.equal(rep.status, 200);
  assert.deepEqual(calls.form.at(-1), { op: 'reply', sid: 'ses_test', fid: 'frm_1', answer: { q0: 'Да' } });
  const badNoForm = await jfetch('/api/forms/reply', { method: 'POST', headers: H, body: JSON.stringify({ sessionID: 'ses_test', answer: { q0: 'Да' } }) });
  assert.equal(badNoForm.status, 400);
  const badAnswer = await jfetch('/api/forms/reply', { method: 'POST', headers: H, body: JSON.stringify({ sessionID: 'ses_test', formID: 'frm_1', answer: ['Да'] }) });
  assert.equal(badAnswer.status, 400);
  const cancel = await jfetch('/api/forms/cancel', { method: 'POST', headers: H, body: JSON.stringify({ sessionID: 'ses_test', formID: 'frm_1', message: 'skip' }) });
  assert.equal(cancel.status, 200);
  assert.deepEqual(calls.form.at(-1), { op: 'cancel', sid: 'ses_test', fid: 'frm_1', message: 'skip' });
  const unauth = await jfetch('/api/forms?sessionID=ses_test');
  assert.equal(unauth.status, 401);
});
await test('SSE /api/events: защищён авторизацией, фильтрует по sessionID, доставляет события', async () => {
  assert.equal((await jfetch('/api/events?sessionID=ses_test')).status, 401);
  const ctrl = new AbortController();
  const resp = await fetch(BASE + '/api/events?sessionID=ses_test', { headers: { 'X-Access-Key': ACCESS_KEY }, signal: ctrl.signal });
  assert.equal(resp.status, 200);
  assert.match(resp.headers.get('content-type') || '', /text\/event-stream/);
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  async function waitFor(pred, ms = 3000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const idx = buf.indexOf('\n\n');
      if (idx >= 0) {
        const frame = buf.slice(0, idx); buf = buf.slice(idx + 2);
        for (const line of frame.split('\n')) {
          if (line.startsWith('data:')) {
            const ev = JSON.parse(line.slice(5).trim());
            if (pred(ev)) return ev;
          }
        }
        continue;
      }
      const r = await Promise.race([reader.read(), new Promise((res) => setTimeout(() => res({ timeout: true }), 200))]);
      if (r.timeout) continue;
      if (r.done) break;
      buf += dec.decode(r.value, { stream: true });
    }
    return null;
  }
  const hello = await waitFor((ev) => ev.type === 'bridge.connected');
  assert.ok(hello, 'должно прийти bridge.connected');
  // чужая сессия — не должна прийти
  hub.broadcast({ type: 'session.text.delta', data: { sessionID: 'other_session', delta: 'чужое' } });
  hub.broadcast({ type: 'session.tool.called', data: { sessionID: 'ses_test', id: 'c1', input: { a: 1 } } });
  const ev = await waitFor((e) => e.type === 'session.tool.called');
  assert.ok(ev);
  assert.equal(ev.data.sessionID, 'ses_test');
  hub.broadcast({ type: 'permission.asked', data: { id: 'per_x', sessionID: 'ses_test', action: 'edit', resources: ['a'] } });
  const perm = await waitFor((e) => e.type === 'permission.asked');
  assert.ok(perm);
  assert.equal(perm.data.id, 'per_x');
  assert.equal(hub.broadcast({ type: 'form.created', data: { form: { id: 'frm_foreign', sessionID: 'other_session', title: 'Questions', fields: [] } } }), 0, 'form.created чужой сессии не уходит клиенту');
  hub.broadcast({ type: 'form.created', data: { form: { id: 'frm_mine', sessionID: 'ses_test', title: 'Questions', fields: [] } } });
  const formEv = await waitFor((e) => e.type === 'form.created' && e.data && e.data.form && e.data.form.id === 'frm_mine');
  assert.ok(formEv, 'событие form.created своей сессии доставлено');
  ctrl.abort();
  try { await reader.cancel(); } catch {}
  console.log('    (SSE-соединение проверено, активных клиентов после abort: ' + hub.clientCount + ')');
});

// ---- Новые файловые операции ----
await test('/api/fs/bookmarks, create, duplicate, rename, delete (с backup) и защита', async () => {
  const H = { 'X-Access-Key': ACCESS_KEY, 'Content-Type': 'application/json' };
  const fd = path.join(TEST_ROOT, 'webapp-ops');
  await fsp.mkdir(fd, { recursive: true });
  const bm = await jfetch('/api/fs/bookmarks', { headers: H });
  assert.equal(bm.status, 200);
  const ids = bm.json.bookmarks.map((b) => b.id);
  assert.ok(ids.includes('home') && ids.includes('desktop') && ids.includes('projects') && ids.includes('opencode'));
  assert.deepEqual(bm.json.bookmarks.map((b) => b.icon), ['home', 'desktop', 'folder', 'settings']);
  assert.equal(typeof bm.json.isWindows, 'boolean');
  const noPath = await jfetch('/api/projects/select', { method: 'POST', headers: H, body: JSON.stringify({ directory: '' }) });
  assert.equal(noPath.status, 400, 'пустой путь — ошибка валидации 400, а не 500');

  const file = path.join(fd, 'note.txt');
  const cr = await jfetch('/api/fs/create', { method: 'POST', headers: H, body: JSON.stringify({ path: file, content: 'начало' }) });
  assert.equal(cr.status, 200);
  assert.equal(cr.json.created, true);
  assert.equal(await fsp.readFile(file, 'utf8'), 'начало');
  const crAgain = await jfetch('/api/fs/create', { method: 'POST', headers: H, body: JSON.stringify({ path: file }) });
  assert.equal(crAgain.status, 409);

  const dup1 = await jfetch('/api/fs/duplicate', { method: 'POST', headers: H, body: JSON.stringify({ path: file }) });
  assert.equal(dup1.status, 200);
  assert.equal(path.basename(dup1.json.path), 'note (копия).txt');
  assert.equal(await fsp.readFile(dup1.json.path, 'utf8'), 'начало');
  const dup2 = await jfetch('/api/fs/duplicate', { method: 'POST', headers: H, body: JSON.stringify({ path: file }) });
  assert.equal(path.basename(dup2.json.path), 'note (копия 2).txt');

  const ren = await jfetch('/api/fs/rename', { method: 'POST', headers: H, body: JSON.stringify({ path: dup1.json.path, newName: 'renamed.txt' }) });
  assert.equal(ren.status, 200);
  assert.equal(path.basename(ren.json.path), 'renamed.txt');
  assert.equal(fs.existsSync(dup1.json.path), false);
  assert.equal(await fsp.readFile(ren.json.path, 'utf8'), 'начало');
  const renConflict = await jfetch('/api/fs/rename', { method: 'POST', headers: H, body: JSON.stringify({ path: ren.json.path, newName: 'note.txt' }) });
  assert.equal(renConflict.status, 409);
  const renBad = await jfetch('/api/fs/rename', { method: 'POST', headers: H, body: JSON.stringify({ path: ren.json.path, newName: '../evil.txt' }) });
  assert.equal(renBad.status, 400);

  // дублирование папки
  const sub = path.join(fd, 'folder');
  await fsp.mkdir(sub, { recursive: true });
  await fsp.writeFile(path.join(sub, 'inside.txt'), 'inside');
  const dupDir = await jfetch('/api/fs/duplicate', { method: 'POST', headers: H, body: JSON.stringify({ path: sub }) });
  assert.equal(dupDir.status, 200);
  assert.equal(path.basename(dupDir.json.path), 'folder (копия)');
  assert.equal(await fsp.readFile(path.join(dupDir.json.path, 'inside.txt'), 'utf8'), 'inside');

  // удаление требует confirm: true, создаёт backup
  const noConfirm = await jfetch('/api/fs/delete', { method: 'POST', headers: H, body: JSON.stringify({ path: file }) });
  assert.equal(noConfirm.status, 400);
  assert.equal(fs.existsSync(file), true);
  const del = await jfetch('/api/fs/delete', { method: 'POST', headers: H, body: JSON.stringify({ path: file, confirm: true }) });
  assert.equal(del.status, 200);
  assert.equal(fs.existsSync(file), false);
  assert.ok(del.json.backupPath && fs.existsSync(del.json.backupPath));
  assert.equal(await fsp.readFile(del.json.backupPath, 'utf8'), 'начало');
});
await test('/api/fs/upload: загрузка файла с телефона (raw body), перезапись с backup', async () => {
  const fd = path.join(TEST_ROOT, 'webapp-upload');
  await fsp.mkdir(fd, { recursive: true });
  const H = { 'X-Access-Key': ACCESS_KEY };
  const up1 = await fetch(BASE + '/api/fs/upload?path=' + encodeURIComponent(fd) + '&name=' + encodeURIComponent('photo notes.txt'), { method: 'POST', headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: Buffer.from('первые байты') });
  assert.equal(up1.status, 200);
  const j1 = await up1.json();
  assert.equal(j1.ok, true);
  assert.equal(j1.path, path.join(fd, 'photo notes.txt'));
  assert.equal(await fsp.readFile(j1.path, 'utf8'), 'первые байты');
  assert.equal(j1.overwritten, false);
  assert.equal(j1.backupPath, null);
  const up2 = await fetch(BASE + '/api/fs/upload?path=' + encodeURIComponent(fd) + '&name=' + encodeURIComponent('photo notes.txt'), { method: 'POST', headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: Buffer.from('вторые байты') });
  const j2 = await up2.json();
  assert.equal(j2.overwritten, true);
  assert.ok(j2.backupPath && fs.existsSync(j2.backupPath));
  assert.equal(await fsp.readFile(j2.backupPath, 'utf8'), 'первые байты');
  assert.equal(await fsp.readFile(j2.path, 'utf8'), 'вторые байты');
  const unauth = await fetch(BASE + '/api/fs/upload?path=' + encodeURIComponent(fd) + '&name=x.txt', { method: 'POST', body: 'x' });
  assert.equal(unauth.status, 401);
  const toFile = await fetch(BASE + '/api/fs/upload?path=' + encodeURIComponent(j2.path) + '&name=x.txt', { method: 'POST', headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: 'x' });
  assert.equal(toFile.status, 400);
});
await test('PWA-файлы отдаются (manifest.json, sw.js, app.js, app.css, vendor, иконки)', async () => {
  const manifest = await jfetch('/manifest.json');
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get('content-type') || '', /manifest\+json/);
  assert.equal(manifest.json.display, 'standalone');
  assert.ok(Array.isArray(manifest.json.icons) && manifest.json.icons.length >= 2);
  const sw = await jfetch('/sw.js');
  assert.equal(sw.status, 200);
  assert.equal(sw.headers.get('service-worker-allowed'), '/');
  assert.match(sw.text, /caches/);
  for (const p of ['/app.js', '/app.css', '/vendor/editor.js', '/vendor/highlight.js']) {
    const r = await jfetch(p);
    assert.equal(r.status, 200, p + ' должен отдаваться');
    assert.ok(r.text.length > 200, p + ' не пустой');
  }
  const icon = await fetch(BASE + '/icons/icon-192.png');
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/png');
  const badIcon = await jfetch('/icons/..%2F..%2F.env');
  assert.ok([403, 404].includes(badIcon.status));
});

await new Promise((resolve) => server.close(resolve));

// ---------------------------------------------------------------------------
console.log(`\nИтог: ${passed} успешно, ${failures.length} ошибок`);
try {
  await fsp.rm(TEST_ROOT, { recursive: true, force: true });
} catch {}
if (failures.length) {
  for (const f of failures) console.error(`\nFAILED: ${f.name}\n${f.err?.stack || f.err}`);
  process.exit(1);
}
process.exit(0);
