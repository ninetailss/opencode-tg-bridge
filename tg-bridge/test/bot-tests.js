// Интеграционные тесты Telegram-бота без реального Telegram:
// локальный фейковый Bot API + прямые вызовы bot.handleUpdate() и BridgeBot.handleEvent().
// Запуск: node test/bot-tests.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Bot } from 'grammy';

const TEST_ROOT = path.join(os.tmpdir(), `tg-bridge-bot-tests-${Date.now()}`);
process.env.TG_BRIDGE_BACKUPS_DIR = path.join(TEST_ROOT, 'backups');
process.env.TG_BRIDGE_QUIET = '1';

const TOKEN = '123456:FAKE_TOKEN_FOR_BOT_TESTS';
const ALLOWED = 424242;
process.env.TELEGRAM_BOT_TOKEN = TOKEN;
process.env.ALLOWED_USER_ID = String(ALLOWED);
process.env.WEBAPP_ACCESS_KEY = '0123456789abcdef0123456789abcdef';
process.env.WEBAPP_PORT = '4097';
process.env.WEBAPP_PUBLIC_URL = 'https://bridge.example.test';
process.env.OPENCODE_URL = 'http://127.0.0.1:4096';

const { Store } = await import('../src/store.js');
const { BridgeBot } = await import('../src/bot.js');
const files = await import('../src/files.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Фейковый Telegram Bot API
// ---------------------------------------------------------------------------
const api = { calls: [], nextMsgId: 5000 };
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://localhost');
    const m = url.pathname.match(/\/bot[^/]+\/([^/]+)$/);
    const method = m ? m[1] : url.pathname;
    const ct = String(req.headers['content-type'] || '');
    let payload = {};
    let rawText = '';
    if (ct.includes('application/json')) {
      try { payload = JSON.parse(raw.toString('utf8')); } catch { payload = {}; }
    } else {
      rawText = raw.toString('utf8');
      payload = { __rawLength: raw.length, __rawText: rawText.slice(0, 20000) };
    }
    const call = { seq: api.calls.length + 1, method, payload, rawText };
    api.calls.push(call);
    let result = true;
    const chatId = payload.chat_id;
    const chatObj = { id: chatId || ALLOWED, type: 'private', first_name: 'Tester', username: 'tester' };
    const date = Math.floor(Date.now() / 1000);
    switch (method) {
      case 'getMe':
        result = { id: 999999, is_bot: true, first_name: 'TestBridgeBot', username: 'test_bridge_bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false };
        break;
      case 'sendMessage':
        result = { message_id: api.nextMsgId++, chat: chatObj, date, text: payload.text || '' };
        break;
      case 'editMessageText':
        result = { message_id: payload.message_id || 1, chat: chatObj, date, text: payload.text || '' };
        break;
      case 'sendDocument':
      case 'sendPhoto':
        result = { message_id: api.nextMsgId++, chat: chatObj, date, text: '' };
        break;
      case 'getFile':
        result = { file_id: payload.file_id || 'f', file_unique_id: 'u', file_size: 10, file_path: 'documents/file.bin' };
        break;
      default:
        result = true;
    }
    if (result && typeof result === 'object' && result.message_id !== undefined) call.resultMessageId = result.message_id;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result }));
  });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const API_ROOT = `http://127.0.0.1:${server.address().port}`;

// ---------------------------------------------------------------------------
// Заглушка OpenCode-клиента
// ---------------------------------------------------------------------------
const PROJECT_DIR = path.join(TEST_ROOT, 'project-one');
const OTHER_DIR = path.join(TEST_ROOT, 'project-two');
await fsp.mkdir(PROJECT_DIR, { recursive: true });
await fsp.mkdir(OTHER_DIR, { recursive: true });
const NOW = Date.now();
const stub = {
  projects: [
    { id: 'p1', canonical: PROJECT_DIR, time: { created: 1, updated: 2, active: 300 } },
    { id: 'p2', canonical: OTHER_DIR, time: { created: 1, updated: 2, active: 100 } },
  ],
  sessions: {
    [PROJECT_DIR]: Array.from({ length: 8 }, (_, i) => ({
      id: `ses_p1_${i}`,
      title: `Сессия номер ${i}`,
      agent: 'build',
      model: { providerID: 'prov', id: 'model' },
      time: { created: NOW - i * 60000, updated: NOW - i * 60000 },
      location: { directory: PROJECT_DIR },
    })),
    [OTHER_DIR]: [
      { id: 'ses_p2_0', title: 'Сессия другого проекта', time: { created: 1, updated: 2 }, location: { directory: OTHER_DIR }, model: { providerID: 'prov', id: 'model' } },
    ],
  },
  createdCount: 0,
  prompts: [],
  replies: [],
  interrupts: [],
  calls: [],
  async resolve() {
    return { url: 'http://127.0.0.1:9999', version: '2.5.1', source: 'stub', password: '' };
  },
  async listProjects() {
    return this.projects;
  },
  async resolveLocation(dir) {
    const d = dir || PROJECT_DIR;
    return { directory: d, project: { id: 'p-new', canonical: d, directory: d } };
  },
  async listSessions({ directory, limit }) {
    return { items: (this.sessions[directory] || []).slice(0, limit || 7), cursor: null };
  },
  async getSession(id) {
    for (const arr of Object.values(this.sessions)) {
      const s = arr.find((x) => x.id === id);
      if (s) return s;
    }
    const e = new Error('OpenCode API 404: session not found');
    e.status = 404;
    throw e;
  },
  async createSession({ directory, title }) {
    this.createdCount++;
    const s = {
      id: `ses_new_${this.createdCount}`,
      title: title || 'Новая сессия',
      agent: 'build',
      model: { providerID: 'prov', id: 'model' },
      time: { created: Date.now(), updated: Date.now() },
      location: { directory: directory || PROJECT_DIR },
    };
    (this.sessions[s.location.directory] ||= []).unshift(s);
    this.calls.push({ op: 'createSession', directory, title });
    return s;
  },
  async prompt(id, text) {
    this.prompts.push({ id, text });
    return { id: 'msg_x' };
  },
  async interrupt(id) {
    this.interrupts.push(id);
    return { interrupted: true };
  },
  async listActiveSessions() {
    return {};
  },
  async listPendingPermissions() {
    return [];
  },
  async replyPermission(sessionID, requestID, decision) {
    this.replies.push({ sessionID, requestID, decision });
    return undefined;
  },
  async listMessages() {
    return { items: [], cursor: null };
  },
};

// ---------------------------------------------------------------------------
// Инициализация BridgeBot + фейкового Bot
// ---------------------------------------------------------------------------
const statePath = path.join(TEST_ROOT, 'state.json');
const store = new Store(statePath);
const restarts = [];
const bridgeBot = new BridgeBot({ store, oc: stub, restartBridge: async (reason) => { restarts.push(reason); } });
const bot = new Bot(TOKEN, { client: { apiRoot: API_ROOT } });
bridgeBot.register(bot);
await bot.init();
bridgeBot.bot = bot;
bridgeBot.started = true;
bridgeBot.username = bot.botInfo.username;

// Перехват скачивания файлов из Telegram (реальный URL api.telegram.org недоступен в тесте)
let downloadQueue = [];
bridgeBot.downloadTelegramFile = async (fileId) => {
  const next = downloadQueue.shift();
  if (!next) throw new Error('downloadQueue пуст для ' + fileId);
  return Buffer.from(next);
};

let updateId = 1;
const user = (id = ALLOWED) => ({ id, is_bot: false, first_name: 'Tester', username: 'tester' });
const chat = (id = ALLOWED) => ({ id, type: 'private', first_name: 'Tester', username: 'tester' });
function commandEntities(text) {
  if (!text.startsWith('/')) return undefined;
  const m = text.match(/^\/[A-Za-z0-9_]+(@[A-Za-z0-9_]+)?/);
  return m ? [{ type: 'bot_command', offset: 0, length: m[0].length }] : undefined;
}
async function sendText(text, fromId = ALLOWED) {
  const msg = { message_id: api.nextMsgId++, from: user(fromId), chat: chat(fromId), date: Math.floor(Date.now() / 1000), text };
  const ent = commandEntities(text);
  if (ent) msg.entities = ent;
  const update = { update_id: updateId++, message: msg };
  await bot.handleUpdate(update);
  await sleep(35);
}
async function sendDocument(doc, fromId = ALLOWED) {
  const msg = {
    message_id: api.nextMsgId++,
    from: user(fromId),
    chat: chat(fromId),
    date: Math.floor(Date.now() / 1000),
    document: { file_id: doc.file_id || 'file_1', file_unique_id: 'uniq_' + updateId, file_name: doc.file_name, file_size: doc.file_size || 10, mime_type: doc.mime_type || 'application/octet-stream' },
  };
  const update = { update_id: updateId++, message: msg };
  await bot.handleUpdate(update);
  await sleep(35);
}
async function pressButton(messageId, data, fromId = ALLOWED, messageText = 'message') {
  const update = {
    update_id: updateId++,
    callback_query: {
      id: `cbq_${updateId}`,
      from: user(fromId),
      message: { message_id: messageId, chat: chat(fromId), date: Math.floor(Date.now() / 1000), text: messageText },
      chat_instance: 'ci_test',
      data,
    },
  };
  await bot.handleUpdate(update);
  await sleep(45);
}

api.calls.length = 0;
const calls = (method) => api.calls.filter((c) => c.method === method);
const lastCall = (method) => [...api.calls].reverse().find((c) => c.method === method);
const lastText = () => {
  const c = lastCall('sendMessage');
  return c ? String(c.payload.text || '') : '';
};
function parseMarkup(call) {
  let rm = call?.payload?.reply_markup;
  if (typeof rm === 'string') { try { rm = JSON.parse(rm); } catch { rm = null; } }
  return rm || null;
}
function buttonsOf(call) {
  const rm = parseMarkup(call);
  const kb = rm && (rm.inline_keyboard || rm.keyboard);
  return kb ? kb.flat() : [];
}
const findButton = (call, pred) => buttonsOf(call).find(pred);
function messagesSentSince(seq) {
  return api.calls.filter((c) => c.seq > seq && c.method === 'sendMessage');
}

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

// ---------------------------------------------------------------------------
console.log('\n[whitelist]');
await test('сообщения/команды/файлы/кнопки от чужого пользователя полностью игнорируются', async () => {
  const before = api.calls.length;
  await sendText('/help', 555);
  await sendText('привет', 555);
  await sendDocument({ file_name: 'x.txt' }, 555);
  await pressButton(1, 'nop', 555);
  assert.equal(api.calls.length, before, 'никаких ответов/вызовов API быть не должно');
});
await test('при пустом ALLOWED_USER_ID бот молчит даже для «разрешённого» ID', async () => {
  const saved = process.env.ALLOWED_USER_ID;
  process.env.ALLOWED_USER_ID = '';
  const before = api.calls.length;
  await sendText('/help');
  await sendText('/start');
  await pressButton(1, 'nop');
  assert.equal(api.calls.length, before);
  process.env.ALLOWED_USER_ID = saved;
});
await test('свой пользователь получает ответ', async () => {
  const before = api.calls.length;
  await sendText('/help');
  const sent = messagesSentSince(before);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.chat_id, ALLOWED);
  assert.match(sent[0].payload.text, /OpenCode Telegram Bridge/);
  assert.match(sent[0].payload.text, /\/restart_bridge/);
});
await test('неизвестная команда не уходит в OpenCode', async () => {
  const before = api.calls.length;
  const promptsBefore = stub.prompts.length;
  await sendText('/unknown_cmd');
  assert.match(lastText(), /Неизвестная команда/);
  assert.equal(stub.prompts.length, promptsBefore);
  assert.ok(messagesSentSince(before).length === 1);
});

// ---------------------------------------------------------------------------
console.log('\n[/write, /append, документы]');
const fileDir = path.join(TEST_ROOT, 'writes');
await fsp.mkdir(fileDir, { recursive: true });
await test('/write: создание нового файла текстом', async () => {
  const target = path.join(fileDir, 'nested', 'note.txt');
  await sendText(`/write ${target}`);
  assert.match(lastText(), /Режим перезаписи/);
  assert.equal(store.state.pendingWrites[String(ALLOWED)].path, target);
  await sendText('Привет\nмир');
  assert.match(lastText(), /Файл создан/);
  assert.equal(await fsp.readFile(target, 'utf8'), 'Привет\nмир');
  assert.equal(store.state.pendingWrites[String(ALLOWED)], undefined);
});
await test('/write: перезапись существующего файла делает резервную копию', async () => {
  const target = path.join(fileDir, 'nested', 'note.txt');
  await sendText(`/write ${target}`);
  await sendText('Новое содержимое');
  assert.match(lastText(), /Файл перезаписан/);
  assert.match(lastText(), /Резервная копия:/);
  assert.equal(await fsp.readFile(target, 'utf8'), 'Новое содержимое');
  const backupPath = lastText().match(/Резервная копия: (.+)$/m)[1].trim();
  assert.equal(await fsp.readFile(backupPath, 'utf8'), 'Привет\nмир');
  assert.match(path.basename(backupPath), /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{3}_note\.txt/);
});
await test('/append: дописывает текст с новой строки и делает backup', async () => {
  const target = path.join(fileDir, 'nested', 'note.txt');
  await sendText(`/append ${target}`);
  assert.match(lastText(), /Режим дописывания/);
  await sendText('Дополнение');
  assert.match(lastText(), /Дописано в файл/);
  assert.equal(await fsp.readFile(target, 'utf8'), 'Новое содержимое\nДополнение\n');
  const backupPath = lastText().match(/Резервная копия: (.+)$/m)[1].trim();
  assert.equal(await fsp.readFile(backupPath, 'utf8'), 'Новое содержимое');
});
await test('/write: документ перезаписывает файл (бинарно)', async () => {
  const target = path.join(fileDir, 'doc.bin');
  await sendText(`/write ${target}`);
  downloadQueue.push(Buffer.from([0, 1, 2, 3, 255]));
  await sendDocument({ file_name: 'upload.bin', file_size: 5 });
  assert.match(lastText(), /Файл сохранён/);
  assert.deepEqual([...await fsp.readFile(target)], [0, 1, 2, 3, 255]);
});
await test('/write /append: ошибки для папки и пустого аргумента', async () => {
  await sendText(`/write ${fileDir}`);
  assert.match(lastText(), /находится папка/);
  await sendText('/write');
  assert.match(lastText(), /Использование: \/write/);
  await sendText('/append');
  assert.match(lastText(), /Использование: \/append/);
  await sendText(`/append ${fileDir}`);
  assert.match(lastText(), /находится папка/);
});
await test('/cancel отменяет режим /append; следующее сообщение уходит в OpenCode', async () => {
  const target = path.join(fileDir, 'cancelled.txt');
  await sendText(`/append ${target}`);
  assert.ok(store.state.pendingWrites[String(ALLOWED)]);
  await sendText('/cancel');
  assert.match(lastText(), /отменён/);
  assert.equal(store.state.pendingWrites[String(ALLOWED)], undefined);
  // настройки проекта/сессии для промпта
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = 'ses_p1_0';
  const before = stub.prompts.length;
  await sendText('это промпт, а не append');
  assert.equal(stub.prompts.length, before + 1);
  assert.equal(stub.prompts.at(-1).text, 'это промпт, а не append');
  assert.equal(fs.existsSync(target), false);
  // завершаем ход, чтобы не мешал дальше
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p1_0' } });
  await sleep(50);
});
await test('новая команда сбрасывает незавершённый режим /write', async () => {
  await sendText(`/write ${path.join(fileDir, 'never.txt')}`);
  assert.ok(store.state.pendingWrites[String(ALLOWED)]);
  await sendText('/help');
  assert.equal(store.state.pendingWrites[String(ALLOWED)], undefined);
});
await test('документ в режиме /append отклоняется с подсказкой', async () => {
  const target = path.join(fileDir, 'append-doc.txt');
  await sendText(`/append ${target}`);
  await sendDocument({ file_name: 'x.txt' });
  assert.match(lastText(), /только текст/);
  assert.ok(store.state.pendingWrites[String(ALLOWED)]);
  await sendText('/cancel');
});

// ---------------------------------------------------------------------------
console.log('\n[проводник /files]');
const expDir = path.join(TEST_ROOT, 'explorer');
await fsp.mkdir(path.join(expDir, 'sub'), { recursive: true });
await fsp.mkdir(path.join(expDir, 'another'), { recursive: true });
for (let i = 1; i <= 18; i++) {
  await fsp.writeFile(path.join(expDir, `file_${String(i).padStart(2, '0')}.txt`), `содержимое ${i}`);
}
let explorerMsgId = null;
let explorerToken = null;
await test('/files на Windows показывает диски', async () => {
  const before = api.calls.length;
  await sendText('/files');
  const sent = lastCall('sendMessage');
  assert.ok(sent, 'должно быть отправлено сообщение');
  if (process.platform === 'win32') {
    assert.match(sent.payload.text, /Диски/);
    const btns = buttonsOf(sent);
    assert.ok(btns.some((b) => /^fs:o:[0-9a-f]{12}:0$/.test(b.callback_data || '')), 'кнопка диска');
    assert.ok(btns.some((b) => b.callback_data === 'fs:h'));
  }
  assert.ok(api.calls.length > before);
});
await test('/files <папка>: листинг, пагинация, сортировка, callback_data ≤ 64 байт', async () => {
  store.state.explorerFolder[String(ALLOWED)] = expDir; // как будто папка уже открыта
  const before = api.calls.length;
  await sendText(`/files ${expDir}`);
  const sent = lastCall('sendMessage');
  explorerMsgId = sent.resultMessageId;
  explorerToken = store.tokenForPath(expDir);
  assert.match(sent.payload.text, new RegExp(expDir.replace(/\\/g, '\\\\')));
  assert.match(sent.payload.text, /стр\. 1\/3/);
  const btns = buttonsOf(sent);
  for (const b of btns) assert.ok(Buffer.byteLength(b.callback_data || '', 'utf8') <= 64, 'callback_data <= 64: ' + b.callback_data);
  const labels = btns.map((b) => b.text);
  // Папки сверху: first entries are folders (8 на странице: another, sub, file_01..file_06)
  assert.equal(btns.filter((b) => (b.callback_data || '').startsWith('fs:o:') && String(b.text).startsWith('📁')).length, 2, 'на первой странице обе папки');
  assert.equal(btns.filter((b) => (b.callback_data || '').startsWith('fs:f:')).length, 6, 'и 6 файлов');
  assert.ok(btns.some((b) => b.text === '▶️' && b.callback_data === `fs:g:${explorerToken}:1`));
  assert.ok(btns.some((b) => b.callback_data === `fs:m:${explorerToken}`));
  assert.ok(btns.some((b) => b.text === '⬆️ Наверх'));
  assert.ok(api.calls.length > before);
});
await test('переход на страницу 2 и обратно', async () => {
  const beforeEdits = calls('editMessageText').length;
  await pressButton(explorerMsgId, `fs:g:${explorerToken}:1`, ALLOWED, '📂');
  assert.ok(calls('editMessageText').length > beforeEdits, 'меню должно редактироваться');
  const edit = lastCall('editMessageText');
  assert.equal(edit.payload.message_id, explorerMsgId);
  assert.match(edit.payload.text, /стр\. 2\/3/);
  const btns = buttonsOf(edit);
  assert.ok(btns.some((b) => b.text === '◀️' && b.callback_data === `fs:g:${explorerToken}:0`));
  assert.ok(btns.some((b) => b.text === '▶️' && b.callback_data === `fs:g:${explorerToken}:2`));
  assert.ok(calls('answerCallbackQuery').length > 0);
});
await test('открытие вложенной папки и кнопка «Наверх»', async () => {
  await pressButton(explorerMsgId, `fs:o:${store.tokenForPath(path.join(expDir, 'sub'))}:0`, ALLOWED, '📂');
  const edit = lastCall('editMessageText');
  assert.match(edit.payload.text, /Папка пуста/);
  assert.equal(store.state.explorerFolder[String(ALLOWED)], path.join(expDir, 'sub'));
  assert.match(edit.payload.text, new RegExp(path.join(expDir, 'sub').replace(/\\/g, '\\\\')));
  // Наверх → expDir
  const up = buttonsOf(edit).find((b) => b.text === '⬆️ Наверх');
  assert.ok(up);
  await pressButton(explorerMsgId, up.callback_data, ALLOWED, '📂');
  const edit2 = lastCall('editMessageText');
  assert.ok(edit2.payload.text.includes(expDir));
  assert.match(edit2.payload.text, /стр\. 1\/3/);
});
await test('выбор файла в проводнике: короткий текст приходит сообщением', async () => {
  const filePath = path.join(expDir, 'short.txt');
  await fsp.writeFile(filePath, 'короткий текстовый файл');
  const before = api.calls.length;
  await pressButton(explorerMsgId, `fs:f:${store.tokenForPath(filePath)}`, ALLOWED, '📂');
  const sent = messagesSentSince(before).find((c) => c.method === 'sendMessage');
  assert.ok(sent);
  assert.match(sent.payload.text, /короткий текстовый файл/);
  assert.match(sent.payload.text, /short\.txt/);
});
await test('кнопка «Создать папку» в проводнике', async () => {
  await pressButton(explorerMsgId, `fs:m:${explorerToken}`, ALLOWED, '📂');
  assert.ok(store.state.pendingMkdir[String(ALLOWED)]);
  assert.match(lastText(), /Введите имя новой папки/);
  const before = api.calls.length;
  await sendText('created_via_button');
  const sentTexts = messagesSentSince(before).map((c) => c.payload.text);
  assert.ok(sentTexts.some((t) => /Папка создана/.test(t)), 'должно прийти подтверждение создания папки');
  assert.ok(fs.existsSync(path.join(expDir, 'created_via_button')));
  assert.equal(store.state.pendingMkdir[String(ALLOWED)], undefined);
  assert.equal(store.state.explorerFolder[String(ALLOWED)], path.join(expDir, 'created_via_button'));
});
await test('устаревшая кнопка проводника даёт alert', async () => {
  const before = calls('answerCallbackQuery').length;
  await pressButton(explorerMsgId, 'fs:o:000000000000:0', ALLOWED, '📂');
  const ans = calls('answerCallbackQuery').at(-1);
  assert.ok(calls('answerCallbackQuery').length > before);
  assert.match(ans.payload.text || '', /устарела/);
});
await test('«Диски» и «Домой» в проводнике', async () => {
  await pressButton(explorerMsgId, 'fs:d', ALLOWED, '📂');
  let edit = lastCall('editMessageText');
  if (process.platform === 'win32') assert.match(edit.payload.text, /Диски/);
  await pressButton(explorerMsgId, 'fs:h', ALLOWED, '📂');
  edit = lastCall('editMessageText');
  assert.ok(edit.payload.text.includes(os.homedir()));
  assert.equal(store.state.explorerFolder[String(ALLOWED)], os.homedir());
});

// ---------------------------------------------------------------------------
console.log('\n[загрузка файлов в открытую папку]');
await test('документ при открытой папке: запрос подтверждения и сохранение', async () => {
  store.state.explorerFolder[String(ALLOWED)] = expDir;
  const before = api.calls.length;
  const update = { update_id: updateId++, message: { message_id: 1, from: user(), chat: chat(), date: Math.floor(Date.now() / 1000), document: { file_id: 'd1', file_unique_id: 'u1', file_name: 'AGENTS.md', file_size: 20 } } };
  await bot.handleUpdate(update);
  await sleep(50);
  const ask = lastCall('sendMessage');
  assert.match(ask.payload.text, /Сохранить файл в открытую папку/);
  assert.ok(ask.payload.text.includes(path.join(expDir, 'AGENTS.md')));
  const btns = buttonsOf(ask);
  const yes = btns.find((b) => b.text === '✅ Сохранить');
  const no = btns.find((b) => b.text === '❌ Отмена');
  assert.ok(yes && no);
  assert.ok(Buffer.byteLength(yes.callback_data) <= 64);
  downloadQueue.push(Buffer.from('# AGENTS\n'));
  await pressButton(ask.resultMessageId, yes.callback_data, ALLOWED, ask.payload.text);
  const edit = lastCall('editMessageText');
  assert.match(edit.payload.text, /Файл сохранён/);
  assert.equal(await fsp.readFile(path.join(expDir, 'AGENTS.md'), 'utf8'), '# AGENTS\n');
});
await test('повторная загрузка того же файла предупреждает о перезаписи и делает backup', async () => {
  const update = { update_id: updateId++, message: { message_id: 2, from: user(), chat: chat(), date: Math.floor(Date.now() / 1000), document: { file_id: 'd2', file_unique_id: 'u2', file_name: 'AGENTS.md', file_size: 10 } } };
  await bot.handleUpdate(update);
  await sleep(50);
  const ask = lastCall('sendMessage');
  assert.match(ask.payload.text, /уже существует/);
  const msgId = ask.resultMessageId;
  const yes = buttonsOf(ask).find((b) => b.text === '✅ Сохранить');
  downloadQueue.push(Buffer.from('# NEW\n'));
  await pressButton(msgId, yes.callback_data, ALLOWED, ask.payload.text);
  const edit = lastCall('editMessageText');
  assert.match(edit.payload.text, /Файл сохранён/);
  assert.match(edit.payload.text, /Резервная копия:/);
  assert.equal(await fsp.readFile(path.join(expDir, 'AGENTS.md'), 'utf8'), '# NEW\n');
  const backupPath = edit.payload.text.match(/Резервная копия: (.+)$/m)[1].trim();
  assert.equal(await fsp.readFile(backupPath, 'utf8'), '# AGENTS\n');
});
await test('отмена загрузки файла кнопкой', async () => {
  const update = { update_id: updateId++, message: { message_id: 3, from: user(), chat: chat(), date: Math.floor(Date.now() / 1000), document: { file_id: 'd3', file_unique_id: 'u3', file_name: 'cancel.txt', file_size: 3 } } };
  await bot.handleUpdate(update);
  await sleep(50);
  const ask = lastCall('sendMessage');
  const msgId = ask.resultMessageId;
  const no = buttonsOf(ask).find((b) => b.text === '❌ Отмена');
  await pressButton(msgId, no.callback_data, ALLOWED, ask.payload.text);
  const edit = lastCall('editMessageText');
  assert.match(edit.payload.text, /Сохранение отменено/);
  assert.equal(fs.existsSync(path.join(expDir, 'cancel.txt')), false);
});
await test('документ без открытой папки: подсказка', async () => {
  delete store.state.explorerFolder[String(ALLOWED)];
  const before = api.calls.length;
  await sendDocument({ file_name: 'nofolder.txt' });
  assert.match(lastText(), /сначала откройте её в проводнике \/files/);
  assert.ok(messagesSentSince(before).length === 1);
});

// ---------------------------------------------------------------------------
console.log('\n[/read, /mkdir, /mv, /cp, /rm]');
await test('/read: короткий текст, длинный текст документом, бинарник документом', async () => {
  const p1 = path.join(TEST_ROOT, 'read-short.txt');
  await fsp.writeFile(p1, 'читаемый текст');
  await sendText(`/read ${p1}`);
  assert.match(lastText(), /читаемый текст/);

  const p2 = path.join(TEST_ROOT, 'read-long.txt');
  await fsp.writeFile(p2, 'Длинная строка текста. '.repeat(400));
  const beforeDocs = calls('sendDocument').length;
  await sendText(`/read ${p2}`);
  assert.equal(calls('sendDocument').length, beforeDocs + 1, 'длинный текст должен уйти документом');
  const docCall = lastCall('sendDocument');
  assert.match(docCall.rawText, /filename="?read-long\.txt"?/);
  assert.match(docCall.rawText, /read-long\.txt/);

  const p3 = path.join(TEST_ROOT, 'read-bin.dat');
  await fsp.writeFile(p3, Buffer.from([0, 1, 2, 3, 0, 255]));
  await sendText(`/read ${p3}`);
  assert.equal(calls('sendDocument').length, beforeDocs + 2, 'бинарник должен уйти документом');
  assert.match(lastCall('sendDocument').rawText, /filename="?read-bin\.dat"?/);
});
await test('/read: несуществующий файл → сообщение об ошибке', async () => {
  await sendText(`/read ${path.join(TEST_ROOT, 'no-such-file.txt')}`);
  assert.match(lastText(), /Ошибка/);
});
await test('/mkdir: создание и повтор', async () => {
  const dir = path.join(TEST_ROOT, 'mkdir-test', 'deep');
  await sendText(`/mkdir ${dir}`);
  assert.match(lastText(), /Папка создана/);
  assert.ok(fs.existsSync(dir));
  await sendText(`/mkdir ${dir}`);
  assert.match(lastText(), /уже существует/);
});
await test('/mv и /cp: работа, перезапись с backup, ошибки аргументов', async () => {
  const a = path.join(TEST_ROOT, 'mv-a.txt');
  const b = path.join(TEST_ROOT, 'mv-b.txt');
  await fsp.writeFile(a, 'A');
  await sendText(`/mv ${a} | ${b}`);
  assert.match(lastText(), /Перемещено/);
  assert.equal(fs.existsSync(a), false);
  assert.equal(await fsp.readFile(b, 'utf8'), 'A');

  const c = path.join(TEST_ROOT, 'mv-c.txt');
  await fsp.writeFile(c, 'C-NEW');
  await sendText(`/mv ${c} | ${b}`);
  assert.match(lastText(), /Перемещено/);
  assert.match(lastText(), /Резервная копия заменённого файла/);
  assert.equal(await fsp.readFile(b, 'utf8'), 'C-NEW');

  const copy = path.join(TEST_ROOT, 'cp-copy.txt');
  await sendText(`/cp ${b} | ${copy}`);
  assert.match(lastText(), /Скопировано/);
  assert.equal(await fsp.readFile(copy, 'utf8'), 'C-NEW');

  await sendText('/mv без разделителя');
  assert.match(lastText(), /Использование: \/mv/);
  await sendText('/cp только-одно');
  assert.match(lastText(), /Использование: \/cp/);
});
await test('/rm: подтверждение кнопкой, отмена и удаление с резервной копией', async () => {
  const target = path.join(TEST_ROOT, 'rm-target.txt');
  await fsp.writeFile(target, 'удаляемые данные');

  await sendText(`/rm ${target}`);
  const ask = lastCall('sendMessage');
  assert.match(ask.payload.text, /Подтверждение удаления|Подтвердите удаление/);
  const askId = ask.resultMessageId;
  const btns = buttonsOf(ask);
  const confirm = btns.find((b) => b.text === '🗑 Подтвердить удаление');
  const cancel = btns.find((b) => b.text === '❌ Отмена');
  assert.ok(confirm && cancel);
  const id = confirm.callback_data.split(':')[2];
  assert.ok(store.state.pendingDeletes[id]);

  // отмена
  await pressButton(askId, cancel.callback_data, ALLOWED, ask.payload.text);
  assert.match(lastCall('editMessageText').payload.text, /Удаление отменено/);
  assert.equal(fs.existsSync(target), true);
  assert.equal(store.state.pendingDeletes[id], undefined);

  // повторно и подтверждаем
  await sendText(`/rm ${target}`);
  const ask2 = lastCall('sendMessage');
  const ask2Id = ask2.resultMessageId;
  const confirm2 = buttonsOf(ask2).find((b) => b.text === '🗑 Подтвердить удаление');
  await pressButton(ask2Id, confirm2.callback_data, ALLOWED, ask2.payload.text);
  const edit = lastCall('editMessageText');
  assert.match(edit.payload.text, /Удалено:/);
  assert.match(edit.payload.text, /Резервная копия:/);
  assert.equal(fs.existsSync(target), false);
  const backupPath = edit.payload.text.match(/Резервная копия:\n(.+)$/m)[1].trim();
  assert.equal(await fsp.readFile(backupPath, 'utf8'), 'удаляемые данные');
});
await test('/rm папки: удаление с резервной копией', async () => {
  const dir = path.join(TEST_ROOT, 'rm-dir');
  await fsp.mkdir(path.join(dir, 'inner'), { recursive: true });
  await fsp.writeFile(path.join(dir, 'inner', 'f.txt'), 'inside');
  await sendText(`/rm ${dir}`);
  const ask = lastCall('sendMessage');
  assert.match(ask.payload.text, /папка/);
  const askId = ask.resultMessageId;
  const confirm = buttonsOf(ask).find((b) => b.text === '🗑 Подтвердить удаление');
  await pressButton(askId, confirm.callback_data, ALLOWED, ask.payload.text);
  const edit = lastCall('editMessageText');
  assert.match(edit.payload.text, /Удалено:/);
  assert.equal(fs.existsSync(dir), false);
  const backupPath = edit.payload.text.match(/Резервная копия:\n(.+)$/m)[1].trim();
  assert.equal(await fsp.readFile(path.join(backupPath, 'inner', 'f.txt'), 'utf8'), 'inside');
});

// ---------------------------------------------------------------------------
console.log('\n[проекты и сессии]');
await test('/projects: список проектов с кнопками', async () => {
  const before = api.calls.length;
  await sendText('/projects');
  const sent = lastCall('sendMessage');
  const btns = buttonsOf(sent);
  assert.ok(btns.some((b) => b.callback_data === 'pj:s:p1'));
  assert.ok(btns.some((b) => b.callback_data === 'pj:s:p2'));
  assert.ok(btns.some((b) => b.callback_data === 'pj:new'));
  for (const b of btns) assert.ok(Buffer.byteLength(b.callback_data || '') <= 64);
  assert.ok(sent.payload.text.includes(PROJECT_DIR));
});
await test('выбор проекта кнопкой → список сессий проекта', async () => {
  await sendText('/projects');
  const msgId = lastCall('sendMessage').resultMessageId;
  await pressButton(msgId, 'pj:s:p1', ALLOWED, 'projects');
  assert.equal(store.state.activeProjectDir, PROJECT_DIR);
  assert.equal(store.state.activeSessionId, null);
  const edit = lastCall('editMessageText');
  assert.match(edit.payload.text, /Сессии в/);
  const btns = buttonsOf(edit);
  assert.ok(btns.some((b) => b.callback_data === 'ses:s:ses_p1_0'));
  assert.ok(btns.some((b) => b.callback_data === 'ses:n'));
  assert.ok(btns.some((b) => b.text === '▶️' && b.callback_data === 'ses:p:1'), 'пагинация сессий: 8 сессий → 2 страницы');
  for (const b of btns) assert.ok(Buffer.byteLength(b.callback_data || '') <= 64);
});
await test('пагинация сессий и переключение сессии', async () => {
  await pressButton(0, 'ses:p:1', ALLOWED, 'sessions');
  // message_id 0 допустим для фейкового API
  const edit = lastCall('editMessageText');
  assert.match(edit.payload.text, /Стр\. 2/);
  const btns = buttonsOf(edit);
  assert.ok(btns.some((b) => b.callback_data === 'ses:s:ses_p1_6'));
  assert.ok(!btns.some((b) => b.callback_data === 'ses:s:ses_p1_0'), 'на второй странице нет первой сессии');
  await pressButton(0, 'ses:s:ses_p1_2', ALLOWED, 'sessions');
  assert.equal(store.state.activeSessionId, 'ses_p1_2');
  const edit2 = lastCall('editMessageText');
  assert.match(edit2.payload.text, /Активная сессия OpenCode/);
  assert.match(edit2.payload.text, /Сессия номер 2/);
  assert.ok(buttonsOf(edit2).some((b) => b.callback_data === 'ses:l'));
});
await test('создание новой сессии кнопкой', async () => {
  const before = stub.createdCount;
  await pressButton(0, 'ses:n', ALLOWED, 'sessions');
  assert.equal(stub.createdCount, before + 1);
  assert.equal(store.state.activeSessionId, `ses_new_${stub.createdCount}`);
  const edit = lastCall('editMessageText');
  assert.match(edit.payload.text, /Создана новая сессия/);
  assert.ok(store.state.activeProjectDir === PROJECT_DIR);
});
await test('«Указать папку вручную»: ввод пути', async () => {
  await pressButton(0, 'pj:new', ALLOWED, 'projects');
  assert.ok(store.state.pendingProjectPath[String(ALLOWED)]);
  assert.match(lastText(), /Введите полный путь/);
  const before = api.calls.length;
  await sendText(PROJECT_DIR);
  assert.ok(messagesSentSince(before).some((c) => /Проект выбран/.test(c.payload.text)), 'должно прийти подтверждение выбора проекта');
  assert.equal(store.state.activeProjectDir, PROJECT_DIR);
  assert.equal(store.state.pendingProjectPath[String(ALLOWED)], undefined);
  // и список сессий следом
  const sends = messagesSentSince(before);
  assert.ok(buttonsOf(sends.at(-1)).some((b) => b.callback_data === 'ses:n'));
});
await test('«Указать папку вручную»: несуществующий путь → ошибка', async () => {
  await pressButton(0, 'pj:new', ALLOWED, 'projects');
  await sendText(path.join(TEST_ROOT, 'definitely-missing-dir'));
  assert.match(lastText(), /Не удалось выбрать папку/);
  assert.equal(store.state.pendingProjectPath[String(ALLOWED)], undefined);
});
await test('/sessions: команда показывает сессии активного проекта', async () => {
  store.state.activeProjectDir = PROJECT_DIR;
  await sendText('/sessions');
  const sent = lastCall('sendMessage');
  assert.match(sent.payload.text, /Сессии в/);
  assert.ok(buttonsOf(sent).some((b) => b.callback_data.startsWith('ses:s:')));
});
await test('/status: содержит статус и данные OpenCode', async () => {
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = 'ses_p1_0';
  await sendText('/status');
  assert.match(lastText(), /Статус OpenCode Bridge/);
  assert.match(lastText(), /OpenCode: ✅ v2\.5\.1/);
  assert.match(lastText(), /Сессия:/);
});

// ---------------------------------------------------------------------------
console.log('\n[промпты и ответы OpenCode]');
await test('обычный текст уходит в активную сессию; ответ приходит в Telegram', async () => {
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = 'ses_p1_0';
  bridgeBot.turns.clear();
  const before = api.calls.length;
  const promptsBefore = stub.prompts.length;
  await sendText('привет, OpenCode');
  assert.equal(stub.prompts.length, promptsBefore + 1);
  assert.deepEqual(stub.prompts.at(-1), { id: 'ses_p1_0', text: 'привет, OpenCode' });
  const statusMsg = messagesSentSince(before).find((c) => /Отправлено в OpenCode/.test(c.payload.text));
  assert.ok(statusMsg, 'статус-сообщение отправлено');
  const statusId = statusMsg.resultMessageId;
  // эмулируем SSE-события
  await bridgeBot.handleEvent({ type: 'session.execution.started', data: { sessionID: 'ses_p1_0' } });
  await bridgeBot.handleEvent({ type: 'session.text.ended', data: { sessionID: 'ses_p1_0', assistantMessageID: 'msg_a', ordinal: 0, text: 'Ответ модели' } });
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p1_0' } });
  await sleep(60);
  assert.ok(calls('deleteMessage').some((c) => c.payload.message_id === statusId), 'статус удалён');
  const answers = api.calls.filter((c) => c.seq > statusMsg.seq && c.method === 'sendMessage' && c.payload.text === 'Ответ модели');
  assert.equal(answers.length, 1);
  assert.equal(bridgeBot.turns.size, 0);
});
await test('несколько текстовых частей ответа склеиваются', async () => {
  store.state.activeSessionId = 'ses_p1_0';
  const before = api.calls.length;
  await sendText('дай две части');
  await bridgeBot.handleEvent({ type: 'session.text.ended', data: { sessionID: 'ses_p1_0', assistantMessageID: 'm1', ordinal: 0, text: 'Часть 1' } });
  await bridgeBot.handleEvent({ type: 'session.text.ended', data: { sessionID: 'ses_p1_0', assistantMessageID: 'm2', ordinal: 0, text: 'Часть 2' } });
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p1_0' } });
  await sleep(60);
  const sent = api.calls.filter((c) => c.seq > before && c.method === 'sendMessage' && c.payload.text.includes('Часть 1'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.text, 'Часть 1\n\nЧасть 2');
});
await test('длинный ответ (>4000) делится на части и не теряет текст', async () => {
  store.state.activeSessionId = 'ses_p1_0';
  const before = api.calls.length;
  await sendText('расскажи подробно');
  const longText = Array.from({ length: 260 }, (_, i) => `Строка ${i}: ${'данные '.repeat(12)}`).join('\n');
  assert.ok(longText.length > 9000);
  await bridgeBot.handleEvent({ type: 'session.text.ended', data: { sessionID: 'ses_p1_0', assistantMessageID: 'm_long', ordinal: 0, text: longText } });
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p1_0' } });
  await sleep(120);
  const chunks = api.calls.filter((c) => c.seq > before && c.method === 'sendMessage' && /^\[\d+\/\d+\]\n/.test(c.payload.text || ''));
  assert.ok(chunks.length >= 3, 'ожидалось >= 3 частей, получено ' + chunks.length);
  let joined = '';
  for (const c of chunks) {
    assert.ok(c.payload.text.length <= 4096, 'длина части <= 4096');
    joined += c.payload.text.replace(/^\[\d+\/\d+\]\n/, '');
  }
  const normActual = joined.trim().replace(/\n/g, '');
  const normExpected = longText.trim().replace(/\n/g, '');
  if (normActual !== normExpected) {
    let i = 0;
    while (i < normActual.length && i < normExpected.length && normActual[i] === normExpected[i]) i++;
    assert.fail(`текст разошёлся на позиции ${i}; actual=${JSON.stringify(normActual.slice(i - 20, i + 40))} expected=${JSON.stringify(normExpected.slice(i - 20, i + 40))}; lens ${normActual.length}/${normExpected.length}`);
  }
});
await test('ошибка выполнения и прерывание приходят в чат', async () => {
  store.state.activeSessionId = 'ses_p1_0';
  await sendText('ошибочная задача');
  await bridgeBot.handleEvent({ type: 'session.execution.failed', data: { sessionID: 'ses_p1_0', error: { type: 'provider', message: 'Модель недоступна' } } });
  await sleep(60);
  assert.match(lastText(), /Ошибка выполнения OpenCode: Модель недоступна/);
  await sendText('прерываемая задача');
  await bridgeBot.handleEvent({ type: 'session.execution.interrupted', data: { sessionID: 'ses_p1_0' } });
  await sleep(60);
  assert.match(lastText(), /Выполнение прервано/);
});
await test('session.idle — страховочное завершение хода', async () => {
  store.state.activeSessionId = 'ses_p1_0';
  await sendText('задача без succeeded');
  await bridgeBot.handleEvent({ type: 'session.text.ended', data: { sessionID: 'ses_p1_0', assistantMessageID: 'mi', ordinal: 0, text: 'ответ по idle' } });
  await bridgeBot.handleEvent({ type: 'session.idle', data: { sessionID: 'ses_p1_0' } });
  await sleep(1800);
  const found = api.calls.some((c) => c.method === 'sendMessage' && c.payload.text === 'ответ по idle');
  assert.equal(found, true);
  assert.equal(bridgeBot.turns.size, 0);
});
await test('без активной сессии: автосоздание в активном проекте и отправка промпта', async () => {
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = null;
  bridgeBot.turns.clear();
  const beforeCreated = stub.createdCount;
  const before = api.calls.length;
  await sendText('задача в новой сессии');
  assert.equal(stub.createdCount, beforeCreated + 1);
  const newId = `ses_new_${stub.createdCount}`;
  assert.equal(store.state.activeSessionId, newId);
  assert.deepEqual(stub.prompts.at(-1), { id: newId, text: 'задача в новой сессии' });
  assert.match(messagesSentSince(before).map((c) => c.payload.text).join('\n'), /Создана новая сессия/);
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: newId } });
  await sleep(50);
});
await test('активная сессия удалена (404) — создаётся новая', async () => {
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = 'ses_does_not_exist';
  const beforeCreated = stub.createdCount;
  await sendText('после удаления сессии');
  assert.equal(stub.createdCount, beforeCreated + 1);
  assert.equal(store.state.activeSessionId, `ses_new_${stub.createdCount}`);
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: store.state.activeSessionId } });
  await sleep(50);
});
await test('/stop прерывает активную сессию', async () => {
  store.state.activeSessionId = 'ses_p1_0';
  await sendText('/stop');
  assert.equal(stub.interrupts.at(-1), 'ses_p1_0');
  assert.match(lastText(), /прервано/);
});
await test('событие session.deleted очищает активную сессию', async () => {
  store.state.activeSessionId = 'ses_p1_0';
  await bridgeBot.handleEvent({ type: 'session.deleted', data: { sessionID: 'ses_p1_0' } });
  await sleep(30);
  assert.equal(store.state.activeSessionId, null);
});
await test('событие session.tool.called обновляет статус-сообщение', async () => {
  store.state.activeSessionId = 'ses_p1_0';
  const before = api.calls.length;
  await sendText('поработай с файлами');
  await bridgeBot.handleEvent({ type: 'session.tool.input.started', data: { sessionID: 'ses_p1_0', name: 'read', id: 'call_1' } });
  await bridgeBot.handleEvent({ type: 'session.tool.called', data: { sessionID: 'ses_p1_0', id: 'call_1', input: { path: 'x' } } });
  await sleep(30);
  const edits = api.calls.filter((c) => c.seq > before && c.method === 'editMessageText');
  assert.ok(edits.some((c) => /read/.test(c.payload.text || '')));
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p1_0' } });
  await sleep(40);
});

// ---------------------------------------------------------------------------
console.log('\n[разрешения]');
// По умолчанию уведомления о разрешениях выключены — включаем для проверки карточек
store.state.notifications.permissions = true;
await test('permission.asked → сообщение с тремя кнопками; дубликаты игнорируются', async () => {
  const before = api.calls.length;
  const perm = { id: 'per_test1', sessionID: 'ses_p1_0', action: 'edit', resources: ['D:\\work\\file.txt'], save: ['*'], message: 'Изменить файл?', metadata: { tool: 'edit' } };
  await bridgeBot.handleEvent({ type: 'permission.asked', data: perm });
  await sleep(40);
  assert.equal(messagesSentSince(before).length, 0, 'должна быть задержка перед отправкой');
  await sleep(900);
  const sent = messagesSentSince(before);
  assert.equal(sent.length, 1);
  const msg = sent[0];
  assert.match(msg.payload.text, /Запрос разрешения OpenCode/);
  assert.match(msg.payload.text, /edit/);
  assert.match(msg.payload.text, /D:\\work\\file\.txt/);
  assert.match(msg.payload.text, /Изменить файл\?/);
  const btns = buttonsOf(msg).map((b) => b.callback_data);
  assert.deepEqual(btns, ['perm:o:per_test1', 'perm:a:per_test1', 'perm:r:per_test1']);
  for (const b of btns) assert.ok(Buffer.byteLength(b) <= 64);
  assert.ok(store.state.pendingPermissions.per_test1);
  store.state.pendingPermissions.per_test1.messageId = msg.resultMessageId;
  // дубликат
  const before2 = api.calls.length;
  await bridgeBot.handleEvent({ type: 'permission.asked', data: perm });
  await sleep(900);
  assert.equal(messagesSentSince(before2).length, 0);
});
await test('кнопка «Разрешить один раз» отвечает OpenCode и редактирует сообщение', async () => {
  const msgId = store.state.pendingPermissions.per_test1.messageId;
  await pressButton(msgId, 'perm:o:per_test1', ALLOWED, 'perm');
  assert.equal(stub.replies.length, 1);
  assert.deepEqual(stub.replies[0], { sessionID: 'ses_p1_0', requestID: 'per_test1', decision: 'once' });
  const edit = lastCall('editMessageText');
  assert.match(edit.payload.text, /Разрешено один раз/);
  assert.equal(store.state.pendingPermissions.per_test1.resolved, true);
  // повторное нажатие
  const repliesBefore = stub.replies.length;
  await pressButton(msgId, 'perm:o:per_test1', ALLOWED, 'perm');
  assert.equal(stub.replies.length, repliesBefore);
  assert.match(calls('answerCallbackQuery').at(-1).payload.text || '', /уже обработан/);
});
await test('кнопка «Отклонить» и «Разрешить всегда»', async () => {
  for (const [n, code, decision, label] of [[2, 'r', 'reject', 'Отклонено'], [3, 'a', 'always', 'Разрешено всегда']]) {
    const id = `per_test${n}`;
    await bridgeBot.handleEvent({ type: 'permission.asked', data: { id, sessionID: 'ses_p1_0', action: 'bash', resources: ['rm -rf /tmp/x'] } });
    await sleep(900);
    const msgId = lastCall('sendMessage').resultMessageId;
    await pressButton(msgId, `perm:${code}:${id}`, ALLOWED, 'perm');
    assert.deepEqual(stub.replies.at(-1), { sessionID: 'ses_p1_0', requestID: id, decision });
    assert.match(lastCall('editMessageText').payload.text, new RegExp(label));
  }
});
await test('permission.replied из OpenCode обновляет сообщение (решение с ПК)', async () => {
  const id = 'per_test4';
  await bridgeBot.handleEvent({ type: 'permission.asked', data: { id, sessionID: 'ses_p1_0', action: 'read', resources: ['.env'] } });
  await sleep(900);
  const msgId = lastCall('sendMessage').resultMessageId;
  await bridgeBot.handleEvent({ type: 'permission.replied', data: { sessionID: 'ses_p1_0', requestID: id, reply: 'once' } });
  await sleep(30);
  const edit = lastCall('editMessageText');
  assert.equal(edit.payload.message_id, msgId);
  assert.match(edit.payload.text, /Разрешено один раз/);
  assert.equal(store.state.pendingPermissions[id].resolved, true);
});
await test('нажатие устаревшей кнопки разрешения → alert без вызова API', async () => {
  const before = stub.replies.length;
  await pressButton(1, 'perm:o:per_unknown', ALLOWED, 'perm');
  assert.equal(stub.replies.length, before);
  assert.match(calls('answerCallbackQuery').at(-1).payload.text || '', /неактуален/);
});
await test('404 при ответе на разрешение обрабатывается как «уже обработан»', async () => {
  const id = 'per_test5';
  await bridgeBot.handleEvent({ type: 'permission.asked', data: { id, sessionID: 'ses_p1_0', action: 'edit', resources: ['a'] } });
  await sleep(900);
  const msgId = lastCall('sendMessage').resultMessageId;
  const orig = stub.replyPermission;
  stub.replyPermission = async () => { const e = new Error('OpenCode API 404: not found'); e.status = 404; throw e; };
  await pressButton(msgId, 'perm:r:' + id, ALLOWED, 'perm');
  stub.replyPermission = orig;
  assert.match(lastCall('editMessageText').payload.text, /уже обработан/);
  assert.equal(store.state.pendingPermissions[id].resolved, true);
});

// ---------------------------------------------------------------------------
console.log('\n[/webapp, /app, /tunnel, меню, /restart_bridge]');
await test('/webapp с HTTPS public URL: кнопка web_app + обычная ссылка с ?key=', async () => {
  process.env.WEBAPP_PUBLIC_URL = 'https://bridge.example.test';
  await sendText('/webapp');
  const sent = lastCall('sendMessage');
  const key = '0123456789abcdef0123456789abcdef';
  assert.match(sent.payload.text, new RegExp('https://bridge\\.example\\.test/\\?key=' + key));
  assert.match(sent.payload.text, /Открыть Web App/);
  const btns = buttonsOf(sent);
  assert.ok(btns.some((b) => b.web_app && b.web_app.url === 'https://bridge.example.test/'), 'кнопка web_app');
  assert.ok(btns.some((b) => b.url === 'https://bridge.example.test/?key=' + key), 'кнопка-ссылка для Safari');
});
await test('/app — алиас /webapp', async () => {
  process.env.WEBAPP_PUBLIC_URL = 'https://bridge.example.test';
  const before = calls('sendMessage').length;
  await sendText('/app');
  assert.ok(calls('sendMessage').length > before);
  const sent = lastCall('sendMessage');
  assert.match(sent.payload.text, /https:\/\/bridge\.example\.test\/\?key=0123456789abcdef0123456789abcdef/);
  assert.ok(buttonsOf(sent).some((b) => b.web_app && b.web_app.url === 'https://bridge.example.test/'));
});
await test('/webapp без public URL и без туннеля: сообщение о недоступности + локальная ссылка', async () => {
  process.env.WEBAPP_PUBLIC_URL = '';
  bridgeBot.tunnel = null;
  bridgeBot.publicUrlProvider = null;
  await sendText('/webapp');
  assert.match(lastText(), /Публичный HTTPS-адрес пока недоступен/);
  assert.match(lastText(), /http:\/\/127\.0\.0\.1:4097\/\?key=0123456789abcdef0123456789abcdef/);
  assert.match(lastText(), /\/tunnel/);
  process.env.WEBAPP_PUBLIC_URL = 'https://bridge.example.test';
});

// ---- Туннель: статус, меню-кнопка, переподключение ----
const tunnelState = {
  info: {
    mode: 'auto', status: 'active', provider: 'cloudflared', protocol: 'quic', url: 'https://tunnel-abc.trycloudflare.com',
    pid: 4321, startedAt: Date.now() - 5000, updatedAt: Date.now() - 1000, lastError: null, attempts: [], retryAt: null,
  },
};
let forceReconnectCalls = 0;
const tunnelStub = {
  getInfo() { return { ...tunnelState.info }; },
  getPublicUrl() { return tunnelState.info.url || ''; },
  async forceReconnect() {
    forceReconnectCalls++;
    const urls = ['https://tunnel-new.trycloudflare.com', 'https://tunnel-after-cb.trycloudflare.com'];
    tunnelState.info = { ...tunnelState.info, url: urls[forceReconnectCalls - 1] || ('https://tunnel-' + forceReconnectCalls + '.trycloudflare.com'), status: 'active', provider: 'cloudflared', protocol: 'quic', pid: 5555 + forceReconnectCalls, updatedAt: Date.now(), lastError: null };
    return { ...tunnelState.info };
  },
};
async function withTunnelStub(fn) {
  const savedEnv = process.env.WEBAPP_PUBLIC_URL;
  const savedTunnel = bridgeBot.tunnel;
  const savedProvider = bridgeBot.publicUrlProvider;
  process.env.WEBAPP_PUBLIC_URL = '';
  bridgeBot.tunnel = tunnelStub;
  bridgeBot.publicUrlProvider = () => tunnelStub.getPublicUrl();
  try { await fn(); }
  finally {
    process.env.WEBAPP_PUBLIC_URL = savedEnv;
    bridgeBot.tunnel = savedTunnel;
    bridgeBot.publicUrlProvider = savedProvider;
  }
}
await test('/webapp с активным туннелем: ссылка с ключом и кнопка Web App на туннельный URL', async () => {
  await withTunnelStub(async () => {
    await sendText('/webapp');
    const sent = lastCall('sendMessage');
    assert.match(sent.payload.text, /https:\/\/tunnel-abc\.trycloudflare\.com\/\?key=0123456789abcdef0123456789abcdef/);
    const btns = buttonsOf(sent);
    assert.ok(btns.some((b) => b.web_app && b.web_app.url === 'https://tunnel-abc.trycloudflare.com/'));
    assert.ok(btns.some((b) => b.url === 'https://tunnel-abc.trycloudflare.com/?key=0123456789abcdef0123456789abcdef'));
  });
});
await test('/tunnel: статус, активный HTTPS-адрес, провайдер, PID и кнопка переподключения', async () => {
  await withTunnelStub(async () => {
    await sendText('/tunnel');
    const sent = lastCall('sendMessage');
    const txt = sent.payload.text;
    assert.match(txt, /HTTPS-туннель веб-приложения/);
    assert.match(txt, /автоматический \(cloudflared → SSH Pinggy\)/);
    assert.match(txt, /Статус: активен/);
    assert.match(txt, /cloudflared/);
    assert.match(txt, /https:\/\/tunnel-abc\.trycloudflare\.com/);
    assert.match(txt, /PID процесса: 4321/);
    assert.match(txt, /Для Safari \(вход по ключу\): https:\/\/tunnel-abc\.trycloudflare\.com\/\?key=0123456789abcdef0123456789abcdef/);
    const btns = buttonsOf(sent);
    assert.ok(btns.some((b) => b.callback_data === 'tun:reconnect' && /Переподключить/.test(b.text)));
    assert.ok(btns.some((b) => b.web_app && b.web_app.url === 'https://tunnel-abc.trycloudflare.com/'));
  });
});
await test('setChatMenuButton: web_app на актуальный HTTPS-URL и default при отсутствии URL', async () => {
  await withTunnelStub(async () => {
    const before = calls('setChatMenuButton').length;
    const ok = await bridgeBot.syncMenuButton();
    assert.equal(ok, true);
    const call = calls('setChatMenuButton').at(-1);
    assert.ok(calls('setChatMenuButton').length === before + 1);
    assert.equal(call.payload.chat_id, ALLOWED);
    assert.equal(call.payload.menu_button.type, 'web_app');
    assert.equal(call.payload.menu_button.text, 'OpenCode');
    assert.equal(call.payload.menu_button.web_app.url, 'https://tunnel-abc.trycloudflare.com/');
    // Пропал URL → кнопка меню сбрасывается в default
    tunnelState.info.url = '';
    await bridgeBot.syncMenuButton();
    const call2 = calls('setChatMenuButton').at(-1);
    assert.equal(call2.payload.menu_button.type, 'default');
    assert.deepEqual(Object.keys(call2.payload.menu_button), ['type']);
    tunnelState.info.url = 'https://tunnel-abc.trycloudflare.com';
    tunnelState.info.status = 'active';
  });
});
await test('/tunnel reconnect: принудительное переподключение и новая ссылка', async () => {
  await withTunnelStub(async () => {
    tunnelState.info.status = 'active';
    tunnelState.info.url = 'https://tunnel-abc.trycloudflare.com';
    const beforeCalls = forceReconnectCalls;
    const beforeSeq = api.calls.length;
    await sendText('/tunnel reconnect');
    assert.equal(forceReconnectCalls, beforeCalls + 1, 'forceReconnect вызван');
    const texts = messagesSentSince(beforeSeq).map((c) => c.payload.text);
    assert.ok(texts.some((t) => /переподключаю туннель/i.test(t)), 'сообщение о процессе переподключения');
    const sent = lastCall('sendMessage');
    assert.match(sent.payload.text, /https:\/\/tunnel-new\.trycloudflare\.com/);
    assert.match(sent.payload.text, /Статус: активен/);
    assert.ok(buttonsOf(sent).some((b) => b.web_app && b.web_app.url === 'https://tunnel-new.trycloudflare.com/'), 'кнопка Web App обновлена на новый URL');
    assert.ok(buttonsOf(sent).some((b) => b.callback_data === 'tun:reconnect'));
  });
});
await test('callback tun:reconnect: переподключает туннель и обновляет сообщение', async () => {
  await withTunnelStub(async () => {
    tunnelState.info.url = 'https://tunnel-new.trycloudflare.com';
    const beforeCalls = forceReconnectCalls;
    const beforeAns = calls('answerCallbackQuery').length;
    await pressButton(0, 'tun:reconnect', ALLOWED, 'tunnel');
    assert.equal(forceReconnectCalls, beforeCalls + 1);
    assert.ok(calls('answerCallbackQuery').length > beforeAns);
    assert.match(calls('answerCallbackQuery').at(-1).payload.text || '', /Переподключаю/);
    const edit = lastCall('editMessageText');
    assert.match(edit.payload.text, /https:\/\/tunnel-after-cb\.trycloudflare\.com/);
    assert.match(edit.payload.text, /Статус: активен/);
    const btns = buttonsOf(edit);
    assert.ok(btns.some((b) => b.web_app && b.web_app.url === 'https://tunnel-after-cb.trycloudflare.com/'));
    assert.ok(btns.some((b) => b.callback_data === 'tun:reconnect'));
  });
});
await test('статический WEBAPP_PUBLIC_URL: /tunnel reconnect не вызывает forceReconnect', async () => {
  const savedTunnel = bridgeBot.tunnel;
  const savedProvider = bridgeBot.publicUrlProvider;
  const savedEnv = process.env.WEBAPP_PUBLIC_URL;
  bridgeBot.tunnel = tunnelStub;
  bridgeBot.publicUrlProvider = () => tunnelStub.getPublicUrl();
  process.env.WEBAPP_PUBLIC_URL = 'https://static.example.test';
  const beforeCalls = forceReconnectCalls;
  try {
    await sendText('/tunnel reconnect');
    assert.equal(forceReconnectCalls, beforeCalls, 'forceReconnect не должен вызываться');
    assert.match(lastText(), /статический WEBAPP_PUBLIC_URL/);
    assert.match(lastText(), /переподключение не требуется/);
    assert.match(lastText(), /https:\/\/static\.example\.test/);
  } finally {
    process.env.WEBAPP_PUBLIC_URL = savedEnv;
    bridgeBot.tunnel = savedTunnel;
    bridgeBot.publicUrlProvider = savedProvider;
  }
});
await test('/restart_bridge вызывает restartBridge', async () => {
  await sendText('/restart_bridge');
  assert.match(lastText(), /Перезапускаю мост/);
  await sleep(400);
  assert.equal(restarts.length, 1);
});

// ---------------------------------------------------------------------------
console.log('\n[уведомления: фильтрация, задержка разрешений, /notify]');
const DEFAULT_NOTIFY = { permissions: false, taskCompleted: true, userInputRequired: true, errors: true, onlyWhenWebAppClosed: false };
function setNotify(patch) {
  store.update((s) => {
    s.notifications = { ...DEFAULT_NOTIFY, ...(s.notifications || {}), ...patch };
  });
}
setNotify(DEFAULT_NOTIFY);

await test('permissions=false по умолчанию: permission.asked не отправляется', async () => {
  store.update((s) => { s.notifications.permissions = false; });
  const before = api.calls.length;
  await bridgeBot.handleEvent({ type: 'permission.asked', data: { id: 'per_default_off', sessionID: 'ses_p1_0', action: 'bash', resources: ['rm -rf /tmp/x'] } });
  await sleep(900);
  assert.equal(messagesSentSince(before).length, 0);
  assert.equal(store.state.pendingPermissions.per_default_off, undefined);
});

await test('permission.asked отменяется, если permission.replied пришёл во время задержки', async () => {
  store.update((s) => { s.notifications.permissions = true; });
  const id = 'per_auto_cancel';
  const before = api.calls.length;
  await bridgeBot.handleEvent({ type: 'permission.asked', data: { id, sessionID: 'ses_p1_0', action: 'edit', resources: ['a.txt'] } });
  await sleep(150);
  assert.equal(messagesSentSince(before).length, 0, 'сообщение ещё не должно уйти во время задержки');
  await bridgeBot.handleEvent({ type: 'permission.replied', data: { sessionID: 'ses_p1_0', requestID: id, reply: 'once' } });
  await sleep(900);
  assert.equal(messagesSentSince(before).length, 0, 'после быстрого авторазрешения сообщение не отправляется');
  assert.equal(store.state.pendingPermissions[id], undefined);
  assert.equal(bridgeBot.permissionPending.size, 0);
});

await test('taskCompleted=false подавляет уведомление о завершении задачи', async () => {
  setNotify({ permissions: true, taskCompleted: false, errors: true });
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = 'ses_p1_0';
  bridgeBot.turns.clear();
  await sendText('задача с выключенным taskCompleted');
  const before = api.calls.length;
  await bridgeBot.handleEvent({ type: 'session.text.ended', data: { sessionID: 'ses_p1_0', assistantMessageID: 'm_tc', ordinal: 0, text: 'скрытый ответ' } });
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p1_0' } });
  await sleep(80);
  assert.equal(api.calls.filter((c) => c.seq > before && c.method === 'sendMessage' && /скрытый ответ/.test(c.payload.text || '')).length, 0);
  assert.equal(bridgeBot.turns.size, 0);
});

await test('taskCompleted=true добавляет кнопку «Открыть Mini App»', async () => {
  setNotify({ taskCompleted: true });
  store.state.activeSessionId = 'ses_p1_0';
  bridgeBot.turns.clear();
  await sendText('задача с кнопкой Mini App');
  const before = api.calls.length;
  await bridgeBot.handleEvent({ type: 'session.text.ended', data: { sessionID: 'ses_p1_0', assistantMessageID: 'm_ma', ordinal: 0, text: 'ответ с кнопкой' } });
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p1_0' } });
  await sleep(80);
  const msg = api.calls.find((c) => c.seq > before && c.method === 'sendMessage' && c.payload.text === 'ответ с кнопкой');
  assert.ok(msg, 'ответ отправлен');
  assert.ok(buttonsOf(msg).some((b) => b.web_app && /Открыть Mini App/.test(b.text || '') && /^https:\/\//.test(b.web_app.url || '')), 'кнопка Mini App');
});

await test('errors=false подавляет ошибки выполнения и session.error', async () => {
  setNotify({ errors: false, taskCompleted: true });
  store.state.activeSessionId = 'ses_p1_0';
  bridgeBot.turns.clear();
  await sendText('задача с ошибкой');
  const before = api.calls.length;
  await bridgeBot.handleEvent({ type: 'session.execution.failed', data: { sessionID: 'ses_p1_0', error: { message: 'модель упала' } } });
  await bridgeBot.handleEvent({ type: 'session.error', data: { sessionID: 'ses_p1_0', error: { message: 'сбой сессии' } } });
  await sleep(80);
  const texts = api.calls.filter((c) => c.seq > before && c.method === 'sendMessage').map((c) => c.payload.text || '');
  assert.ok(!texts.some((t) => /Ошибка/.test(t)), 'ошибок быть не должно: ' + JSON.stringify(texts));
  await bridgeBot.handleEvent({ type: 'session.error', data: { sessionID: 'ses_p1_0', error: { message: 'сбой сессии' } } });
  await sleep(50);
  assert.ok(!api.calls.some((c) => c.seq > before && c.method === 'sendMessage' && /сбой сессии/.test(c.payload.text || '')));
  setNotify({ errors: true });
  await sendText('задача с ошибкой 2');
  const before2 = api.calls.length;
  await bridgeBot.handleEvent({ type: 'session.execution.failed', data: { sessionID: 'ses_p1_0', error: { message: 'модель снова упала' } } });
  await sleep(60);
  assert.ok(api.calls.some((c) => c.seq > before2 && c.method === 'sendMessage' && /модель снова упала/.test(c.payload.text || '')));
});

await test('userInputRequired: фильтрация question.asked и текст вопроса', async () => {
  setNotify({ userInputRequired: false });
  const before = api.calls.length;
  await bridgeBot.handleEvent({ type: 'question.asked', data: { id: 'q_off', sessionID: 'ses_p1_0', questions: [{ header: 'Выбор', question: 'Продолжить?' }] } });
  await sleep(60);
  assert.equal(messagesSentSince(before).length, 0);
  setNotify({ userInputRequired: true });
  await bridgeBot.handleEvent({
    type: 'question.asked',
    data: { id: 'q_on', sessionID: 'ses_p1_0', questions: [{ header: 'Подтвердите план', question: 'Запускать миграцию?', options: [{ label: 'Да' }, { label: 'Нет' }] }] },
  });
  await sleep(60);
  const sent = messagesSentSince(before);
  assert.equal(sent.length, 1);
  assert.match(sent[0].payload.text, /Подтвердите план/);
  assert.match(sent[0].payload.text, /Запускать миграцию\?/);
  assert.match(sent[0].payload.text, /Да/);
  assert.ok(buttonsOf(sent[0]).some((b) => /Открыть Mini App/.test(b.text || '')));
});

await test('userInputRequired: событие form.created (question tool) с полями и вариантами', async () => {
  setNotify({ userInputRequired: true });
  const before = api.calls.length;
  await bridgeBot.handleEvent({
    type: 'form.created',
    data: { form: { id: 'frm_q_test', sessionID: 'ses_p1_0', title: 'Questions', metadata: { kind: 'question' }, fields: [{ key: 'q0', title: 'Вход в GitHub', description: 'Введите код?', type: 'string', options: [{ value: 'Готово', label: 'Готово' }, { value: 'Отмена', label: 'Отмена', description: 'Не сейчас' }] }] } },
  });
  await sleep(60);
  const sent = messagesSentSince(before);
  assert.equal(sent.length, 1);
  assert.match(sent[0].payload.text, /Вход в GitHub/);
  assert.match(sent[0].payload.text, /Введите код\?/);
  assert.match(sent[0].payload.text, /Готово/);
  assert.ok(buttonsOf(sent[0]).some((b) => /Открыть Mini App/.test(b.text || '')));
  const beforeDup = api.calls.length;
  await bridgeBot.handleEvent({ type: 'form.created', data: { form: { id: 'frm_q_test', sessionID: 'ses_p1_0', title: 'Questions', fields: [] } } });
  await sleep(60);
  assert.equal(messagesSentSince(beforeDup).length, 0, 'дубликат form.created игнорируется');
});

await test('userInputRequired: шум из чужих сессий/проектов игнорируется, свой проект уведомляет', async () => {
  setNotify({ userInputRequired: true, onlyWhenWebAppClosed: false });
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = 'ses_p1_0';
  const before = api.calls.length;
  // Сессия другого проекта (например, UI-тесты или другой проект на ПК) — уведомлять нельзя
  await bridgeBot.handleEvent({
    type: 'form.created',
    data: { form: { id: 'frm_foreign', sessionID: 'ses_p2_0', title: 'Questions', metadata: { kind: 'question', tool: { id: 'call_foreign' } }, fields: [{ key: 'q0', title: 'Чужой вопрос', type: 'string', options: [{ value: 'A', label: 'A' }] }] } },
  });
  await bridgeBot.handleEvent({ type: 'question.asked', data: { id: 'q_foreign', sessionID: 'ses_p2_0', question: 'Чужой вопрос 2' } });
  await sleep(80);
  assert.equal(messagesSentSince(before).length, 0, 'уведомления из чужого проекта не отправляются');
  // Сессия активного проекта — уведомление отправляется
  await bridgeBot.handleEvent({
    type: 'form.created',
    data: { form: { id: 'frm_own_project', sessionID: 'ses_p1_1', title: 'Questions', metadata: { kind: 'question', tool: { id: 'call_own' } }, fields: [{ key: 'q0', title: 'Свой вопрос', type: 'string', options: [{ value: 'A', label: 'A' }] }] } },
  });
  await sleep(80);
  const sent = messagesSentSince(before);
  assert.equal(sent.length, 1);
  assert.match(sent[0].payload.text, /Свой вопрос/);
});

await test('userInputRequired: question.asked + form.created по одному вызову инструмента не дублируются', async () => {
  setNotify({ userInputRequired: true, onlyWhenWebAppClosed: false });
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = 'ses_p1_0';
  const before = api.calls.length;
  await bridgeBot.handleEvent({ type: 'question.asked', data: { id: 'q_dup_tool', sessionID: 'ses_p1_0', metadata: { tool: { id: 'call_dup_same' } }, questions: [{ header: 'Дубль', question: 'Один раз?' }] } });
  await bridgeBot.handleEvent({ type: 'form.created', data: { form: { id: 'frm_dup_tool', sessionID: 'ses_p1_0', title: 'Questions', metadata: { kind: 'question', tool: { id: 'call_dup_same' } }, fields: [{ key: 'q0', title: 'Дубль', type: 'string' }] } } });
  await sleep(80);
  assert.equal(messagesSentSince(before).length, 1, 'одно уведомление на один вызов question');
});

await test('permission.asked и session.error из чужого проекта не уведомляют', async () => {
  setNotify({ permissions: true, errors: true, onlyWhenWebAppClosed: false });
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = 'ses_p1_0';
  const before = api.calls.length;
  await bridgeBot.handleEvent({ type: 'permission.asked', data: { id: 'per_foreign', sessionID: 'ses_p2_0', action: 'bash', resources: ['rm -rf /tmp/x'] } });
  await bridgeBot.handleEvent({ type: 'session.error', data: { sessionID: 'ses_p2_0', error: { message: 'чужой сбой' } } });
  await sleep(900);
  assert.equal(messagesSentSince(before).length, 0, 'чужие разрешения и ошибки не шлются');
  assert.equal(store.state.pendingPermissions.per_foreign, undefined);
  setNotify(DEFAULT_NOTIFY);
});

await test('taskCompleted: завершение сессии не из Telegram (WebApp/ПК) в активном проекте уведомляет', async () => {
  setNotify({ taskCompleted: true, errors: true, onlyWhenWebAppClosed: false });
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = 'ses_p1_0';
  bridgeBot.turns.clear();
  bridgeBot.passiveTexts.clear();
  const before = api.calls.length;
  await bridgeBot.handleEvent({ type: 'session.execution.started', data: { sessionID: 'ses_p1_1' } });
  await bridgeBot.handleEvent({ type: 'session.text.ended', data: { sessionID: 'ses_p1_1', assistantMessageID: 'm_passive', ordinal: 0, text: 'ответ из WebApp' } });
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p1_1' } });
  await sleep(80);
  const sent = messagesSentSince(before).filter((c) => c.payload.text && c.payload.text.includes('ответ из WebApp'));
  assert.equal(sent.length, 1, 'должно прийти одно уведомление о завершении');
  assert.match(sent[0].payload.text, /Сессия/);
  assert.ok(buttonsOf(sent[0]).some((b) => /Открыть Mini App/.test(b.text || '')));
  assert.equal(bridgeBot.passiveTexts.has('ses_p1_1'), false);
  // taskCompleted=false подавляет пассивные уведомления
  setNotify({ taskCompleted: false });
  const beforeOff = api.calls.length;
  await bridgeBot.handleEvent({ type: 'session.execution.started', data: { sessionID: 'ses_p1_3' } });
  await bridgeBot.handleEvent({ type: 'session.text.ended', data: { sessionID: 'ses_p1_3', assistantMessageID: 'm_off', ordinal: 0, text: 'не должно уйти' } });
  await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p1_3' } });
  await sleep(60);
  assert.equal(messagesSentSince(beforeOff).length, 0);
  setNotify(DEFAULT_NOTIFY);
});

await test('taskCompleted: пассивное завершение — fallback из истории; чужие сессии не уведомляют', async () => {
  setNotify({ taskCompleted: true, errors: true, onlyWhenWebAppClosed: false });
  store.state.activeProjectDir = PROJECT_DIR;
  store.state.activeSessionId = 'ses_p1_0';
  bridgeBot.turns.clear();
  const origList = stub.listMessages;
  stub.listMessages = async (sid) => sid === 'ses_p1_2'
    ? { items: [
        { id: 'm2', type: 'assistant', content: [{ type: 'text', text: 'fallback из истории' }] },
        { id: 'm1', type: 'user', content: [{ type: 'text', text: 'вопрос' }] },
      ], cursor: null }
    : { items: [], cursor: null };
  try {
    const before = api.calls.length;
    await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p1_2' } });
    await sleep(80);
    const sent = messagesSentSince(before);
    assert.equal(sent.length, 1);
    assert.match(sent[0].payload.text, /fallback из истории/);
    // чужая сессия (другой проект) — тишина
    const beforeForeign = api.calls.length;
    await bridgeBot.handleEvent({ type: 'session.execution.started', data: { sessionID: 'ses_p2_0' } });
    await bridgeBot.handleEvent({ type: 'session.text.ended', data: { sessionID: 'ses_p2_0', assistantMessageID: 'm_f', ordinal: 0, text: 'чужой ответ' } });
    await bridgeBot.handleEvent({ type: 'session.execution.succeeded', data: { sessionID: 'ses_p2_0' } });
    await sleep(80);
    assert.equal(messagesSentSince(beforeForeign).length, 0, 'сессия другого проекта не уведомляет');
    setNotify(DEFAULT_NOTIFY);
  } finally {
    stub.listMessages = origList;
  }
});

await test('onlyWhenWebAppClosed: при активном SSE-клиенте WebApp уведомления не шлются', async () => {
  setNotify({ onlyWhenWebAppClosed: true, userInputRequired: true, errors: true });
  const prevProvider = bridgeBot.getWebAppClientCount;
  bridgeBot.getWebAppClientCount = () => 1;
  try {
    const before = api.calls.length;
    await bridgeBot.handleEvent({ type: 'question.asked', data: { id: 'q_webapp_open', sessionID: 'ses_p1_0', question: 'Вопрос при открытом WebApp' } });
    await sleep(60);
    assert.equal(messagesSentSince(before).length, 0);
    bridgeBot.getWebAppClientCount = () => 0;
    await bridgeBot.handleEvent({ type: 'question.asked', data: { id: 'q_webapp_closed', sessionID: 'ses_p1_0', question: 'Вопрос при закрытом WebApp' } });
    await sleep(60);
    assert.equal(messagesSentSince(before).length, 1);
    assert.match(lastText(), /Вопрос при закрытом WebApp/);
  } finally {
    bridgeBot.getWebAppClientCount = prevProvider;
    setNotify({ onlyWhenWebAppClosed: false });
  }
});

await test('errors: уведомления об обрыве/смене HTTPS-ссылки туннеля', async () => {
  setNotify({ errors: true, onlyWhenWebAppClosed: false });
  bridgeBot.tunnelUrlSeen = false;
  bridgeBot.lastTunnelUrl = null;
  const before = api.calls.length;
  await bridgeBot.notifyTunnelUrlChange('https://one.trycloudflare.com', '', { status: 'active' });
  assert.equal(messagesSentSince(before).length, 0, 'первичный URL не считается сменой');
  await bridgeBot.notifyTunnelUrlChange('https://two.trycloudflare.com', 'https://one.trycloudflare.com', { status: 'active' });
  assert.equal(messagesSentSince(before).length, 1);
  assert.match(lastText(), /изменилась/);
  assert.match(lastText(), /one\.trycloudflare\.com/);
  assert.match(lastText(), /two\.trycloudflare\.com/);
  await bridgeBot.notifyTunnelUrlChange('', 'https://two.trycloudflare.com', { status: 'error', lastError: 'процесс завершился' });
  assert.equal(messagesSentSince(before).length, 2);
  assert.match(lastText(), /недоступен/);
  assert.match(lastText(), /процесс завершился/);
  setNotify({ errors: false });
  await bridgeBot.notifyTunnelUrlChange('https://three.trycloudflare.com', '', { status: 'active' });
  assert.equal(messagesSentSince(before).length, 2);
  setNotify({ errors: true });
});

await test('/notify: меню с 5 переключателями, toggle сохраняет в state.json и редактирует сообщение', async () => {
  setNotify(DEFAULT_NOTIFY);
  const before = api.calls.length;
  await sendText('/notify');
  const menu = lastCall('sendMessage');
  assert.match(menu.payload.text, /Уведомления в Telegram/);
  const btns = buttonsOf(menu);
  assert.equal(btns.length, 5);
  assert.ok(btns.some((b) => b.callback_data === 'ntf:t:permissions' && /❌ Выкл/.test(b.text || '')));
  assert.ok(btns.some((b) => b.callback_data === 'ntf:t:errors' && /✅ Вкл/.test(b.text || '')));
  const menuId = menu.resultMessageId;
  await pressButton(menuId, 'ntf:t:permissions', ALLOWED, menu.payload.text);
  assert.equal(store.state.notifications.permissions, true);
  const edit = lastCall('editMessageText');
  assert.equal(edit.payload.message_id, menuId);
  assert.ok(buttonsOf(edit).some((b) => b.callback_data === 'ntf:t:permissions' && /✅ Вкл/.test(b.text || '')));
  const saved = JSON.parse(await fsp.readFile(statePath, 'utf8'));
  assert.equal(saved.notifications.permissions, true);
  await pressButton(menuId, 'ntf:t:permissions', ALLOWED, edit.payload.text);
  assert.equal(store.state.notifications.permissions, false);
  assert.ok(buttonsOf(lastCall('editMessageText')).some((b) => b.callback_data === 'ntf:t:permissions' && /❌ Выкл/.test(b.text || '')));
  // Алиас /notifications
  const beforeAlias = api.calls.length;
  await sendText('/notifications');
  assert.ok(messagesSentSince(beforeAlias).some((c) => /Уведомления в Telegram/.test(c.payload.text || '')));
  setNotify(DEFAULT_NOTIFY);
});

// ---------------------------------------------------------------------------
console.log(`\nИтог: ${passed} успешно, ${failures.length} ошибок`);
try { await fsp.rm(TEST_ROOT, { recursive: true, force: true }); } catch {}
server.close();
if (failures.length) {
  for (const f of failures) console.error(`\nFAILED: ${f.name}\n${f.err?.stack || f.err}`);
  process.exit(1);
}
process.exit(0);
