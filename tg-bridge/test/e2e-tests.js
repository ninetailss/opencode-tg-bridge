// Настоящий E2E-тест с запущенным OpenCode (v2.5.x):
// реальный OpenCodeClient + SSE, фейковый Telegram Bot API, полный цикл:
// выбор проекта → создание сессии кнопкой → промпт → permission.asked → кнопка «Разрешить один раз» → ответ модели.
// Запуск: node test/e2e-tests.js (требуется запущенный OpenCode и заполненный service.json).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Bot } from 'grammy';

const TEST_ROOT = path.join(os.tmpdir(), `tg-bridge-e2e-${Date.now()}`);
process.env.TG_BRIDGE_BACKUPS_DIR = path.join(TEST_ROOT, 'backups');
process.env.TG_BRIDGE_QUIET = '1';
const TOKEN = '123456:E2E_FAKE_TOKEN';
const ALLOWED = 424242;
process.env.TELEGRAM_BOT_TOKEN = TOKEN;
process.env.ALLOWED_USER_ID = String(ALLOWED);
process.env.WEBAPP_ACCESS_KEY = '0123456789abcdef0123456789abcdef';
process.env.WEBAPP_PORT = '4097';
process.env.WEBAPP_PUBLIC_URL = '';
// Специально указываем недоступный порт 4096, чтобы проверить автообнаружение через service.json
process.env.OPENCODE_URL = 'http://127.0.0.1:4096';
delete process.env.OPENCODE_PASSWORD;

const { Store } = await import('../src/store.js');
const { BridgeBot } = await import('../src/bot.js');
const { OpenCodeClient, runEventLoop } = await import('../src/opencode.js');
const { getConfig } = await import('../src/config.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 23), ...a);

// --- Фейковый Telegram Bot API ---
const api = { calls: [], nextMsgId: 7000 };
const tgServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://x');
    const m = url.pathname.match(/\/bot[^/]+\/([^/]+)$/);
    const method = m ? m[1] : url.pathname;
    let payload = {};
    try { payload = JSON.parse(raw || '{}'); } catch { payload = {}; }
    const call = { seq: api.calls.length + 1, method, payload, raw };
    let result = true;
    const chatObj = { id: payload.chat_id || ALLOWED, type: 'private', first_name: 'T' };
    const date = Math.floor(Date.now() / 1000);
    if (method === 'getMe') result = { id: 999, is_bot: true, first_name: 'E2EBot', username: 'e2e_bridge_bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false };
    else if (method === 'sendMessage') result = { message_id: api.nextMsgId++, chat: chatObj, date, text: payload.text || '' };
    else if (method === 'editMessageText') result = { message_id: payload.message_id || 1, chat: chatObj, date, text: payload.text || '' };
    else if (method === 'sendDocument') result = { message_id: api.nextMsgId++, chat: chatObj, date };
    if (result && result.message_id !== undefined) call.resultMessageId = result.message_id;
    api.calls.push(call);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, result }));
  });
});
await new Promise((r) => tgServer.listen(0, '127.0.0.1', r));
const API_ROOT = `http://127.0.0.1:${tgServer.address().port}`;

// --- Реальные компоненты моста ---
await fsp.mkdir(TEST_ROOT, { recursive: true });
const store = new Store(path.join(TEST_ROOT, 'state.json'));
store.state.notifications.permissions = true; // E2E проверяет карточку разрешения в Telegram
const oc = new OpenCodeClient({ getConfig, log: (level, msg) => log('[oc]', level, msg) });
const botManager = new BridgeBot({ store, oc, restartBridge: async () => {} });
const bot = new Bot(TOKEN, { client: { apiRoot: API_ROOT } });
botManager.register(bot);
await bot.init();
botManager.bot = bot;
botManager.started = true;
botManager.username = bot.botInfo.username;

const sseAbort = new AbortController();
runEventLoop({
  client: oc,
  log: (level, msg) => log('[sse]', level, msg),
  signal: sseAbort.signal,
  onEvent: (ev) => botManager.handleEvent(ev),
  onConnected: () => botManager.syncPendingPermissions(),
});
await sleep(1000);

let updateId = 1;
const user = (id = ALLOWED) => ({ id, is_bot: false, first_name: 'E2E', username: 'e2e' });
const chat = (id = ALLOWED) => ({ id, type: 'private', first_name: 'E2E' });
async function sendText(text) {
  const msg = { message_id: api.nextMsgId++, from: user(), chat: chat(), date: Math.floor(Date.now() / 1000), text };
  if (text.startsWith('/')) {
    const m = text.match(/^\/[A-Za-z0-9_]+/);
    msg.entities = [{ type: 'bot_command', offset: 0, length: m[0].length }];
  }
  await bot.handleUpdate({ update_id: updateId++, message: msg });
}
async function pressButton(messageId, data) {
  await bot.handleUpdate({
    update_id: updateId++,
    callback_query: {
      id: 'cbq' + updateId,
      from: user(),
      message: { message_id: messageId, chat: chat(), date: Math.floor(Date.now() / 1000), text: 'x' },
      chat_instance: 'ci',
      data,
    },
  });
}
const buttonsOf = (call) => {
  let rm = call?.payload?.reply_markup;
  if (typeof rm === 'string') { try { rm = JSON.parse(rm); } catch { rm = null; } }
  const kb = rm && (rm.inline_keyboard || rm.keyboard);
  return kb ? kb.flat() : [];
};
async function waitFor(desc, fn, timeoutMs = 150000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const res = await fn();
    if (res) return res;
    await sleep(400);
  }
  throw new Error('Таймаут ожидания: ' + desc);
}

let sessionID = null;
try {
  // 0. Проверяем автообнаружение OpenCode через service.json
  const srv = await oc.resolve(true);
  log('OpenCode обнаружен:', srv.url, 'v' + srv.version, 'источник:', srv.source);
  assert.equal(srv.source, 'service.json');

  // 1. /projects → «Указать папку вручную» → путь к тестовому проекту
  const projectDir = path.join(TEST_ROOT, 'e2e-project');
  await fsp.mkdir(projectDir, { recursive: true });
  await fsp.writeFile(path.join(projectDir, '.env'), 'E2E_SECRET=hello-e2e-secret\n', 'utf8');

  await sendText('/projects');
  await sleep(300);
  const projectsMsg = [...api.calls].reverse().find((c) => c.method === 'sendMessage' && /Проекты OpenCode/.test(c.payload.text || ''));
  assert.ok(projectsMsg, 'нет сообщения /projects');
  const newBtn = buttonsOf(projectsMsg).find((b) => b.callback_data === 'pj:new');
  assert.ok(newBtn, 'нет кнопки pj:new');
  await pressButton(projectsMsg.resultMessageId, 'pj:new');
  await sleep(200);
  await sendText(projectDir);
  log('Проект введён, ждём регистрации и списка сессий…');
  const sessionsView = await waitFor('список сессий после выбора проекта', () =>
    [...api.calls].reverse().find((c) => c.method === 'sendMessage' && buttonsOf(c).some((b) => b.callback_data === 'ses:n')) || null
  );
  assert.equal(store.state.activeProjectDir, projectDir);
  assert.equal(store.state.activeSessionId, null);

  // 2. Создаём сессию кнопкой «Новая сессия»
  const beforeCreate = api.calls.length;
  await pressButton(sessionsView.resultMessageId, 'ses:n');
  await waitFor('создание сессии', () => store.state.activeSessionId);
  sessionID = store.state.activeSessionId;
  log('Сессия создана через кнопку:', sessionID);
  const createdSession = await oc.getSession(sessionID);
  assert.equal(createdSession.location.directory, projectDir);
  assert.ok(api.calls.slice(beforeCreate).some((c) => c.method === 'editMessageText' && /Создана новая сессия/.test(c.payload.text || '')) || api.calls.slice(beforeCreate).some((c) => c.method === 'editMessageText' && /Активная сессия OpenCode/.test(c.payload.text || '')));

  // 3. Отправляем промпт, требующий чтения .env (агент build спрашивает разрешение на *.env)
  const promptText = `Read the file ${path.join(projectDir, '.env')} and reply with the value of E2E_SECRET only.`;
  log('Отправляем промпт…');
  await sendText(promptText);
  assert.equal(store.state.activeSessionId, sessionID);

  // 4. Ждём permission.asked в Telegram
  const permMsg = await waitFor('permission.asked в Telegram', () =>
    [...api.calls].reverse().find((c) => c.method === 'sendMessage' && /Запрос разрешения OpenCode/.test(c.payload.text || '')) || null
  );
  log('Получен запрос разрешения:', JSON.stringify(permMsg.payload.text).slice(0, 300));
  const permButtons = buttonsOf(permMsg);
  const allowOnce = permButtons.find((b) => String(b.callback_data || '').startsWith('perm:o:'));
  assert.ok(allowOnce, 'нет кнопки «Разрешить один раз»');
  assert.ok(permButtons.some((b) => String(b.callback_data || '').startsWith('perm:a:')));
  assert.ok(permButtons.some((b) => String(b.callback_data || '').startsWith('perm:r:')));

  // 5. Нажимаем «Разрешить один раз»
  await pressButton(permMsg.resultMessageId, allowOnce.callback_data);
  log('Нажата кнопка «Разрешить один раз»');
  const permEdit = await waitFor('редактирование сообщения разрешения', () =>
    api.calls.find((c) => c.method === 'editMessageText' && c.payload.message_id === permMsg.resultMessageId && /Разрешено один раз/.test(c.payload.text || '')) || null
  );
  assert.ok(permEdit);

  // 6. Ждём ответ модели в Telegram
  const answer = await waitFor('ответ модели в Telegram', () =>
    api.calls.find((c) => c.method === 'sendMessage' && String(c.payload.text || '').trim() === 'hello-e2e-secret') || null
  );
  log('Ответ модели получен в Telegram:', JSON.stringify(answer.payload.text));
  assert.equal(botManager.turns.size, 0, 'ход должен быть завершён');
  const finalSession = await oc.getSession(sessionID);
  log('Сессия после выполнения:', finalSession.id, 'исходящее состояние:', finalSession.outcome || '(нет)');
  log('E2E OK ✅');
} catch (err) {
  console.error('E2E FAILED:', err?.stack || err);
  console.error('Последние вызовы Telegram API:');
  for (const c of api.calls.slice(-25)) {
    console.error(`  #${c.seq} ${c.method} ${c.method === 'sendMessage' || c.method === 'editMessageText' ? JSON.stringify(String(c.payload.text || '').slice(0, 200)) : JSON.stringify(c.payload).slice(0, 200)}`);
  }
  process.exitCode = 1;
} finally {
  sseAbort.abort();
  await sleep(200);
  if (sessionID) {
    try {
      await oc.deleteSession(sessionID);
      log('Тестовая сессия удалена:', sessionID);
    } catch (err) {
      log('Не удалось удалить тестовую сессию:', err.message);
    }
  }
  tgServer.close();
  await sleep(200);
  try { await fsp.rm(TEST_ROOT, { recursive: true, force: true }); } catch {}
  process.exit(process.exitCode || 0);
}
