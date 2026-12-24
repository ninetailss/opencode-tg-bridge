// Telegram-бот моста: строгий whitelist, файловый менеджер, команды OpenCode,
// приём ответов модели и запросов разрешений через SSE-события.
import { Bot, InputFile, InlineKeyboard, GrammyError, HttpError } from 'grammy';
import fsp from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { getConfig, APP_VERSION } from './config.js';
import { log as writeLog } from './logger.js';
import { humanSize, splitMessage, truncate, oneLine, relativeTime, formatDuration, formatDateTime, plainFromMarkdown } from './formatting.js';
import * as files from './files.js';
import { prepareTelegramAgent } from './telegram-net.js';
import { NOTIFICATION_KEYS, normalizeNotifications } from './notifications.js';

const EXPLORER_PAGE_SIZE = 8;
const PROJECTS_PAGE_SIZE = 6;
const SESSIONS_PAGE_SIZE = 6;
const INPUT_TTL_MS = 30 * 60 * 1000;
const UPLOAD_TTL_MS = 15 * 60 * 1000;
const DELETE_TTL_MS = 15 * 60 * 1000;
const PERMISSION_TTL_MS = 24 * 60 * 60 * 1000;
export const PERMISSION_NOTIFY_DELAY_MS = 800;

const NOTIFY_LABELS_RU = {
  permissions: 'Запросы разрешений',
  taskCompleted: 'Завершение задач',
  userInputRequired: 'Вопросы и подтверждения',
  errors: 'Ошибки и туннель',
  onlyWhenWebAppClosed: 'Только при закрытом WebApp',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isExpired = (rec, ttl) => !rec || !rec.createdAt || Date.now() - rec.createdAt > ttl;

function errorText(err) {
  if (!err) return 'неизвестная ошибка';
  if (err instanceof GrammyError) return `Telegram API: ${err.description || err.message}`;
  const base = String(err.message || err);
  const code = err.cause && err.cause.code ? String(err.cause.code) : '';
  return code && !base.includes(code) ? `${base} (${code})` : base;
}

/** Строит InlineKeyboard из двумерного массива кнопок { label, data | url | webApp }. */
function makeKeyboard(rows) {
  const kb = new InlineKeyboard();
  let first = true;
  for (const row of rows || []) {
    const buttons = (row || []).filter(Boolean);
    if (!buttons.length) continue;
    if (!first) kb.row();
    first = false;
    for (const b of buttons) {
      if (b.webApp) kb.webApp(b.label, b.webApp);
      else if (b.url) kb.url(b.label, b.url);
      else kb.text(b.label, b.data);
    }
  }
  return kb;
}

function formatStructuredError(error) {
  if (!error) return 'неизвестная ошибка';
  if (typeof error === 'string') return error;
  if (typeof error === 'object') {
    const msg = error.message || error.type;
    if (msg) return String(msg).slice(0, 1500);
    try {
      return JSON.stringify(error).slice(0, 1500);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

export class BridgeBot {
  constructor({ store, oc, restartBridge, tunnel, getPublicUrl, getWebAppClientCount, permissionDelayMs }) {
    this.store = store;
    this.oc = oc;
    this.restartBridge = restartBridge || (async () => {});
    this.tunnel = tunnel || null;
    this.publicUrlProvider = typeof getPublicUrl === 'function' ? getPublicUrl : null;
    this.getWebAppClientCount = typeof getWebAppClientCount === 'function' ? getWebAppClientCount : null;
    this.permissionDelayMs = Number.isFinite(Number(permissionDelayMs)) && Number(permissionDelayMs) >= 0
      ? Number(permissionDelayMs)
      : PERMISSION_NOTIFY_DELAY_MS;
    this.bot = null;
    this.username = null;
    this.started = false;
    this.starting = false;
    this.stopping = false;
    this.turns = new Map(); // sessionID -> { chatId, statusMessageId, texts: Map, ... }
    this.passiveTexts = new Map(); // sessionID -> Map(key -> text) для сессий, запущенных не из Telegram
    this.runningSessions = new Set();
    this.permissionInFlight = new Set();
    this.permissionPending = new Map(); // requestID -> { d, chatId, timer, cancelled, dispatched, repliedDecision }
    this.userInputSeen = new Set();
    this.lastTunnelUrl = null;
    this.tunnelUrlSeen = false;
    this.rmBusy = new Set();
    this.uploadBusy = new Set();
    this.lastToolName = new Map();
    this.startedAt = Date.now();
    this.generation = 0; // поколение запуска: stop() отменяет незавершённый start()
    this.telegramAgent = null; // https.Agent с выбранным IP api.telegram.org или HttpsProxyAgent
    this.sessionDirCache = new Map(); // sessionID -> { dir, at } для фильтрации событий по активному проекту
  }

  /**
   * Относится ли сессия к активному проекту/сессии моста.
   * OpenCode рассылает SSE-события ВСЕХ сессий (включая тесты, фоновые и другие проекты),
   * поэтому уведомления (вопросы, формы, разрешения, ошибки) шлём только по своим сессиям.
   */
  async isSessionRelevant(sessionID) {
    const sid = sessionID ? String(sessionID) : '';
    if (!sid) return false;
    const st = this.store && this.store.state ? this.store.state : {};
    if (st.activeSessionId && String(st.activeSessionId) === sid) return true;
    const activeDir = st.activeProjectDir;
    if (!activeDir) return false;
    const now = Date.now();
    const hit = this.sessionDirCache.get(sid);
    if (hit && now - hit.at < 15000) return Boolean(hit.dir) && files.samePath(hit.dir, activeDir);
    let dir = '';
    try {
      const ses = await this.oc.getSession(sid);
      dir = (ses && ((ses.location && ses.location.directory) || ses.directory)) || '';
    } catch {}
    // Негативный кэш короче (3 с), чтобы временный сбой getSession не глушил уведомления надолго
    this.sessionDirCache.set(sid, { dir, at: dir ? now : now - 12000 });
    if (this.sessionDirCache.size > 300) {
      for (const [k, v] of this.sessionDirCache) {
        if (now - v.at > 60000) this.sessionDirCache.delete(k);
      }
    }
    return Boolean(dir) && files.samePath(dir, activeDir);
  }

  log(level, message, meta) {
    writeLog(level, `[bot] ${message}`, meta);
  }

  get allowedId() {
    return Number(process.env.ALLOWED_USER_ID);
  }

  get chatId() {
    const n = this.allowedId;
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  isRunning() {
    return this.started && Boolean(this.bot);
  }

  // -------------------------------------------------------------------------
  // Жизненный цикл бота
  // -------------------------------------------------------------------------

  async start() {
    if (this.started || this.starting) return this.started;
    const cfg = getConfig();
    if (!cfg.token || !Number.isFinite(cfg.allowedUserId) || cfg.allowedUserId <= 0) {
      this.log('WARN', 'Telegram-бот не запущен: заполните TELEGRAM_BOT_TOKEN и ALLOWED_USER_ID в .env');
      return false;
    }
    this.starting = true;
    this.stopping = false;
    const generation = ++this.generation;
    let bot;
    try {
      // Подбираем рабочий IP для api.telegram.org (или прокси из TELEGRAM_PROXY_URL)
      const netInfo = await prepareTelegramAgent({
        token: cfg.token,
        proxyUrl: cfg.telegramProxyUrl,
        envIp: cfg.telegramApiIp,
        log: (level, msg) => this.log(level, msg),
      });
      if (generation !== this.generation) {
        this.log('INFO', 'Запуск Telegram-бота отменён: настройки изменились во время подготовки сети');
        return false;
      }
      this.telegramAgent = netInfo.agent || null;
      // Таймаут HTTP-запросов к Telegram: 20 с (по умолчанию в grammy 500 с — слишком долго при недоступной сети)
      const clientOptions = { timeoutSeconds: 20 };
      if (this.telegramAgent) clientOptions.baseFetchConfig = { agent: this.telegramAgent };
      bot = new Bot(cfg.token, { client: clientOptions });
      this.register(bot);
      // grammy внутри ретраит getMe почти бесконечно — ограничиваем инициализацию 30 секундами
      const initController = new AbortController();
      const initTimer = setTimeout(() => initController.abort(), 30000);
      try {
        await bot.init(initController.signal);
      } catch (err) {
        if (initController.signal.aborted) throw new Error('таймаут инициализации Telegram (api.telegram.org недоступен)');
        throw err;
      } finally {
        clearTimeout(initTimer);
      }
      if (generation !== this.generation) {
        this.log('INFO', 'Запуск Telegram-бота отменён: настройки изменились во время инициализации');
        return false;
      }
      this.bot = bot;
      this.username = bot.botInfo?.username || null;
      this.started = true;
      await bot.api
        .setMyCommands([
          { command: 'start', description: 'Запуск и справка' },
          { command: 'help', description: 'Список команд' },
          { command: 'projects', description: 'Проекты OpenCode' },
          { command: 'sessions', description: 'Сессии OpenCode' },
          { command: 'status', description: 'Статус моста и OpenCode' },
          { command: 'stop', description: 'Прервать выполнение в OpenCode' },
          { command: 'files', description: 'Файловый менеджер ПК' },
          { command: 'read', description: 'Прочитать или скачать файл' },
          { command: 'write', description: 'Перезаписать файл следующим сообщением' },
          { command: 'append', description: 'Дописать текст в конец файла' },
          { command: 'mkdir', description: 'Создать папку' },
          { command: 'mv', description: 'Переместить: <откуда> | <куда>' },
          { command: 'cp', description: 'Копировать: <откуда> | <куда>' },
          { command: 'rm', description: 'Удалить файл или папку (с подтверждением)' },
          { command: 'cancel', description: 'Отменить текущий режим ввода' },
          { command: 'webapp', description: 'Web App и ссылка для Safari' },
          { command: 'app', description: 'Алиас /webapp — открыть приложение' },
          { command: 'tunnel', description: 'Статус HTTPS-туннеля и переподключение' },
          { command: 'notify', description: 'Настройки уведомлений в Telegram' },
          { command: 'restart_bridge', description: 'Перезапустить мост' },
        ])
        .catch((err) => this.log('WARN', 'setMyCommands: ' + errorText(err)));
      await this.syncMenuButton().catch((err) => this.log('WARN', 'syncMenuButton: ' + errorText(err)));
      if (generation !== this.generation) {
        try {
          await bot.stop();
        } catch {}
        return false;
      }

      const startPromise = bot.start({
        allowed_updates: ['message', 'callback_query'],
        timeout: 10, // long polling: 10 с (меньше клиентского таймаута 20 с)
        onStart: (info) => this.log('INFO', `Telegram-бот запущен: @${info.username || '?'}`),
      });
      startPromise
        .then(() => {
          if (this.generation === generation && this.bot === bot) {
            this.log('WARN', 'Polling Telegram остановился');
            this.started = false;
            this.bot = null;
          }
        })
        .catch((err) => {
          if (this.generation === generation && this.bot === bot) {
            this.log('ERROR', 'Ошибка polling Telegram: ' + errorText(err));
            this.started = false;
            this.bot = null;
          }
        });
      this.log('INFO', `Telegram-бот инициализирован: @${this.username || '?'} (разрешён ID ${cfg.allowedUserId})`);
      return true;
    } catch (err) {
      if (generation === this.generation) {
        this.log('ERROR', 'Не удалось запустить Telegram-бота: ' + errorText(err));
        this.started = false;
        this.bot = null;
      }
      return false;
    } finally {
      if (generation === this.generation) this.starting = false;
    }
  }

  async stop() {
    this.generation++; // отменяет незавершённый start()
    this.starting = false;
    this.stopping = true;
    for (const entry of this.permissionPending.values()) {
      entry.cancelled = true;
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
    }
    this.permissionPending.clear();
    this.passiveTexts.clear();
    const bot = this.bot;
    this.bot = null;
    this.started = false;
    if (!bot) {
      this.stopping = false;
      return;
    }
    try {
      await Promise.race([bot.stop(), sleep(2500)]);
    } catch (err) {
      this.log('WARN', 'bot.stop: ' + errorText(err));
    } finally {
      this.stopping = false;
    }
  }

  // -------------------------------------------------------------------------
  // Регистрация обработчиков
  // -------------------------------------------------------------------------

  register(bot) {
    // 1. СТРОГИЙ БЕЛЫЙ СПИСОК — самый верхний уровень middleware.
    // Если ALLOWED_USER_ID не заполнен или ID не совпадает, обновление полностью игнорируется.
    bot.use(async (ctx, next) => {
      const allowed = Number(process.env.ALLOWED_USER_ID);
      if (!Number.isFinite(allowed) || allowed <= 0) return; // .env не заполнен — молчим
      if (ctx.from?.id !== allowed) return; // пользователь не в белом списке — молчим
      const text = ctx.message?.text;
      if (typeof text === 'string' && text.startsWith('/')) {
        this.log('INFO', `Команда ${text.split(/\s/)[0].slice(0, 40)} от ${ctx.from.id}`);
      }
      await next();
    });

    bot.catch((err) => {
      const ctx = err.ctx;
      if (ctx?.from?.id !== Number(process.env.ALLOWED_USER_ID)) return;
      this.log('ERROR', `Ошибка обработки апдейта: ${errorText(err.error)}`, err.error);
    });

    const cmd = (name, fn) => {
      bot.command(name, async (ctx) => {
        try {
          await fn(ctx);
        } catch (err) {
          await this.handleCommandError(ctx, err);
        }
      });
    };

    cmd('start', (ctx) => this.cmdHelp(ctx));
    cmd('help', (ctx) => this.cmdHelp(ctx));
    cmd('projects', (ctx) => this.cmdProjects(ctx));
    cmd('sessions', (ctx) => this.cmdSessions(ctx));
    cmd('status', (ctx) => this.cmdStatus(ctx));
    cmd('stop', (ctx) => this.cmdStop(ctx));
    cmd('cancel', (ctx) => this.cmdCancel(ctx));
    cmd('files', (ctx) => this.cmdFiles(ctx));
    cmd('read', (ctx) => this.cmdRead(ctx));
    cmd('write', (ctx) => this.cmdWrite(ctx));
    cmd('append', (ctx) => this.cmdAppend(ctx));
    cmd('mkdir', (ctx) => this.cmdMkdir(ctx));
    cmd('mv', (ctx) => this.cmdMv(ctx));
    cmd('cp', (ctx) => this.cmdCp(ctx));
    cmd('rm', (ctx) => this.cmdRm(ctx));
    cmd('webapp', (ctx) => this.cmdWebapp(ctx));
    cmd('app', (ctx) => this.cmdWebapp(ctx));
    cmd('tunnel', (ctx) => this.cmdTunnel(ctx));
    cmd('notify', (ctx) => this.cmdNotify(ctx));
    cmd('notifications', (ctx) => this.cmdNotify(ctx));
    cmd('restart_bridge', (ctx) => this.cmdRestartBridge(ctx));

    bot.on('message:text', async (ctx) => {
      try {
        await this.handleText(ctx);
      } catch (err) {
        await this.handleCommandError(ctx, err);
      }
    });

    bot.on('message:document', async (ctx) => {
      try {
        await this.handleDocument(ctx);
      } catch (err) {
        await this.handleCommandError(ctx, err);
      }
    });

    bot.on('message', async (ctx) => {
      try {
        if (ctx.message.document || ctx.message.text) return;
        await ctx.reply('Поддерживаются текстовые сообщения и документы (файлы). Голосовые, фото и стикеры не обрабатываются.');
      } catch (err) {
        this.log('DEBUG', 'fallback message: ' + errorText(err));
      }
    });

    bot.on('callback_query:data', async (ctx) => {
      try {
        await this.handleCallback(ctx);
      } catch (err) {
        this.log('ERROR', `Ошибка callback: ${errorText(err)}`, err);
        await this.answer(ctx, 'Ошибка: ' + errorText(err), true);
      }
    });
  }

  async handleCommandError(ctx, err) {
    this.log('ERROR', `Ошибка команды ${ctx.message?.text?.split(/\s/)[0] || ''}: ${errorText(err)}`, err);
    if (err instanceof GrammyError && (err.error_code === 400 || err.error_code === 403)) return;
    try {
      await ctx.reply('❌ Ошибка: ' + truncate(errorText(err), 3500));
    } catch {}
  }

  // -------------------------------------------------------------------------
  // Вспомогательные отправки
  // -------------------------------------------------------------------------

  async sendPlain(chatId, text, extra) {
    if (!this.bot || !chatId) return null;
    try {
      return await this.bot.api.sendMessage(chatId, truncate(String(text ?? ''), 4096), extra);
    } catch (err) {
      this.log('WARN', 'sendMessage: ' + errorText(err));
      return null;
    }
  }

  /** Отправка длинного текста частями не длиннее 4000 символов. */
  async sendLong(chatId, text, extra) {
    if (!this.bot || !chatId) return;
    const chunks = splitMessage(String(text ?? ''), 4000);
    if (!chunks.length) return;
    const total = chunks.length;
    for (let i = 0; i < total; i++) {
      const body = total > 1 ? `[${i + 1}/${total}]\n${chunks[i]}` : chunks[i];
      const isLast = i === total - 1;
      const opts = { link_preview_options: { is_disabled: true } };
      if (isLast && extra && typeof extra === 'object') Object.assign(opts, extra);
      let attempt = 0;
      while (attempt < 3) {
        try {
          await this.bot.api.sendMessage(chatId, body, opts);
          break;
        } catch (err) {
          attempt++;
          if (err instanceof GrammyError && err.error_code === 429 && attempt < 3) {
            const wait = Math.min(30, Number(err.parameters?.retry_after) || 2);
            await sleep(wait * 1000);
            continue;
          }
          this.log('ERROR', `sendLong: не удалось отправить часть ${i + 1}/${total}: ${errorText(err)}`);
          return;
        }
      }
    }
  }

  async answer(ctx, text, showAlert = false) {
    try {
      if (text) await ctx.answerCallbackQuery({ text: truncate(text, 190), show_alert: showAlert });
      else await ctx.answerCallbackQuery();
    } catch {}
  }

  async safeEdit(ctx, text, keyboard) {
    const body = truncate(String(text ?? ''), 4096);
    const extra = keyboard ? { reply_markup: keyboard } : {};
    try {
      await ctx.editMessageText(body, extra);
    } catch (err) {
      if (/message is not modified/i.test(errorText(err))) return;
      this.log('DEBUG', 'editMessageText: ' + errorText(err));
      // Сообщение могло быть удалено/устареть — пришлём новое
      try {
        if (ctx.chat?.id) await this.bot.api.sendMessage(ctx.chat.id, body, extra);
      } catch {}
    }
  }

  // -------------------------------------------------------------------------
  // Команды
  // -------------------------------------------------------------------------

  helpText() {
    return [
      `🤖 OpenCode Telegram Bridge v${APP_VERSION}`,
      '',
      '💬 OpenCode',
      '/projects — выбрать рабочую папку (проект)',
      '/sessions — список сессий, переключение, создание новой',
      '/status — состояние моста и OpenCode',
      '/stop — прервать выполнение в активной сессии',
      '/webapp (и /app) — Web App в Telegram + ссылка с ключом для Safari',
      '/tunnel — статус HTTPS-туннеля, ссылка и переподключение',
      '/notify — настроить уведомления в Telegram (разрешения, задачи, вопросы, ошибки)',
      'Обычный текст отправляется как промпт в активную сессию.',
      '',
      '📁 Файлы компьютера (независимо от проектов OpenCode)',
      '/files [путь] — проводник с inline-кнопками',
      '/read <путь> — показать текст или скачать файл',
      '/write <путь> — следующее сообщение/документ перезапишет файл',
      '/append <путь> — дописать следующий текст в конец файла',
      '/mkdir <путь> — создать папку',
      '/mv <откуда> | <куда> — переместить или переименовать',
      '/cp <откуда> | <куда> — копировать',
      '/rm <путь> — удалить (только после подтверждения кнопкой)',
      '/cancel — отменить текущий режим ввода',
      '',
      '📎 Документ, отправленный при открытой папке в /files, сохраняется в неё после подтверждения.',
      '🛡 Перед перезаписью и удалением существующих файлов создаётся копия в backups/.',
      '♻️ /restart_bridge — перезапустить мост',
    ].join('\n');
  }

  async cmdHelp(ctx) {
    this.store.clearPendingInput(ctx.from.id);
    await ctx.reply(this.helpText());
  }

  async cmdCancel(ctx) {
    const uid = String(ctx.from.id);
    const changed = this.store.clearPendingInput(uid);
    let removed = 0;
    this.store.update((s) => {
      for (const [id, rec] of Object.entries(s.pendingUploads)) {
        if (String(rec.userId) === uid) {
          delete s.pendingUploads[id];
          removed++;
        }
      }
      for (const [id, rec] of Object.entries(s.pendingDeletes)) {
        if (String(rec.userId) === uid) {
          delete s.pendingDeletes[id];
          removed++;
        }
      }
    });
    await ctx.reply(changed || removed ? '✖️ Текущий режим ввода отменён.' : 'Нечего отменять.');
  }

  async cmdStatus(ctx) {
    const uid = String(ctx.from.id);
    const cfg = getConfig();
    const lines = [`🩺 Статус OpenCode Bridge v${APP_VERSION}`, ''];
    lines.push(`Мост: PID ${process.pid} · работает ${formatDuration(Date.now() - this.startedAt)}`);
    lines.push(`WebApp: порт ${cfg.port}${cfg.accessKey ? ' · ключ задан' : ' · ключ НЕ задан'} · ${this.getPublicUrl() || 'публичный HTTPS-URL не готов'}`);
    const tun = this.getTunnelInfo();
    if (tun && !cfg.publicUrl) lines.push(`Туннель: ${this.tunnelStatusRu(tun.status)} · ${tun.provider || '—'}${tun.pid ? ' · PID ' + tun.pid : ''} (/tunnel)`);
    lines.push(`Telegram: ${this.isRunning() ? '@' + (this.username || '?') : 'бот не запущен'}`);
    lines.push('');
    try {
      const srv = await this.oc.resolve(false);
      lines.push(`OpenCode: ✅ v${srv.version} · ${srv.url} (${srv.source})`);
    } catch (err) {
      lines.push(`OpenCode: ❌ ${errorText(err)}`);
    }
    lines.push(`Проект: ${this.store.state.activeProjectDir || 'не выбран'}`);
    const sid = this.store.state.activeSessionId;
    if (sid) {
      let title = sid;
      try {
        const ses = await this.oc.getSession(sid);
        title = ses?.title || sid;
      } catch {}
      let running = this.runningSessions.has(sid);
      try {
        const active = await this.oc.listActiveSessions();
        if (active && active[sid]) running = true;
      } catch {}
      lines.push(`Сессия: ${title} (${sid}) ${running ? '⏳ выполняется' : '💤 ожидает'}`);
    } else {
      lines.push('Сессия: не выбрана (первое сообщение создаст новую)');
    }
    const pw = this.store.getPendingWrites(uid);
    if (pw && !isExpired(pw, INPUT_TTL_MS)) lines.push(`Режим: ${pw.mode === 'write' ? '/write' : '/append'} → ${pw.path}`);
    if (this.store.state.pendingMkdir[uid] && !isExpired(this.store.state.pendingMkdir[uid], INPUT_TTL_MS)) lines.push('Режим: ожидается имя новой папки');
    if (this.store.state.pendingProjectPath[uid] && !isExpired(this.store.state.pendingProjectPath[uid], INPUT_TTL_MS)) lines.push('Режим: ожидается путь к папке проекта');
    await ctx.reply(truncate(lines.join('\n'), 4000));
  }

  async cmdStop(ctx) {
    const sid = this.store.state.activeSessionId;
    if (!sid) {
      await ctx.reply('Нет активной сессии OpenCode.');
      return;
    }
    const res = await this.oc.interrupt(sid);
    const interrupted = Boolean(res?.interrupted);
    await ctx.reply(interrupted ? '⏹ Выполнение в OpenCode прервано.' : 'ℹ️ Активная сессия сейчас не выполняется.');
  }

  async cmdRestartBridge(ctx) {
    this.store.clearPendingInput(ctx.from.id);
    await ctx.reply('♻️ Перезапускаю мост…');
    this.log('INFO', 'Перезапуск моста по команде /restart_bridge');
    setTimeout(() => {
      Promise.resolve(this.restartBridge('команда /restart_bridge')).catch((err) => this.log('ERROR', 'restartBridge: ' + errorText(err)));
    }, 200);
  }

  // ---- Настройки уведомлений (/notify) ----

  getNotifications() {
    return normalizeNotifications(this.store?.state?.notifications);
  }

  isWebAppOpen() {
    if (!this.getWebAppClientCount) return false;
    try {
      return Number(this.getWebAppClientCount()) > 0;
    } catch {
      return false;
    }
  }

  /** Можно ли отправлять уведомление данного типа с учётом настроек и режима «только когда WebApp закрыт». */
  shouldNotify(kind) {
    const n = this.getNotifications();
    if (!n[kind]) return false;
    if (n.onlyWhenWebAppClosed && this.isWebAppOpen()) return false;
    return true;
  }

  buildMiniAppKeyboard() {
    const base = this.getPublicUrl();
    if (!base || !/^https:\/\//i.test(base)) return null;
    return makeKeyboard([[{ label: '📱 Открыть Mini App', webApp: base + '/' }]]);
  }

  notifyMenuText() {
    const n = this.getNotifications();
    const state = (v) => (v ? '✅ Вкл' : '❌ Выкл');
    const lines = [
      '🔔 Уведомления в Telegram',
      '',
      `🔐 Запросы разрешений: ${state(n.permissions)}`,
      `✅ Завершение задач: ${state(n.taskCompleted)}`,
      `❓ Вопросы и подтверждения: ${state(n.userInputRequired)}`,
      `⚠️ Ошибки и туннель: ${state(n.errors)}`,
      '',
      `📱 Только при закрытом WebApp: ${state(n.onlyWhenWebAppClosed)}`,
    ];
    if (n.onlyWhenWebAppClosed) lines.push('   Пока открыто веб-приложение, сообщения в чат не отправляются.');
    lines.push('', 'Нажмите на кнопку, чтобы переключить. Изменения сохраняются сразу.');
    return lines.join('\n');
  }

  buildNotifyKeyboard() {
    const n = this.getNotifications();
    const state = (v) => (v ? '✅ Вкл' : '❌ Выкл');
    return makeKeyboard([
      [{ label: `🔐 Разрешения: ${state(n.permissions)}`, data: 'ntf:t:permissions' }],
      [{ label: `✅ Задачи: ${state(n.taskCompleted)}`, data: 'ntf:t:taskCompleted' }],
      [{ label: `❓ Вопросы: ${state(n.userInputRequired)}`, data: 'ntf:t:userInputRequired' }],
      [{ label: `⚠️ Ошибки: ${state(n.errors)}`, data: 'ntf:t:errors' }],
      [{ label: `📱 Только при закрытом WebApp: ${state(n.onlyWhenWebAppClosed)}`, data: 'ntf:t:onlyWhenWebAppClosed' }],
    ]);
  }

  async cmdNotify(ctx) {
    this.store.clearPendingInput(ctx.from.id);
    await ctx.reply(this.notifyMenuText(), { reply_markup: this.buildNotifyKeyboard() });
  }

  async handleNotifyCallback(ctx, parts) {
    if (parts[1] !== 't') {
      await this.answer(ctx);
      return;
    }
    const key = parts[2];
    if (!NOTIFICATION_KEYS.includes(key)) {
      await this.answer(ctx, 'Неизвестная настройка уведомлений', true);
      return;
    }
    let nextVal = false;
    this.store.update((s) => {
      const cur = normalizeNotifications(s.notifications);
      nextVal = !cur[key];
      cur[key] = nextVal;
      s.notifications = cur;
    });
    this.log('INFO', `Уведомление «${NOTIFY_LABELS_RU[key] || key}»: ${nextVal ? 'включено' : 'выключено'}`);
    await this.answer(ctx, `${nextVal ? '✅ Включено' : '❌ Выключено'}: ${NOTIFY_LABELS_RU[key] || key}`);
    await this.safeEdit(ctx, this.notifyMenuText(), this.buildNotifyKeyboard());
    if (key === 'permissions' && nextVal) void this.syncPendingPermissions();
  }

  // ---- Публичный HTTPS-URL, меню-кнопка Telegram и туннель ----

  getPublicUrl() {
    const cfg = getConfig();
    // Статический WEBAPP_PUBLIC_URL всегда имеет приоритет
    if (cfg.publicUrl) return String(cfg.publicUrl).trim().replace(/\/+$/, '');
    let url = '';
    if (this.publicUrlProvider) {
      try {
        url = this.publicUrlProvider() || '';
      } catch {
        url = '';
      }
    }
    return String(url).trim().replace(/\/+$/, '');
  }

  getTunnelInfo() {
    try {
      return this.tunnel && typeof this.tunnel.getInfo === 'function' ? this.tunnel.getInfo() : null;
    } catch {
      return null;
    }
  }

  tunnelStatusRu(status) {
    const map = {
      active: 'активен ✅',
      starting: 'запуск… ⏳',
      restarting: 'перезапуск… ⏳',
      error: 'ошибка ❌ (ожидание повтора)',
      stopped: 'остановлен',
      idle: 'не запущен',
    };
    return map[status] || String(status || '—');
  }

  /** Обновляет кнопку Menu в Telegram: web_app на актуальный HTTPS-URL либо default, если URL нет. */
  async syncMenuButton() {
    if (!this.bot || !this.started) return false;
    const chatId = this.chatId;
    if (!chatId) return false;
    const url = this.getPublicUrl();
    const httpsOk = /^https:\/\//i.test(url);
    const menuButton = httpsOk ? { type: 'web_app', text: 'OpenCode', web_app: { url: url + '/' } } : { type: 'default' };
    try {
      await this.bot.api.setChatMenuButton({ chat_id: chatId, menu_button: menuButton });
      this.log('INFO', httpsOk ? `Кнопка меню Telegram обновлена: ${url}/` : 'Кнопка меню Telegram сброшена (нет публичного HTTPS-URL)');
      return true;
    } catch (err) {
      this.log('WARN', 'setChatMenuButton: ' + errorText(err));
      return false;
    }
  }

  cmdTunnel(ctx) {
    const arg = String(ctx.match ?? '').trim().toLowerCase();
    if (['reconnect', 'restart', 'reload', 'переподключить', 'перезапустить'].includes(arg)) {
      return this.reconnectTunnel(ctx, { edit: false });
    }
    const info = this.getTunnelInfo();
    const text = truncate(this.formatTunnelStatus(info), 4000);
    return ctx.reply(text, { reply_markup: this.buildTunnelKeyboard() });
  }

  async handleTunnelCallback(ctx, parts) {
    if (parts[1] !== 'reconnect') {
      await this.answer(ctx);
      return;
    }
    await this.answer(ctx, 'Переподключаю туннель…');
    await this.reconnectTunnel(ctx, { edit: true });
  }

  buildTunnelKeyboard() {
    const cfg = getConfig();
    const base = this.getPublicUrl();
    const rows = [];
    if (base) {
      if (/^https:\/\//i.test(base)) rows.push([{ label: '📱 Открыть Web App', webApp: base + '/' }]);
      rows.push([{ label: '🌐 Открыть в Safari (с ключом)', url: `${base}/?key=${cfg.accessKey}` }]);
    }
    if (!cfg.publicUrl) rows.push([{ label: '🔄 Переподключить туннель', data: 'tun:reconnect' }]);
    return makeKeyboard(rows);
  }

  formatTunnelStatus(info) {
    const cfg = getConfig();
    const staticMode = Boolean(cfg.publicUrl);
    const lines = ['🌐 HTTPS-туннель веб-приложения', ''];
    lines.push(`Режим: ${staticMode ? 'статический WEBAPP_PUBLIC_URL (автотуннель отключён)' : 'автоматический (cloudflared → SSH Pinggy)'}`);
    if (!info) {
      lines.push('Статус: менеджер туннеля недоступен');
      const url = this.getPublicUrl();
      if (url) lines.push(`HTTPS-адрес: ${url}`);
      return lines.join('\n');
    }
    const providerLabels = {
      cloudflared: 'cloudflared (Cloudflare Quick Tunnel)',
      pinggy: 'SSH Pinggy (резервный)',
      static: 'статический WEBAPP_PUBLIC_URL',
    };
    lines.push(`Статус: ${this.tunnelStatusRu(info.status)}`);
    lines.push(`Провайдер: ${providerLabels[info.provider] || info.provider || '—'}${info.protocol ? ` [${info.protocol}]` : ''}`);
    const effectiveUrl = this.getPublicUrl() || info.url || '—';
    lines.push(`HTTPS-адрес: ${effectiveUrl}`);
    if (info.pid) lines.push(`PID процесса: ${info.pid}`);
    if (info.updatedAt) lines.push(`Обновлён: ${formatDateTime(info.updatedAt)} (${relativeTime(info.updatedAt)})`);
    if (info.retryAt && info.retryAt > Date.now() && ['restarting', 'error'].includes(info.status)) {
      lines.push(`Следующая попытка: через ${Math.max(1, Math.round((info.retryAt - Date.now()) / 1000))} с`);
    }
    if (info.lastError) lines.push(`Последняя ошибка: ${truncate(String(info.lastError), 350)}`);
    if (Array.isArray(info.attempts) && info.attempts.length) {
      lines.push('', 'Попытки:');
      for (const a of info.attempts.slice(-4)) lines.push('• ' + truncate(String(a), 240));
    }
    const base = this.getPublicUrl();
    if (base) lines.push('', `Для Safari (вход по ключу): ${base}/?key=${cfg.accessKey}`);
    return lines.join('\n');
  }

  async cmdWebapp(ctx) {
    const cfg = getConfig();
    const base = this.getPublicUrl();
    if (!base) {
      const info = this.getTunnelInfo();
      const statusText = info ? this.tunnelStatusRu(info.status) : 'менеджер туннеля не запущен';
      const errText = info && info.lastError ? `\nПоследняя ошибка: ${truncate(String(info.lastError), 300)}` : '';
      await ctx.reply(
        `⏳ Публичный HTTPS-адрес пока недоступен (туннель: ${statusText}).${errText}\n` +
          'Проверьте статус: /tunnel или переподключите: /tunnel reconnect\n\n' +
          `Локальный адрес (только на этом компьютере): http://127.0.0.1:${cfg.port}/?key=${cfg.accessKey}`
      );
      return;
    }
    const httpsOk = /^https:\/\//i.test(base);
    const safariUrl = `${base}/?key=${cfg.accessKey}`;
    const lines = ['📱 Веб-приложение OpenCode Bridge', ''];
    if (httpsOk) lines.push('Внутри Telegram (Mini App, авто-вход по initData) — кнопка «Открыть Web App» ниже.');
    else lines.push('⚠️ Публичный адрес без HTTPS — кнопка Web App в Telegram недоступна.');
    lines.push('', 'Для Safari на iPhone (вход по ключу, затем «Поделиться → На Экран „Домой“»):', safariUrl);
    lines.push('', 'Статус туннеля и переподключение: /tunnel');
    const rows = [];
    if (httpsOk) rows.push([{ label: '📱 Открыть Web App', webApp: base + '/' }]);
    rows.push([{ label: '🌐 Открыть в Safari', url: safariUrl }]);
    await ctx.reply(truncate(lines.join('\n'), 4000), { reply_markup: makeKeyboard(rows) });
  }

  async reconnectTunnel(ctx, { edit = false } = {}) {
    const cfg = getConfig();
    if (cfg.publicUrl) {
      const text = 'ℹ️ Задан статический WEBAPP_PUBLIC_URL — автоматический туннель не используется, переподключение не требуется.\n\n' + this.formatTunnelStatus(this.getTunnelInfo());
      if (edit) await this.safeEdit(ctx, truncate(text, 4096), this.buildTunnelKeyboard());
      else await ctx.reply(truncate(text, 4096), { reply_markup: this.buildTunnelKeyboard() });
      return;
    }
    if (!this.tunnel || typeof this.tunnel.forceReconnect !== 'function') {
      const text = '❌ Менеджер туннеля недоступен.';
      if (edit) await this.safeEdit(ctx, text);
      else await ctx.reply(text);
      return;
    }
    const progress =
      '⏳ Принудительно переподключаю туннель…\nПробую cloudflared (QUIC → HTTP/2), при неудаче — резервный SSH Pinggy. Это может занять до минуты.';
    if (edit) await this.safeEdit(ctx, progress, null);
    else if (this.bot && ctx.chat?.id) await this.bot.api.sendMessage(ctx.chat.id, progress);
    let info = null;
    try {
      info = await this.tunnel.forceReconnect({ timeoutMs: 60000 });
    } catch (err) {
      this.log('WARN', 'forceReconnect: ' + errorText(err));
    }
    const text = truncate(this.formatTunnelStatus(info || this.getTunnelInfo()), 4000);
    const kb = this.buildTunnelKeyboard();
    if (edit) await this.safeEdit(ctx, text, kb);
    else await ctx.reply(text, { reply_markup: kb });
  }

  async cmdProjects(ctx) {
    this.store.clearPendingInput(ctx.from.id);
    const view = await this.buildProjectsView(0);
    await ctx.reply(view.text, { reply_markup: view.keyboard });
  }

  async cmdSessions(ctx) {
    this.store.clearPendingInput(ctx.from.id);
    const dir = await this.ensureActiveProjectDir();
    const view = await this.buildSessionsView(dir, 0);
    await ctx.reply(view.text, { reply_markup: view.keyboard });
    void this.syncPendingPermissions();
  }

  // -------------------------------------------------------------------------
  // Файловые команды
  // -------------------------------------------------------------------------

  async cmdFiles(ctx) {
    const uid = String(ctx.from.id);
    this.store.clearPendingInput(uid);
    const arg = String(ctx.match ?? '').trim();
    if (!arg) {
      if (files.isWindows()) {
        const view = await this.buildDrives();
        await ctx.reply(view.text, { reply_markup: view.keyboard });
      } else {
        await this.sendExplorer(ctx.chat.id, os.homedir(), 0);
      }
      return;
    }
    const target = files.expandUserPath(arg);
    const st = await fsp.stat(target);
    if (st.isDirectory()) {
      this.store.update((s) => {
        s.explorerFolder[uid] = target;
      });
      await this.sendExplorer(ctx.chat.id, target, 0);
    } else {
      await this.sendFile(ctx.chat.id, target);
    }
  }

  async cmdRead(ctx) {
    this.store.clearPendingInput(ctx.from.id);
    const arg = String(ctx.match ?? '').trim();
    if (!arg) {
      await ctx.reply('Использование: /read <полный_путь>');
      return;
    }
    const target = files.expandUserPath(arg);
    const st = await fsp.stat(target);
    if (st.isDirectory()) {
      this.store.update((s) => {
        s.explorerFolder[String(ctx.from.id)] = target;
      });
      await this.sendExplorer(ctx.chat.id, target, 0);
      return;
    }
    await this.sendFile(ctx.chat.id, target);
  }

  async cmdWrite(ctx) {
    const uid = String(ctx.from.id);
    const arg = String(ctx.match ?? '').trim();
    this.store.clearPendingInput(uid);
    if (!arg) {
      await ctx.reply('Использование: /write <полный_путь>\nСледующее текстовое сообщение или документ перезапишет файл (создаст недостающие папки).');
      return;
    }
    const target = files.expandUserPath(arg);
    const existing = await files.statOrNull(target).catch(() => null);
    if (existing && existing.isDirectory()) {
      await ctx.reply('❌ По этому пути находится папка. Укажите путь к файлу.');
      return;
    }
    this.store.update((s) => {
      s.pendingWrites[uid] = { mode: 'write', path: target, createdAt: Date.now() };
    });
    await ctx.reply(
      `✏️ Режим перезаписи:\n${target}\n\n` +
        `Отправьте следующим сообщением текст или документ — файл будет ${existing ? 'перезаписан (старая версия сохранится в backups/)' : 'создан'}.\n` +
        '/cancel — отмена'
    );
  }

  async cmdAppend(ctx) {
    const uid = String(ctx.from.id);
    const arg = String(ctx.match ?? '').trim();
    this.store.clearPendingInput(uid);
    if (!arg) {
      await ctx.reply('Использование: /append <полный_путь>\nСледующий текст будет дописан в конец файла (с новой строки).');
      return;
    }
    const target = files.expandUserPath(arg);
    const existing = await files.statOrNull(target).catch(() => null);
    if (existing && existing.isDirectory()) {
      await ctx.reply('❌ По этому пути находится папка. Укажите путь к файлу.');
      return;
    }
    this.store.update((s) => {
      s.pendingWrites[uid] = { mode: 'append', path: target, createdAt: Date.now() };
    });
    await ctx.reply(
      `➕ Режим дописывания:\n${target}\n\n` +
        'Отправьте текст — он будет добавлен в конец файла с новой строки (файл и папки будут созданы при необходимости).\n' +
        '/cancel — отмена'
    );
  }

  async cmdMkdir(ctx) {
    this.store.clearPendingInput(ctx.from.id);
    const arg = String(ctx.match ?? '').trim();
    if (!arg) {
      await ctx.reply('Использование: /mkdir <полный_путь>');
      return;
    }
    const res = await files.mkdirSafe(arg);
    await ctx.reply(res.created ? `✅ Папка создана:\n${res.path}` : `ℹ️ Папка уже существует:\n${res.path}`);
  }

  parsePipeArgs(raw) {
    const s = String(raw ?? '');
    const idx = s.indexOf('|');
    if (idx < 0) return null;
    const from = s.slice(0, idx).trim();
    const to = s.slice(idx + 1).trim();
    if (!from || !to) return null;
    return { from, to };
  }

  async cmdMv(ctx) {
    this.store.clearPendingInput(ctx.from.id);
    const args = this.parsePipeArgs(ctx.match);
    if (!args) {
      await ctx.reply('Использование: /mv <откуда> | <куда>\nПример: /mv D:\\docs\\a.txt | D:\\docs\\b.txt');
      return;
    }
    const res = await files.movePath(args.from, args.to);
    await ctx.reply(
      `✅ Перемещено:\n${res.from}\n→ ${res.to}` + (res.backupPath ? `\n\nРезервная копия заменённого файла:\n${res.backupPath}` : '')
    );
  }

  async cmdCp(ctx) {
    this.store.clearPendingInput(ctx.from.id);
    const args = this.parsePipeArgs(ctx.match);
    if (!args) {
      await ctx.reply('Использование: /cp <откуда> | <куда>\nПример: /cp D:\\docs\\a.txt | D:\\backup\\a.txt');
      return;
    }
    const res = await files.copyPath(args.from, args.to);
    await ctx.reply(
      `✅ Скопировано:\n${res.from}\n→ ${res.to}` + (res.backupPath ? `\n\nРезервная копия заменённого файла:\n${res.backupPath}` : '')
    );
  }

  async cmdRm(ctx) {
    const uid = String(ctx.from.id);
    this.store.clearPendingInput(uid);
    const arg = String(ctx.match ?? '').trim();
    if (!arg) {
      await ctx.reply('Использование: /rm <полный_путь>\nУдаление произойдёт только после подтверждения кнопкой.');
      return;
    }
    const info = await files.previewDelete(arg);
    if (info.tooBigForBackup) {
      await ctx.reply(
        `⚠️ Удаление отменено: папка слишком большая для безопасного резервного копирования ` +
          `(${humanSize(info.bytes)}, ${info.entries} эл.; лимит ${humanSize(files.DIR_BACKUP_MAX_BYTES)}, ${files.DIR_BACKUP_MAX_ENTRIES} эл.).\n${info.path}`
      );
      return;
    }
    const id = this.store.newId();
    const details = info.isDir
      ? `папка · файлов: ${info.files} · подпапок: ${info.dirs} · ${humanSize(info.bytes)}`
      : `файл · ${humanSize(info.bytes)}`;
    const text =
      `🗑 Удаление (${info.isDir ? 'папка' : 'файл'})\n${info.path}\n${details}\n\n` +
      'Перед удалением будет создана резервная копия в backups/.\nПодтвердите удаление:';
    const kb = makeKeyboard([
      [{ label: '🗑 Подтвердить удаление', data: `rm:y:${id}` }],
      [{ label: '❌ Отмена', data: `rm:n:${id}` }],
    ]);
    const msg = await ctx.reply(truncate(text, 4000), { reply_markup: kb });
    this.store.update((s) => {
      s.pendingDeletes[id] = {
        userId: uid,
        chatId: ctx.chat.id,
        path: info.path,
        isDir: info.isDir,
        messageId: msg?.message_id ?? null,
        text: truncate(text, 3800),
        createdAt: Date.now(),
      };
    });
  }

  // -------------------------------------------------------------------------
  // Входящие текст / документы
  // -------------------------------------------------------------------------

  async handleText(ctx) {
    const uid = String(ctx.from.id);
    const chatId = ctx.chat.id;
    const text = ctx.message.text ?? '';
    this.cleanupPending();

    const pw = this.store.getPendingWrites(uid);
    if (pw && !isExpired(pw, INPUT_TTL_MS)) {
      await this.completePendingWrite(ctx, pw, text);
      return;
    }

    const mk = this.store.state.pendingMkdir[uid];
    if (mk && !isExpired(mk, INPUT_TTL_MS)) {
      const trimmed = text.trim();
      let target;
      if (path.isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
        target = files.expandUserPath(trimmed);
      } else {
        target = path.resolve(mk.baseDir, trimmed);
      }
      try {
        const res = await files.mkdirSafe(target);
        this.store.update((s) => {
          delete s.pendingMkdir[uid];
          s.explorerFolder[uid] = res.path;
        });
        await ctx.reply(res.created ? `✅ Папка создана:\n${res.path}` : `ℹ️ Папка уже существует:\n${res.path}`);
        if (res.created) await this.sendExplorer(chatId, res.path, 0);
      } catch (err) {
        this.store.update((s) => {
          delete s.pendingMkdir[uid];
        });
        await ctx.reply('❌ Не удалось создать папку: ' + errorText(err));
      }
      return;
    }

    const pp = this.store.state.pendingProjectPath[uid];
    if (pp && !isExpired(pp, INPUT_TTL_MS)) {
      try {
        const target = files.expandUserPath(text);
        const st = await fsp.stat(target);
        if (!st.isDirectory()) throw new Error('Это не папка');
        const loc = await this.oc.resolveLocation(target);
        const dir = loc?.project?.canonical || loc?.directory || target;
        this.store.update((s) => {
          delete s.pendingProjectPath[uid];
          s.activeProjectDir = dir;
          s.activeSessionId = null;
        });
        await ctx.reply(`📁 Проект выбран: ${dir}`);
        const view = await this.buildSessionsView(dir, 0);
        await ctx.reply(view.text, { reply_markup: view.keyboard });
        void this.syncPendingPermissions();
      } catch (err) {
        this.store.update((s) => {
          delete s.pendingProjectPath[uid];
        });
        await ctx.reply('❌ Не удалось выбрать папку: ' + errorText(err));
      }
      return;
    }

    if (text.startsWith('/')) {
      await ctx.reply('❓ Неизвестная команда. Список команд: /help');
      return;
    }
    await this.handleUserPrompt(ctx, text);
  }

  async completePendingWrite(ctx, pw, text) {
    const uid = String(ctx.from.id);
    const append = pw.mode === 'append';
    try {
      const res = await files.writeFileSafe(pw.path, text, { append });
      this.store.update((s) => {
        delete s.pendingWrites[uid];
      });
      const head = append ? '✅ Дописано в файл' : res.created ? '✅ Файл создан' : '✅ Файл перезаписан';
      let reply = `${head}:\n${res.path}\nДобавлено: ${humanSize(res.bytesWritten)} · итого: ${humanSize(res.totalSize)}`;
      if (res.backupPath) reply += `\nРезервная копия: ${res.backupPath}`;
      await ctx.reply(reply);
    } catch (err) {
      this.store.update((s) => {
        delete s.pendingWrites[uid];
      });
      await ctx.reply('❌ Не удалось записать файл: ' + errorText(err));
    }
  }

  async handleDocument(ctx) {
    const uid = String(ctx.from.id);
    const doc = ctx.message.document;
    this.cleanupPending();
    const pw = this.store.getPendingWrites(uid);
    if (pw && !isExpired(pw, INPUT_TTL_MS)) {
      if (pw.mode === 'append') {
        await ctx.reply('Режим /append принимает только текст. Отправьте текст или /cancel.');
        return;
      }
      await this.handleWriteDocument(ctx, pw, doc);
      return;
    }
    const mk = this.store.state.pendingMkdir[uid];
    const pp = this.store.state.pendingProjectPath[uid];
    if ((mk && !isExpired(mk, INPUT_TTL_MS)) || (pp && !isExpired(pp, INPUT_TTL_MS))) {
      await ctx.reply('Сейчас ожидается текстовый ввод. Отправьте текст или /cancel.');
      return;
    }
    await this.handleFolderUpload(ctx, doc);
  }

  async handleWriteDocument(ctx, pw, doc) {
    const uid = String(ctx.from.id);
    try {
      const buf = await this.downloadTelegramFile(doc.file_id);
      const res = await files.writeFileSafe(pw.path, buf, { append: false });
      this.store.update((s) => {
        delete s.pendingWrites[uid];
      });
      let reply = `✅ Файл сохранён${doc.file_name ? ` (документ «${doc.file_name}»)` : ''}:\n${res.path}\nРазмер: ${humanSize(res.bytesWritten)}`;
      reply += res.backupPath ? `\nРезервная копия: ${res.backupPath}` : '\n(создан новый файл)';
      await ctx.reply(reply);
    } catch (err) {
      this.store.update((s) => {
        delete s.pendingWrites[uid];
      });
      await ctx.reply('❌ Не удалось сохранить документ: ' + errorText(err));
    }
  }

  async downloadTelegramFile(fileId) {
    const file = await this.bot.api.getFile(fileId);
    if (!file?.file_path) throw new Error('Telegram не вернул путь к файлу');
    const token = getConfig().token;
    return new Promise((resolve, reject) => {
      let req;
      const fail = (err) => reject(err instanceof Error ? err : new Error(String(err)));
      try {
        req = https.get(
          {
            host: 'api.telegram.org',
            port: 443,
            path: `/file/bot${token}/${file.file_path}`,
            agent: this.telegramAgent || undefined,
            timeout: 120000,
          },
          (res) => {
            if (res.statusCode !== 200) {
              res.resume();
              fail(new Error('Не удалось скачать файл из Telegram: HTTP ' + res.statusCode));
              return;
            }
            const chunks = [];
            let total = 0;
            res.on('data', (chunk) => {
              total += chunk.length;
              if (total > files.MAX_TG_DOWNLOAD) {
                req.destroy(new Error('FILE_TOO_LARGE'));
                return;
              }
              chunks.push(chunk);
            });
            res.on('end', () => resolve(Buffer.concat(chunks)));
            res.on('error', fail);
          }
        );
      } catch (err) {
        fail(err);
        return;
      }
      req.on('timeout', () => req.destroy(new Error('Таймаут скачивания файла из Telegram')));
      req.on('error', (err) => {
        if (err && err.message === 'FILE_TOO_LARGE') {
          fail(new Error(`Файл больше ${humanSize(files.MAX_TG_DOWNLOAD)} — Telegram Bot API не отдаёт такие файлы`));
        } else {
          fail(err);
        }
      });
    });
  }

  async handleFolderUpload(ctx, doc) {
    const uid = String(ctx.from.id);
    const chatId = ctx.chat.id;
    const folder = this.store.state.explorerFolder[uid];
    if (!folder) {
      await ctx.reply('📎 Чтобы сохранить файл в папку, сначала откройте её в проводнике /files, либо используйте /write <полный_путь>.');
      return;
    }
    try {
      const st = await fsp.stat(folder);
      if (!st.isDirectory()) throw new Error('не папка');
    } catch {
      await ctx.reply(`⚠️ Ранее открытая папка недоступна:\n${folder}\n\nОткройте папку заново через /files или используйте /write <полный_путь>.`);
      return;
    }
    const fileName = files.sanitizeFileName(doc.file_name || `file_${Date.now()}`);
    const dest = path.join(folder, fileName);
    const exists = Boolean(await files.statOrNull(dest).catch(() => null));
    const id = this.store.newId();
    const text =
      `📥 Сохранить файл в открытую папку?\n\n` +
      `Файл: ${fileName} (${humanSize(doc.file_size || 0)})\n` +
      `Куда: ${dest}` +
      (exists ? '\n\n⚠️ Файл уже существует — перед перезаписью будет создана резервная копия.' : '');
    const kb = makeKeyboard([
      [{ label: '✅ Сохранить', data: `up:y:${id}` }],
      [{ label: '❌ Отмена', data: `up:n:${id}` }],
    ]);
    const msg = await ctx.reply(truncate(text, 4000), { reply_markup: kb });
    this.store.update((s) => {
      s.pendingUploads[id] = {
        userId: uid,
        chatId,
        folder,
        fileName,
        fileId: doc.file_id,
        fileSize: doc.file_size || 0,
        messageId: msg?.message_id ?? null,
        text: truncate(text, 3600),
        createdAt: Date.now(),
      };
    });
  }

  // -------------------------------------------------------------------------
  // Промпты в OpenCode и приём ответов
  // -------------------------------------------------------------------------

  async ensureActiveProjectDir() {
    if (this.store.state.activeProjectDir) return this.store.state.activeProjectDir;
    const loc = await this.oc.resolveLocation();
    const dir = loc?.project?.canonical || loc?.directory;
    if (!dir) throw new Error('Не удалось определить рабочую папку OpenCode');
    this.store.update((s) => {
      if (!s.activeProjectDir) s.activeProjectDir = dir;
    });
    return dir;
  }

  async handleUserPrompt(ctx, rawText) {
    const text = String(rawText ?? '').trim();
    if (!text) return;
    const chatId = ctx.chat.id;

    let sessionID = this.store.state.activeSessionId;
    try {
      if (sessionID) {
        try {
          await this.oc.getSession(sessionID);
        } catch (err) {
          if (err?.status === 404) {
            sessionID = null;
            this.store.update((s) => {
              s.activeSessionId = null;
            });
          } else {
            throw err;
          }
        }
      }
      if (!sessionID) {
        const dir = await this.ensureActiveProjectDir();
        const ses = await this.oc.createSession({ directory: dir, title: truncate(oneLine(text), 60) || 'Telegram' });
        sessionID = ses.id;
        this.store.update((s) => {
          s.activeSessionId = sessionID;
          s.activeProjectDir = ses.location?.directory || dir;
        });
        await ctx.reply(`🆕 Создана новая сессия в ${ses.location?.directory || dir}:\n«${ses.title || sessionID}»`);
      }
      await this.dispatchPrompt({ sessionID, text, chatId });
    } catch (err) {
      this.log('ERROR', 'handleUserPrompt: ' + errorText(err));
      await ctx.reply('❌ ' + errorText(err));
    }
  }

  async dispatchPrompt({ sessionID, text, chatId }) {
    let turn = this.turns.get(sessionID);
    if (!turn) {
      let status = null;
      if (chatId && this.bot) {
        try {
          status = await this.bot.api.sendMessage(chatId, '⏳ Отправлено в OpenCode…');
        } catch (err) {
          this.log('WARN', 'Не удалось отправить статус-сообщение: ' + errorText(err));
        }
      }
      turn = {
        sessionID,
        chatId: chatId || null,
        statusMessageId: status?.message_id ?? null,
        texts: new Map(),
        startedAt: Date.now(),
        lastStatus: '⏳ Отправлено в OpenCode…',
        lastStatusAt: Date.now(),
        toolName: null,
      };
      this.turns.set(sessionID, turn);
    } else if (chatId && turn.statusMessageId) {
      void this.editStatus(turn, '⏳ Добавлено в очередь OpenCode…', { force: true });
    }
    try {
      await this.oc.prompt(sessionID, text);
      return { ok: true };
    } catch (err) {
      this.log('ERROR', `Не удалось отправить промпт в сессию ${sessionID}: ${errorText(err)}`);
      if (this.turns.get(sessionID) === turn && turn.texts.size === 0) {
        this.turns.delete(sessionID);
        if (chatId && this.bot) {
          if (turn.statusMessageId) await this.editStatus(turn, '❌ Не удалось отправить промпт: ' + truncate(errorText(err), 300), { force: true });
          else await this.sendPlain(chatId, '❌ Не удалось отправить промпт: ' + errorText(err));
        }
      }
      return { ok: false, error: err };
    }
  }

  async editStatus(turn, text, { force = false } = {}) {
    if (!turn || !turn.chatId || !turn.statusMessageId || !this.bot) return;
    const now = Date.now();
    if (!force && (text === turn.lastStatus || now - turn.lastStatusAt < 1500)) return;
    turn.lastStatus = text;
    turn.lastStatusAt = now;
    try {
      await this.bot.api.editMessageText(turn.chatId, turn.statusMessageId, truncate(text, 4096));
    } catch (err) {
      if (!/message is not modified/i.test(errorText(err))) this.log('DEBUG', 'editStatus: ' + errorText(err));
    }
  }

  /** Обработчик SSE-событий OpenCode. Не должен бросать исключения наружу. */
  async handleEvent(ev) {
    if (!ev || typeof ev.type !== 'string') return;
    const d = ev.data || {};
    switch (ev.type) {
      case 'permission.asked':
        await this.onPermissionAsked(d);
        break;
      case 'permission.replied':
        await this.onPermissionReplied(d);
        break;
      case 'question.asked':
      case 'session.question.asked':
      case 'input.required':
      case 'userinput.required':
        await this.onUserInputRequired(d);
        break;
      case 'form.created':
        if (d.form && typeof d.form === 'object') await this.onUserInputRequired(d.form);
        break;
      case 'session.error':
      case 'error':
        await this.notifyOpenCodeError(d?.error ?? d?.message ?? d, d?.sessionID || null);
        break;
      case 'session.execution.started':
        if (d.sessionID) {
          this.runningSessions.add(d.sessionID);
          // Новый ход в сессии не из Telegram — сбрасываем накопленный ранее текст
          if (!this.turns.has(d.sessionID)) this.passiveTexts.delete(d.sessionID);
        }
        break;
      case 'session.execution.succeeded':
        if (d.sessionID) this.runningSessions.delete(d.sessionID);
        await this.finalizeTurn(d.sessionID, { outcome: 'succeeded' });
        break;
      case 'session.execution.failed':
        if (d.sessionID) this.runningSessions.delete(d.sessionID);
        await this.finalizeTurn(d.sessionID, { outcome: 'failed', error: d.error });
        break;
      case 'session.execution.interrupted':
        if (d.sessionID) this.runningSessions.delete(d.sessionID);
        await this.finalizeTurn(d.sessionID, { outcome: 'interrupted' });
        break;
      case 'session.text.ended': {
        if (!d.sessionID || !d.text) break;
        const key = `${d.assistantMessageID || ''}:${d.ordinal ?? 0}`;
        const turn = this.turns.get(d.sessionID);
        if (turn) {
          turn.texts.set(key, String(d.text));
          break;
        }
        // Сессия запущена из WebApp/OpenCode Desktop/CLI: копим текст для уведомления о завершении
        let map = this.passiveTexts.get(d.sessionID);
        if (!map) {
          map = new Map();
          this.passiveTexts.set(d.sessionID, map);
          if (this.passiveTexts.size > 200) {
            const first = this.passiveTexts.keys().next().value;
            if (first !== undefined && first !== d.sessionID) this.passiveTexts.delete(first);
          }
        }
        map.set(key, String(d.text));
        break;
      }
      case 'session.tool.input.started':
        if (d.sessionID && d.name) this.lastToolName.set(d.sessionID, d.name);
        break;
      case 'session.tool.called': {
        if (!d.sessionID) break;
        const turn = this.turns.get(d.sessionID);
        if (turn) {
          const name = this.lastToolName.get(d.sessionID) || 'tool';
          void this.editStatus(turn, `⏳ OpenCode выполняет: 🔧 ${name}…`, { force: true });
        }
        break;
      }
      case 'session.idle': {
        // Страховка: если execution.succeeded не пришёл, завершаем ход по session.idle.
        if (!d.sessionID) break;
        const sid = d.sessionID;
        const turn = this.turns.get(sid);
        if (turn || this.runningSessions.has(sid)) {
          setTimeout(() => {
            const stillTurn = this.turns.get(sid);
            if (stillTurn && stillTurn === turn) {
              this.finalizeTurn(sid, { outcome: 'succeeded' }).catch((err) => this.log('ERROR', 'finalizeTurn(idle): ' + errorText(err)));
            } else if (!stillTurn && this.runningSessions.has(sid)) {
              this.finalizeTurn(sid, { outcome: 'succeeded' }).catch((err) => this.log('ERROR', 'finalizeTurn(idle): ' + errorText(err)));
            }
          }, 1500);
        }
        break;
      }
      case 'session.deleted': {
        if (!d.sessionID) break;
        if (this.store.state.activeSessionId === d.sessionID) {
          this.store.update((s) => {
            s.activeSessionId = null;
          });
        }
        this.passiveTexts.delete(d.sessionID);
        const turn = this.turns.get(d.sessionID);
        if (turn) {
          this.turns.delete(d.sessionID);
          this.runningSessions.delete(d.sessionID);
          await this.editStatus(turn, '🗑 Сессия была удалена.', { force: true });
        }
        break;
      }
      default:
        break;
    }
  }

  /** Достаёт текст последних ответов ассистента из истории OpenCode (fallback, если SSE-текст потерян). */
  async fetchRecentAssistantText(sessionID) {
    try {
      const page = await this.oc.listMessages(sessionID, { limit: 8, order: 'desc' });
      const items = Array.isArray(page?.items) ? page.items : [];
      const chunks = [];
      for (const m of items) {
        if (!m) continue;
        if (m.type === 'user') break;
        if (m.type !== 'assistant') continue;
        const content = Array.isArray(m.content) ? m.content : [];
        const text = content
          .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text)
          .join('\n\n')
          .trim();
        if (text) chunks.unshift(text);
      }
      return chunks.join('\n\n').trim();
    } catch {
      return '';
    }
  }

  async finalizeTurn(sessionID, { outcome, error } = {}) {
    if (!sessionID) return;
    const turn = this.turns.get(sessionID) || null;
    if (turn) this.turns.delete(sessionID);
    this.runningSessions.delete(sessionID);
    const passiveMap = !turn ? this.passiveTexts.get(sessionID) || null : null;
    if (!turn) this.passiveTexts.delete(sessionID);

    const notifyTask = this.shouldNotify('taskCompleted');
    const notifyErrors = this.shouldNotify('errors');

    if (turn) {
      if (!turn.chatId || !this.bot) return;
      const texts = plainFromMarkdown(
        Array.from(turn.texts.values())
          .map((t) => String(t))
          .filter((t) => t.trim())
          .join('\n\n')
          .trim()
      );

      if (turn.statusMessageId) {
        try {
          await this.bot.api.deleteMessage(turn.chatId, turn.statusMessageId);
        } catch {}
      }

      const kb = this.buildMiniAppKeyboard();
      const extra = kb ? { reply_markup: kb } : null;

      if (outcome === 'failed') {
        const errLine = `❌ Ошибка выполнения OpenCode: ${plainFromMarkdown(formatStructuredError(error))}`;
        if (notifyErrors && notifyTask && texts) await this.sendLong(turn.chatId, `${texts}\n\n${errLine}`, extra);
        else if (notifyErrors) await this.sendLong(turn.chatId, errLine, extra);
        else if (notifyTask && texts) await this.sendLong(turn.chatId, texts, extra);
      } else if (outcome === 'interrupted') {
        if (!notifyTask) return;
        await this.sendLong(turn.chatId, texts ? `${texts}\n\n⏹ Выполнение прервано.` : '⏹ Выполнение прервано.', extra);
      } else if (notifyTask) {
        if (texts) await this.sendLong(turn.chatId, texts, extra);
        else await this.sendLong(turn.chatId, '✅ OpenCode завершил выполнение, но текстового ответа нет.', extra);
      }
      return;
    }

    // Завершение сессии, запущенной не из Telegram (WebApp, OpenCode Desktop/CLI,
    // любая другая сессия активного проекта): уведомляем владельца в Telegram.
    if (!this.isRunning()) return;
    if (!(await this.isSessionRelevant(sessionID))) return;
    const chatId = this.chatId;
    if (!chatId) return;

    let texts = plainFromMarkdown(
      passiveMap
        ? Array.from(passiveMap.values()).map((t) => String(t)).filter((t) => t.trim()).join('\n\n').trim()
        : ''
    );
    if (!texts) texts = plainFromMarkdown(await this.fetchRecentAssistantText(sessionID));
    let title = '';
    try {
      const ses = await this.oc.getSession(sessionID);
      if (ses && ses.title) title = `«${truncate(oneLine(ses.title), 80)}»`;
    } catch {}
    const label = title || sessionID;
    const kb = this.buildMiniAppKeyboard();
    const extra = kb ? { reply_markup: kb } : null;

    if (outcome === 'failed') {
      const errLine = `❌ Ошибка выполнения OpenCode (${label}): ${plainFromMarkdown(formatStructuredError(error))}`;
      if (notifyErrors && notifyTask && texts) await this.sendLong(chatId, `${texts}\n\n${errLine}`, extra);
      else if (notifyErrors) await this.sendLong(chatId, errLine, extra);
      else if (notifyTask && texts) await this.sendLong(chatId, `💬 Сессия ${label}\n\n${texts}`, extra);
    } else if (outcome === 'interrupted') {
      if (!notifyTask) return;
      const body = texts ? `⏹ Сессия ${label}: выполнение прервано.\n\n${texts}` : `⏹ Сессия ${label}: выполнение прервано.`;
      await this.sendLong(chatId, body, extra);
    } else if (notifyTask) {
      if (texts) await this.sendLong(chatId, `💬 Сессия ${label}\n\n${texts}`, extra);
      else await this.sendLong(chatId, `✅ Сессия ${label}: OpenCode завершил выполнение, но текстового ответа нет.`, extra);
    }
  }

  /** Уведомление об ошибке генерации/сессии OpenCode (только для своих сессий). */
  async notifyOpenCodeError(error, sessionID = null) {
    if (!this.shouldNotify('errors')) return;
    if (sessionID && !(await this.isSessionRelevant(sessionID))) return;
    const chatId = this.chatId;
    if (!chatId || !this.isRunning()) return;
    const sid = sessionID ? ` (${sessionID})` : '';
    const text = truncate(`❌ Ошибка OpenCode${sid}: ${plainFromMarkdown(formatStructuredError(error))}`, 3700);
    await this.sendPlain(chatId, text);
  }

  /** Уведомление о сбое SSE-подключения к OpenCode (с троттлингом). */
  async notifyOpenCodeConnectionError(error) {
    const now = Date.now();
    if (now - (this.lastOpenCodeErrorNotifyAt || 0) < 60000) return;
    if (!this.shouldNotify('errors')) return;
    this.lastOpenCodeErrorNotifyAt = now;
    const msg = error && typeof error === 'object' ? (error.message || String(error)) : String(error || 'нет связи');
    await this.notifyOpenCodeError(`подключение к OpenCode потеряно (${msg})`);
  }

  /** Уведомление об обрыве/смене публичной HTTPS-ссылки туннеля. */
  async notifyTunnelUrlChange(newUrl, oldUrl, info) {
    const current = String(newUrl || '').trim();
    if (!this.tunnelUrlSeen) {
      this.tunnelUrlSeen = true;
      this.lastTunnelUrl = current;
      return;
    }
    const prev = String(this.lastTunnelUrl || '').trim();
    this.lastTunnelUrl = current;
    if (!prev && !current) return;
    if (prev === current) return;
    if (!this.shouldNotify('errors')) return;
    const chatId = this.chatId;
    if (!chatId || !this.isRunning()) return;
    let text;
    if (prev && current) {
      text = `🔗 HTTPS-ссылка WebApp изменилась\n\nБыло: ${prev}\nСтало: ${current}`;
    } else if (prev && !current) {
      const reason = info && info.lastError ? `\nПричина: ${truncate(String(info.lastError), 500)}` : '';
      text = `⚠️ HTTPS-туннель недоступен — ссылка WebApp сброшена.\nБыло: ${prev}${reason}\n\nПроверить: /tunnel`;
    } else {
      text = `🔗 HTTPS-ссылка WebApp восстановлена: ${current}`;
    }
    const kb = current ? this.buildMiniAppKeyboard() : null;
    await this.sendPlain(chatId, truncate(text, 3700), kb ? { reply_markup: kb } : undefined);
  }

  /** Уведомление, когда агент задал вопрос / ждёт подтверждения / требует вмешательства. */
  async onUserInputRequired(d) {
    if (!this.isRunning()) return;
    if (!this.shouldNotify('userInputRequired')) return;
    const chatId = this.chatId;
    if (!chatId) return;
    const data = d && typeof d === 'object' ? d : {};
    const sessionID = data.sessionID || (data.form && data.form.sessionID) || null;
    if (!(await this.isSessionRelevant(sessionID))) return;
    // Ключ дедупликации: id вызова инструмента (question tool) → id запроса/формы.
    // Так дублирующие события question.asked и form.created по одному вопросу дают одно уведомление.
    const toolId = data.metadata && data.metadata.tool && (data.metadata.tool.id || data.metadata.tool.callID);
    const id = toolId || data.id || data.requestID || null;
    if (id) {
      const key = String(id);
      if (this.userInputSeen.has(key)) return;
      this.userInputSeen.add(key);
      if (this.userInputSeen.size > 500) {
        const first = this.userInputSeen.values().next().value;
        if (first !== undefined) this.userInputSeen.delete(first);
      }
    }
    const lines = ['❓ OpenCode ждёт вашего ответа / подтверждения', ''];
    const questions = Array.isArray(data.questions) ? data.questions : (Array.isArray(data.items) ? data.items : []);
    for (const q of questions.slice(0, 6)) {
      if (typeof q === 'string') {
        lines.push('• ' + truncate(q, 800));
        continue;
      }
      if (!q || typeof q !== 'object') continue;
      const header = q.header || q.title;
      if (header) lines.push('• ' + truncate(String(header), 200));
      const question = q.question || q.text || q.prompt;
      if (question) lines.push((header ? '  ' : '• ') + truncate(String(question), 1000));
      const options = Array.isArray(q.options) ? q.options : [];
      for (const opt of options.slice(0, 8)) {
        const label = typeof opt === 'string' ? opt : (opt && (opt.label || opt.title || opt.text || opt.value));
        if (label) lines.push('   – ' + truncate(String(label), 200));
      }
    }
    const fields = Array.isArray(data.fields) ? data.fields : [];
    for (const f of fields.slice(0, 6)) {
      if (!f || typeof f !== 'object') continue;
      const header = f.title || f.label;
      if (header) lines.push('• ' + truncate(String(header), 200));
      if (f.description) lines.push((header ? '  ' : '• ') + truncate(String(f.description), 1000));
      const options = Array.isArray(f.options) ? f.options : [];
      for (const opt of options.slice(0, 8)) {
        const label = typeof opt === 'string' ? opt : (opt && (opt.label || opt.title || opt.text || opt.value));
        if (label) lines.push('   – ' + truncate(String(label), 200));
      }
    }
    if (typeof data.title === 'string' && data.title.trim() && data.title.trim() !== 'Questions') {
      lines.push('Форма: ' + truncate(data.title.trim(), 300));
    }
    if (typeof data.question === 'string' && data.question.trim()) lines.push(truncate(data.question.trim(), 1500));
    if (typeof data.message === 'string' && data.message.trim()) lines.push(truncate(data.message.trim(), 1500));
    if (typeof data.plan === 'string' && data.plan.trim()) lines.push(truncate(data.plan.trim(), 1500));
    if (data.action) lines.push('Действие: ' + truncate(String(data.action), 200));
    if (lines.length <= 2) lines.push('Агент запрашивает подтверждение или дополнительную информацию.');
    lines.push('', 'Ответьте в OpenCode (WebApp или на компьютере).');
    const kb = this.buildMiniAppKeyboard();
    await this.sendLong(chatId, truncate(lines.join('\n'), 3700), kb ? { reply_markup: kb } : undefined);
  }

  // -------------------------------------------------------------------------
  // Разрешения (permissions)
  // -------------------------------------------------------------------------

  async onPermissionAsked(d) {
    if (!d || !d.id || !d.sessionID) return;
    if (!this.isRunning()) {
      this.log('WARN', `Запрос разрешения ${d.id} (бот не запущен)`);
      return;
    }
    if (!this.shouldNotify('permissions')) return;
    if (!(await this.isSessionRelevant(d.sessionID))) return;
    const chatId = this.chatId;
    if (!chatId) return;
    const existing = this.store.state.pendingPermissions[d.id];
    if (existing && !isExpired(existing, PERMISSION_TTL_MS)) return;
    if (this.permissionInFlight.has(d.id)) return;
    if (this.permissionPending.has(d.id)) return;
    const entry = {
      d,
      chatId,
      timer: null,
      cancelled: false,
      dispatched: false,
      repliedDecision: null,
    };
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.dispatchPermissionAsked(entry).catch((err) => {
        this.log('ERROR', 'Не удалось отправить запрос разрешения: ' + errorText(err));
      });
    }, this.permissionDelayMs);
    entry.timer.unref?.();
    this.permissionPending.set(d.id, entry);
  }

  async dispatchPermissionAsked(entry) {
    const d = entry.d;
    const id = d.id;
    entry.dispatched = true;
    const cleanup = () => {
      if (this.permissionPending.get(id) === entry) this.permissionPending.delete(id);
    };
    if (entry.cancelled) {
      cleanup();
      return;
    }
    if (!this.isRunning()) {
      cleanup();
      return;
    }
    if (!this.shouldNotify('permissions')) {
      cleanup();
      return;
    }
    if (!(await this.isSessionRelevant(d.sessionID))) {
      cleanup();
      return;
    }
    this.permissionInFlight.add(id);
    try {
      let sessionLabel = d.sessionID;
      try {
        const ses = await this.oc.getSession(d.sessionID);
        if (ses?.title) sessionLabel = `${ses.title} (${d.sessionID})`;
      } catch {}
      if (entry.cancelled) return;
      const lines = ['🔐 Запрос разрешения OpenCode', ''];
      lines.push(`Сессия: ${sessionLabel}`);
      lines.push(`Действие: ${d.action || '—'}`);
      if (Array.isArray(d.resources) && d.resources.length) {
        lines.push('Ресурсы:');
        for (const r of d.resources.slice(0, 10)) lines.push('• ' + truncate(String(r), 700));
        if (d.resources.length > 10) lines.push(`… и ещё ${d.resources.length - 10}`);
      }
      if (Array.isArray(d.save) && d.save.length) lines.push('Запомнить правило: ' + truncate(d.save.join(', '), 300));
      if (d.message) lines.push('Сообщение: ' + truncate(String(d.message), 500));
      if (d.metadata && typeof d.metadata === 'object' && Object.keys(d.metadata).length) {
        let meta = '';
        try {
          meta = JSON.stringify(d.metadata);
        } catch {}
        if (meta && meta !== '{}') lines.push('Детали: ' + truncate(meta, 500));
      }
      const text = truncate(lines.join('\n'), 3700);
      const kb = makeKeyboard([
        [{ label: '✅ Разрешить один раз', data: `perm:o:${d.id}` }],
        [{ label: '♾ Разрешить всегда', data: `perm:a:${d.id}` }],
        [{ label: '❌ Отклонить', data: `perm:r:${d.id}` }],
      ]);
      if (entry.cancelled) return;
      const msg = await this.bot.api.sendMessage(entry.chatId, text, { reply_markup: kb });
      const decision = entry.repliedDecision;
      this.store.update((s) => {
        s.pendingPermissions[d.id] = {
          sessionID: d.sessionID,
          chatId: entry.chatId,
          messageId: msg.message_id,
          text,
          createdAt: Date.now(),
          resolved: Boolean(decision),
          ...(decision ? { decision } : {}),
        };
      });
      if (decision) {
        const label = decision === 'once' ? '✅ Разрешено один раз' : decision === 'always' ? '♾ Разрешено всегда' : '❌ Отклонено';
        await this.editPermissionResolved({ chatId: entry.chatId, messageId: msg.message_id, text }, label);
      }
    } catch (err) {
      this.log('ERROR', 'Не удалось отправить запрос разрешения: ' + errorText(err));
    } finally {
      this.permissionInFlight.delete(id);
      cleanup();
    }
  }

  async editPermissionResolved(rec, label) {
    if (!this.bot || !rec?.chatId || !rec?.messageId) return;
    try {
      await this.bot.api.editMessageText(rec.chatId, rec.messageId, truncate(`${rec.text}\n\n${label}`, 4096));
    } catch (err) {
      if (!/message is not modified/i.test(errorText(err))) this.log('DEBUG', 'editPermissionResolved: ' + errorText(err));
    }
  }

  async onPermissionReplied(d) {
    if (!d || !d.requestID) return;
    const rec = this.store.state.pendingPermissions[d.requestID];
    if (rec) {
      if (rec.resolved) return;
      this.store.update((s) => {
        const r = s.pendingPermissions[d.requestID];
        if (r) {
          r.resolved = true;
          r.decision = d.reply;
        }
      });
      const label = d.reply === 'once' ? '✅ Разрешено один раз' : d.reply === 'always' ? '♾ Разрешено всегда' : '❌ Отклонено';
      await this.editPermissionResolved(rec, label);
      return;
    }
    const entry = this.permissionPending.get(d.requestID);
    if (entry) {
      entry.cancelled = true;
      entry.repliedDecision = d.reply || null;
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      if (!entry.dispatched) {
        this.permissionPending.delete(d.requestID);
      }
      this.log('INFO', `Запрос разрешения ${d.requestID} уже закрыт (${d.reply || 'replied'}) — уведомление отменено`);
    }
  }

  async syncPendingPermissions() {
    if (!this.isRunning()) return;
    const dir = this.store.state.activeProjectDir;
    if (!dir) return;
    try {
      const list = await this.oc.listPendingPermissions(dir);
      for (const req of list) {
        if (req?.id && (await this.isSessionRelevant(req.sessionID))) await this.onPermissionAsked(req);
      }
    } catch (err) {
      this.log('DEBUG', 'syncPendingPermissions: ' + errorText(err));
    }
  }

  // -------------------------------------------------------------------------
  // Обработка callback-кнопок
  // -------------------------------------------------------------------------

  async handleCallback(ctx) {
    const data = ctx.callbackQuery?.data || '';
    if (!data) return;
    this.cleanupPending();
    const parts = data.split(':');
    switch (parts[0]) {
      case 'nop':
        await this.answer(ctx);
        break;
      case 'fs':
        await this.handleFsCallback(ctx, parts);
        break;
      case 'up':
        await this.handleUploadCallback(ctx, parts);
        break;
      case 'rm':
        await this.handleDeleteCallback(ctx, parts);
        break;
      case 'perm':
        await this.handlePermissionCallback(ctx, parts);
        break;
      case 'pj':
        await this.handleProjectCallback(ctx, parts);
        break;
      case 'ses':
        await this.handleSessionCallback(ctx, parts);
        break;
      case 'tun':
        await this.handleTunnelCallback(ctx, parts);
        break;
      case 'ntf':
        await this.handleNotifyCallback(ctx, parts);
        break;
      default:
        await this.answer(ctx);
        break;
    }
  }

  // ---- Проводник ----

  async buildDrives(notice = '') {
    const drives = await files.getDrives();
    const rows = [];
    for (const d of drives) {
      const free = d.total ? ` · свободно ${humanSize(d.free)} из ${humanSize(d.total)}` : '';
      const extra = d.volume ? ` — ${d.volume}` : '';
      const type = files.describeDriveType(d.driveType);
      const label = `💽 ${d.path}${extra}${type ? ` (${type})` : ''}${free}`;
      rows.push([{ label: truncate(label, 60), data: `fs:o:${this.store.tokenForPath(d.path)}:0` }]);
    }
    rows.push([{ label: '🏠 Домой', data: 'fs:h' }]);
    const text = `💽 Диски (${drives.length})${notice ? '\n' + notice : ''}\nВыберите диск:`;
    return { text, keyboard: makeKeyboard(rows) };
  }

  async buildExplorer(folder, page = 0, notice = '') {
    const resolved = path.resolve(folder);
    const token = this.store.tokenForPath(resolved);
    const entries = await files.listDirectory(resolved);
    const total = entries.length;
    const pages = Math.max(1, Math.ceil(total / EXPLORER_PAGE_SIZE));
    const cur = Math.min(Math.max(0, Number(page) || 0), pages - 1);
    const slice = entries.slice(cur * EXPLORER_PAGE_SIZE, (cur + 1) * EXPLORER_PAGE_SIZE);
    const dirsCount = entries.filter((e) => e.isDir).length;
    const lines = [`📂 ${resolved}`];
    if (notice) lines.push(notice);
    lines.push(`Папок: ${dirsCount} · файлов: ${total - dirsCount}${pages > 1 ? ` · стр. ${cur + 1}/${pages}` : ''}`);
    if (total === 0) lines.push('', 'Папка пуста.');
    const rows = [];
    for (const e of slice) {
      if (e.isDir) {
        const t = this.store.tokenForPath(e.fullPath);
        rows.push([{ label: truncate(`📁 ${e.name}`, 58), data: `fs:o:${t}:0` }]);
      } else {
        const t = this.store.tokenForPath(e.fullPath);
        rows.push([{ label: truncate(`📄 ${e.name} · ${humanSize(e.size)}`, 58), data: `fs:f:${t}` }]);
      }
    }
    if (pages > 1) {
      const nav = [];
      nav.push(cur > 0 ? { label: '◀️', data: `fs:g:${token}:${cur - 1}` } : { label: '·', data: 'nop' });
      nav.push({ label: `${cur + 1}/${pages}`, data: 'nop' });
      nav.push(cur < pages - 1 ? { label: '▶️', data: `fs:g:${token}:${cur + 1}` } : { label: '·', data: 'nop' });
      rows.push(nav);
    }
    const parent = path.dirname(resolved);
    const atRoot = parent === resolved;
    const controls = [];
    if (!(atRoot && !files.isWindows())) {
      controls.push({ label: '⬆️ Наверх', data: atRoot ? 'fs:d' : `fs:o:${this.store.tokenForPath(parent)}:0` });
    }
    controls.push({ label: '🔄 Обновить', data: `fs:r:${token}:${cur}` });
    rows.push(controls);
    if (files.isWindows()) {
      rows.push([
        { label: '📁 Создать папку', data: `fs:m:${token}` },
        { label: '💽 Диски', data: 'fs:d' },
      ]);
      rows.push([{ label: '🏠 Домой', data: 'fs:h' }]);
    } else {
      rows.push([{ label: '📁 Создать папку', data: `fs:m:${token}` }, { label: '🏠 Домой', data: 'fs:h' }]);
      rows.push([{ label: '💽 Корень /', data: `fs:o:${this.store.tokenForPath('/')}:0` }]);
    }
    return { text: truncate(lines.join('\n'), 4000), keyboard: makeKeyboard(rows), token, page: cur, pages, total };
  }

  async sendExplorer(chatId, folder, page = 0, notice = '') {
    const view = await this.buildExplorer(folder, page, notice);
    this.store.save();
    if (!this.bot) return;
    await this.bot.api.sendMessage(chatId, view.text, { reply_markup: view.keyboard });
  }

  async openFolderInCallback(ctx, folder, page = 0) {
    const uid = String(ctx.from.id);
    let view;
    try {
      const st = await fsp.stat(folder);
      if (!st.isDirectory()) throw new Error('это не папка');
      view = await this.buildExplorer(folder, page);
    } catch (err) {
      await this.answer(ctx, 'Не удалось открыть: ' + errorText(err), true);
      return;
    }
    this.store.update((s) => {
      s.explorerFolder[uid] = path.resolve(folder);
    });
    await this.answer(ctx);
    await this.safeEdit(ctx, view.text, view.keyboard);
  }

  async handleFsCallback(ctx, parts) {
    const uid = String(ctx.from.id);
    const chatId = ctx.chat.id;
    const action = parts[1];
    if (action === 'nop') {
      await this.answer(ctx);
      return;
    }
    if (action === 'd') {
      const view = await this.buildDrives();
      await this.answer(ctx);
      await this.safeEdit(ctx, view.text, view.keyboard);
      return;
    }
    if (action === 'h') {
      await this.openFolderInCallback(ctx, os.homedir(), 0);
      return;
    }
    const token = parts[2];
    const folder = this.store.pathForToken(token);
    if (!folder) {
      await this.answer(ctx, 'Кнопка устарела — откройте /files заново', true);
      return;
    }
    if (action === 'o') {
      const page = Number(parts[3] || 0) || 0;
      await this.openFolderInCallback(ctx, folder, page);
      return;
    }
    if (action === 'g' || action === 'r') {
      const page = Number(parts[3] || 0) || 0;
      let view;
      try {
        view = await this.buildExplorer(folder, page, action === 'r' ? '🔄 Обновлено' : '');
      } catch (err) {
        await this.answer(ctx, 'Не удалось открыть: ' + errorText(err), true);
        return;
      }
      this.store.save();
      await this.answer(ctx);
      await this.safeEdit(ctx, view.text, view.keyboard);
      return;
    }
    if (action === 'u') {
      const resolved = path.resolve(folder);
      const up = path.dirname(resolved);
      if (up === resolved) {
        if (files.isWindows()) {
          const view = await this.buildDrives();
          await this.answer(ctx);
          await this.safeEdit(ctx, view.text, view.keyboard);
        } else {
          await this.answer(ctx);
        }
        return;
      }
      await this.openFolderInCallback(ctx, up, 0);
      return;
    }
    if (action === 'f') {
      const st = await fsp.stat(folder).catch(() => null);
      if (!st || st.isDirectory()) {
        await this.answer(ctx, 'Файл не найден', true);
        return;
      }
      await this.answer(ctx);
      await this.sendFile(chatId, folder);
      return;
    }
    if (action === 'm') {
      const st = await fsp.stat(folder).catch(() => null);
      if (!st || !st.isDirectory()) {
        await this.answer(ctx, 'Папка недоступна', true);
        return;
      }
      this.store.update((s) => {
        s.pendingMkdir[uid] = { baseDir: folder, createdAt: Date.now() };
      });
      await this.answer(ctx);
      await this.bot.api.sendMessage(
        chatId,
        `📁 Введите имя новой папки внутри:\n${folder}\n\nМожно указать полный путь.\n/cancel — отмена`
      );
      return;
    }
    await this.answer(ctx);
  }

  async sendFile(chatId, filePath) {
    if (!this.bot) return;
    let info;
    try {
      info = await files.readForTelegram(filePath);
    } catch (err) {
      await this.sendPlain(chatId, '❌ Не удалось прочитать файл: ' + errorText(err));
      return;
    }
    if (info.kind === 'too_large') {
      await this.sendPlain(chatId, `⚠️ Файл «${info.name}» (${humanSize(info.size)}) больше лимита Telegram для ботов (50 МБ).\nСкачайте его через WebApp: /files → папка с файлом → «Скачать на телефон» (лимит WebApp 1 ГБ).`);
      return;
    }
    try {
      if (info.kind === 'text') {
        if (!info.text.trim()) {
          await this.sendPlain(chatId, `📄 ${info.path}\n(файл пуст · ${humanSize(info.size)})`);
          return;
        }
        const header = `📄 ${info.path} · ${humanSize(info.size)}\n\n`;
        const full = header + info.text;
        if (full.length <= 4000) {
          await this.sendPlain(chatId, full);
        } else {
          await this.bot.api.sendDocument(chatId, new InputFile(info.buffer, info.filename), {
            caption: truncate(`📄 ${info.path} · ${humanSize(info.size)}`, 1000),
          });
        }
      } else {
        await this.bot.api.sendDocument(chatId, new InputFile(info.buffer, info.filename), {
          caption: truncate(`📎 ${info.path} · ${humanSize(info.size)}`, 1000),
        });
      }
    } catch (err) {
      await this.sendPlain(chatId, '❌ Не удалось отправить файл: ' + errorText(err));
    }
  }

  // ---- Подтверждение загрузки файла в открытую папку ----

  async handleUploadCallback(ctx, parts) {
    const action = parts[1];
    const id = parts[2];
    const rec = this.store.state.pendingUploads[id];
    if (!rec || isExpired(rec, UPLOAD_TTL_MS)) {
      if (rec) {
        this.store.update((s) => {
          delete s.pendingUploads[id];
        });
      }
      await this.answer(ctx, 'Подтверждение устарело — отправьте файл заново', true);
      return;
    }
    if (action === 'n') {
      this.store.update((s) => {
        delete s.pendingUploads[id];
      });
      await this.answer(ctx, 'Отменено');
      await this.safeEdit(ctx, `❌ Сохранение отменено.\nФайл: ${rec.fileName}`);
      return;
    }
    if (action !== 'y') {
      await this.answer(ctx);
      return;
    }
    if (this.uploadBusy.has(id)) {
      await this.answer(ctx, 'Уже сохраняю…');
      return;
    }
    this.uploadBusy.add(id);
    try {
      await this.answer(ctx, 'Скачиваю и сохраняю…');
      await this.safeEdit(ctx, `⏳ Скачиваю «${rec.fileName}» и сохраняю в:\n${rec.folder}`);
      const buf = await this.downloadTelegramFile(rec.fileId);
      const dest = path.join(rec.folder, rec.fileName);
      const res = await files.writeFileSafe(dest, buf, { append: false });
      this.store.update((s) => {
        delete s.pendingUploads[id];
      });
      let result = `✅ Файл сохранён:\n${res.path}\nРазмер: ${humanSize(res.bytesWritten)}`;
      result += res.backupPath ? `\nРезервная копия: ${res.backupPath}` : '\n(новый файл)';
      await this.safeEdit(ctx, result);
    } catch (err) {
      const kb = makeKeyboard([
        [
          { label: '🔁 Попробовать снова', data: `up:y:${id}` },
          { label: '❌ Отмена', data: `up:n:${id}` },
        ],
      ]);
      await this.safeEdit(ctx, `❌ Не удалось сохранить «${rec.fileName}»:\n${errorText(err)}`, kb);
    } finally {
      this.uploadBusy.delete(id);
    }
  }

  // ---- Подтверждение удаления ----

  async handleDeleteCallback(ctx, parts) {
    const action = parts[1];
    const id = parts[2];
    const rec = this.store.state.pendingDeletes[id];
    if (!rec || isExpired(rec, DELETE_TTL_MS)) {
      if (rec) {
        this.store.update((s) => {
          delete s.pendingDeletes[id];
        });
        await this.answer(ctx, 'Подтверждение устарело', true);
        await this.safeEdit(ctx, `⌛ Время подтверждения истекло.\nУдаление отменено: ${rec.path}`);
      } else {
        await this.answer(ctx, 'Запрос устарел', true);
      }
      return;
    }
    if (action === 'n') {
      this.store.update((s) => {
        delete s.pendingDeletes[id];
      });
      await this.answer(ctx, 'Отменено');
      await this.safeEdit(ctx, `❌ Удаление отменено:\n${rec.path}`);
      return;
    }
    if (action !== 'y') {
      await this.answer(ctx);
      return;
    }
    if (this.rmBusy.has(id)) {
      await this.answer(ctx, 'Уже удаляю…');
      return;
    }
    this.rmBusy.add(id);
    try {
      await this.answer(ctx, 'Удаляю (с резервной копией)…');
      await this.safeEdit(ctx, `⏳ Создаю резервную копию и удаляю:\n${rec.path}`);
      const res = await files.deletePath(rec.path);
      this.store.update((s) => {
        delete s.pendingDeletes[id];
        const ex = s.explorerFolder[String(rec.userId)];
        if (ex && files.samePath(ex, res.path)) delete s.explorerFolder[String(rec.userId)];
      });
      const info = res.type === 'dir' ? `папка · файлов: ${res.files} · ${humanSize(res.bytes)}` : `файл · ${humanSize(res.bytes)}`;
      await this.safeEdit(ctx, `✅ Удалено:\n${res.path}\n(${info})\n\nРезервная копия:\n${res.backupPath || '—'}`);
    } catch (err) {
      this.store.update((s) => {
        delete s.pendingDeletes[id];
      });
      await this.safeEdit(ctx, `❌ Не удалось удалить:\n${rec.path}\n\n${errorText(err)}`);
    } finally {
      this.rmBusy.delete(id);
    }
  }

  // ---- Разрешения ----

  async handlePermissionCallback(ctx, parts) {
    const code = parts[1];
    const map = { o: 'once', a: 'always', r: 'reject' };
    const decision = map[code];
    const requestID = parts.slice(2).join(':');
    if (!decision || !requestID) {
      await this.answer(ctx);
      return;
    }
    const rec = this.store.state.pendingPermissions[requestID];
    if (!rec) {
      await this.answer(ctx, 'Запрос уже неактуален', true);
      return;
    }
    if (rec.resolved) {
      await this.answer(ctx, 'Этот запрос уже обработан', true);
      return;
    }
    try {
      await this.oc.replyPermission(rec.sessionID, requestID, decision);
    } catch (err) {
      if (err?.status === 404) {
        this.store.update((s) => {
          const r = s.pendingPermissions[requestID];
          if (r) r.resolved = true;
        });
        await this.answer(ctx, 'Запрос уже обработан в OpenCode', true);
        await this.editPermissionResolved(rec, 'ℹ️ Запрос уже обработан');
        return;
      }
      await this.answer(ctx, 'Ошибка: ' + errorText(err), true);
      return;
    }
    const label = decision === 'once' ? '✅ Разрешено один раз' : decision === 'always' ? '♾ Разрешено всегда' : '❌ Отклонено';
    this.store.update((s) => {
      const r = s.pendingPermissions[requestID];
      if (r) {
        r.resolved = true;
        r.decision = decision;
      }
    });
    await this.answer(ctx, label);
    await this.editPermissionResolved(rec, label);
  }

  // ---- Проекты ----

  async getProjectsSorted() {
    const projects = await this.oc.listProjects();
    return [...projects].sort((a, b) => {
      const da = (b.time?.active || 0) - (a.time?.active || 0);
      if (da !== 0) return da;
      return (b.time?.updated || 0) - (a.time?.updated || 0);
    });
  }

  async buildProjectsView(page = 0, notice = '') {
    const projects = await this.getProjectsSorted();
    const pages = Math.max(1, Math.ceil(projects.length / PROJECTS_PAGE_SIZE));
    const cur = Math.min(Math.max(0, Number(page) || 0), pages - 1);
    const slice = projects.slice(cur * PROJECTS_PAGE_SIZE, (cur + 1) * PROJECTS_PAGE_SIZE);
    const active = this.store.state.activeProjectDir;
    const lines = ['📁 Проекты OpenCode'];
    if (notice) lines.push(notice);
    lines.push(`Активный: ${active || 'не выбран'}`, '');
    if (!projects.length) lines.push('Проектов пока нет — укажите папку вручную.');
    const rows = [];
    for (const p of slice) {
      const isActive = Boolean(active && p.canonical && files.samePath(active, p.canonical));
      lines.push(`${isActive ? '✅' : '•'} ${p.canonical}`);
      rows.push([{ label: truncate(`${isActive ? '✅' : '📁'} ${p.canonical}`, 58), data: `pj:s:${p.id}` }]);
    }
    if (pages > 1) {
      const nav = [];
      nav.push(cur > 0 ? { label: '◀️', data: `pj:p:${cur - 1}` } : { label: '·', data: 'nop' });
      nav.push({ label: `${cur + 1}/${pages}`, data: 'nop' });
      nav.push(cur < pages - 1 ? { label: '▶️', data: `pj:p:${cur + 1}` } : { label: '·', data: 'nop' });
      rows.push(nav);
    }
    rows.push([
      { label: '➕ Указать папку вручную', data: 'pj:new' },
      { label: '🔄 Обновить', data: `pj:p:${cur}` },
    ]);
    return { text: truncate(lines.join('\n'), 4000), keyboard: makeKeyboard(rows) };
  }

  async handleProjectCallback(ctx, parts) {
    const uid = String(ctx.from.id);
    const action = parts[1];
    if (action === 'nop') {
      await this.answer(ctx);
      return;
    }
    if (action === 'new') {
      this.store.update((s) => {
        s.pendingProjectPath[uid] = { createdAt: Date.now() };
      });
      await this.answer(ctx);
      await ctx.reply('📁 Введите полный путь к папке проекта (она должна существовать).\nНапример: D:\\projects\\my-app\n\n/cancel — отмена.');
      return;
    }
    if (action === 'p') {
      const page = Number(parts[2] || 0) || 0;
      let view;
      try {
        view = await this.buildProjectsView(page);
      } catch (err) {
        await this.answer(ctx, 'OpenCode недоступен: ' + errorText(err), true);
        return;
      }
      await this.answer(ctx);
      await this.safeEdit(ctx, view.text, view.keyboard);
      return;
    }
    if (action === 's') {
      const projectID = parts.slice(2).join(':');
      let projects;
      try {
        projects = await this.getProjectsSorted();
      } catch (err) {
        await this.answer(ctx, 'OpenCode недоступен: ' + errorText(err), true);
        return;
      }
      const p = projects.find((x) => x.id === projectID);
      if (!p) {
        await this.answer(ctx, 'Проект не найден, обновляю список', true);
        const view = await this.buildProjectsView(0);
        await this.safeEdit(ctx, view.text, view.keyboard);
        return;
      }
      this.store.update((s) => {
        s.activeProjectDir = p.canonical;
        s.activeSessionId = null;
      });
      let view;
      try {
        view = await this.buildSessionsView(p.canonical, 0, `📁 Проект: ${p.canonical}`);
      } catch (err) {
        view = { text: `📁 Проект выбран: ${p.canonical}\n\nНе удалось загрузить сессии: ${errorText(err)}`, keyboard: null };
      }
      await this.answer(ctx, 'Проект выбран');
      await this.safeEdit(ctx, view.text, view.keyboard);
      void this.syncPendingPermissions();
      return;
    }
    await this.answer(ctx);
  }

  // ---- Сессии ----

  buildActiveSessionView(ses) {
    if (!ses) return { text: 'Сессия не найдена', keyboard: null };
    const title = ses.title || 'Без названия';
    const model = ses.model ? `${ses.model.providerID}/${ses.model.id}${ses.model.variant ? ` (${ses.model.variant})` : ''}` : '—';
    const running = this.runningSessions.has(ses.id);
    const lines = [
      '✅ Активная сессия OpenCode',
      '',
      `Название: ${title}`,
      `ID: ${ses.id}`,
      `Папка: ${ses.location?.directory || '—'}`,
      `Модель: ${model}`,
      `Статус: ${running ? '⏳ выполняется' : '💤 ожидает'}`,
      '',
      'Отправьте текст — он уйдёт в эту сессию.',
    ];
    const kb = makeKeyboard([
      [
        { label: '💬 К списку', data: 'ses:l' },
        { label: '➕ Новая', data: 'ses:n' },
      ],
      [
        { label: '📁 Проекты', data: 'pj:p:0' },
        { label: '🔄 Обновить', data: 'ses:v' },
      ],
    ]);
    return { text: truncate(lines.join('\n'), 4000), keyboard: kb };
  }

  async buildSessionsView(directory, page = 0, notice = '') {
    const dir = directory || (await this.ensureActiveProjectDir());
    const cur = Math.max(0, Number(page) || 0);
    const { items } = await this.oc.listSessions({
      directory: dir,
      limit: Math.min(100, (cur + 1) * SESSIONS_PAGE_SIZE + 1),
      order: 'desc',
    });
    const slice = items.slice(cur * SESSIONS_PAGE_SIZE, (cur + 1) * SESSIONS_PAGE_SIZE);
    const hasMore = items.length > (cur + 1) * SESSIONS_PAGE_SIZE;
    const activeId = this.store.state.activeSessionId;
    const lines = [`💬 Сессии в ${dir}`];
    if (notice) lines.push(notice);
    lines.push(`Стр. ${cur + 1}${hasMore ? '+' : ''}`, '');
    if (!slice.length) lines.push('Сессий пока нет — создайте новую кнопкой ниже.');
    const rows = [];
    for (const s of slice) {
      const isActive = s.id === activeId;
      const running = this.runningSessions.has(s.id);
      const title = oneLine(s.title || 'Без названия') || 'Без названия';
      const when = relativeTime(s.time?.updated);
      lines.push(`${isActive ? '✅' : running ? '⏳' : '•'} ${truncate(title, 60)} · ${when} · ${s.id}`);
      const icon = isActive ? '✅' : running ? '⏳' : '💬';
      rows.push([{ label: truncate(`${icon} ${title} · ${when}`, 58), data: `ses:s:${s.id}` }]);
    }
    if (cur > 0 || hasMore) {
      const nav = [];
      nav.push(cur > 0 ? { label: '◀️', data: `ses:p:${cur - 1}` } : { label: '·', data: 'nop' });
      nav.push({ label: `${cur + 1}`, data: 'nop' });
      nav.push(hasMore ? { label: '▶️', data: `ses:p:${cur + 1}` } : { label: '·', data: 'nop' });
      rows.push(nav);
    }
    rows.push([
      { label: '➕ Новая сессия', data: 'ses:n' },
      { label: '🔄 Обновить', data: 'ses:l' },
    ]);
    rows.push([{ label: '📁 Проекты', data: 'pj:p:0' }]);
    return { text: truncate(lines.join('\n'), 4000), keyboard: makeKeyboard(rows) };
  }

  async handleSessionCallback(ctx, parts) {
    const action = parts[1];
    if (action === 'nop') {
      await this.answer(ctx);
      return;
    }
    if (action === 'p' || action === 'l') {
      const page = action === 'p' ? Number(parts[2] || 0) || 0 : 0;
      let view;
      try {
        const dir = await this.ensureActiveProjectDir();
        view = await this.buildSessionsView(dir, page, action === 'l' ? '🔄 Обновлено' : '');
      } catch (err) {
        await this.answer(ctx, 'Ошибка: ' + errorText(err), true);
        return;
      }
      await this.answer(ctx);
      await this.safeEdit(ctx, view.text, view.keyboard);
      return;
    }
    if (action === 'n') {
      let ses;
      try {
        await this.answer(ctx, 'Создаю сессию…');
        const dir = await this.ensureActiveProjectDir();
        ses = await this.oc.createSession({ directory: dir, title: 'Telegram ' + new Date().toLocaleString('ru-RU') });
        this.store.update((s) => {
          s.activeProjectDir = ses.location?.directory || dir;
          s.activeSessionId = ses.id;
        });
      } catch (err) {
        await this.answer(ctx, 'Не удалось создать сессию: ' + errorText(err), true);
        return;
      }
      const view = this.buildActiveSessionView(ses);
      await this.safeEdit(ctx, `🆕 Создана новая сессия.\n\n${view.text}`, view.keyboard);
      return;
    }
    if (action === 's') {
      const sessionID = parts.slice(2).join(':');
      let ses;
      try {
        ses = await this.oc.getSession(sessionID);
      } catch (err) {
        await this.answer(ctx, 'Сессия недоступна: ' + errorText(err), true);
        return;
      }
      const dir = ses?.location?.directory || this.store.state.activeProjectDir;
      this.store.update((s) => {
        s.activeSessionId = ses.id;
        if (dir) s.activeProjectDir = dir;
      });
      await this.answer(ctx, 'Сессия выбрана');
      const view = this.buildActiveSessionView(ses);
      await this.safeEdit(ctx, view.text, view.keyboard);
      return;
    }
    if (action === 'v') {
      const sid = this.store.state.activeSessionId;
      if (!sid) {
        await this.answer(ctx, 'Нет активной сессии', true);
        return;
      }
      let ses;
      try {
        ses = await this.oc.getSession(sid);
      } catch (err) {
        await this.answer(ctx, 'Сессия недоступна: ' + errorText(err), true);
        return;
      }
      await this.answer(ctx);
      const view = this.buildActiveSessionView(ses);
      await this.safeEdit(ctx, view.text, view.keyboard);
      return;
    }
    await this.answer(ctx);
  }

  // -------------------------------------------------------------------------
  // Очистка устаревших записей
  // -------------------------------------------------------------------------

  cleanupPending() {
    const s = this.store.state;
    let changed = false;
    for (const key of ['pendingWrites', 'pendingMkdir', 'pendingProjectPath']) {
      for (const [uid, rec] of Object.entries(s[key])) {
        if (isExpired(rec, INPUT_TTL_MS)) {
          delete s[key][uid];
          changed = true;
        }
      }
    }
    for (const [id, rec] of Object.entries(s.pendingUploads)) {
      if (isExpired(rec, UPLOAD_TTL_MS)) {
        delete s.pendingUploads[id];
        changed = true;
      }
    }
    for (const [id, rec] of Object.entries(s.pendingDeletes)) {
      if (isExpired(rec, DELETE_TTL_MS)) {
        delete s.pendingDeletes[id];
        changed = true;
      }
    }
    for (const [id, rec] of Object.entries(s.pendingPermissions)) {
      if (isExpired(rec, PERMISSION_TTL_MS)) {
        delete s.pendingPermissions[id];
        changed = true;
      }
    }
    if (this.store.pruneTokens()) changed = true;
    if (changed) this.store.save();
  }
}
