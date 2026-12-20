# OpenCode Telegram Bridge + мобильное PWA

Удалённое управление OpenCode и файлами компьютера с телефона:
- **Telegram-бот** (grammy) — команды, файловый менеджер, промпты, разрешения;
- **мобильное веб-приложение (PWA / Telegram Mini App)** на встроенном Express-сервере (порт `WEBAPP_PORT`, по умолчанию `4097`) с двумя независимыми модулями: **OpenCode Desktop (Mobile)** и **Файловый менеджер + редактор кода ПК**.

Работает с OpenCode **v2.5.x** (REST `/api/*` + SSE `/api/event`).

## Быстрый старт

1. Заполните `~/.config/opencode/tg-bridge/.env`:

   | Переменная | Назначение |
   |---|---|
   | `TELEGRAM_BOT_TOKEN` | токен бота от @BotFather |
   | `ALLOWED_USER_ID` | ваш числовой Telegram ID (только он имеет доступ; остальные игнорируются) |
   | `OPENCODE_URL` | `http://127.0.0.1:4096`; если адрес недоступен, мост сам находит фоновый сервер OpenCode через `~/.local/state/opencode/service.json` |
   | `WEBAPP_PORT` | порт веб-приложения (по умолчанию `4097`) |
   | `WEBAPP_ACCESS_KEY` | ключ доступа к веб-приложению (32 hex-символа, уже сгенерирован в `.env`) |
   | `WEBAPP_PUBLIC_URL` | статический публичный HTTPS-URL (необязательно). Если пусто — мост сам поднимает туннель cloudflared → резервный SSH Pinggy и обновляет Menu-кнопку Telegram |

   Необязательные: `OPENCODE_PASSWORD`, `WEBAPP_HOST` (по умолчанию `127.0.0.1`),
   `TELEGRAM_API_IP` (например, `149.154.167.220`), `TELEGRAM_PROXY_URL` (HTTP/HTTPS-прокси для Bot API).

2. Мост автозапускается плагином `~/.config/opencode/plugins/tg-autostart.ts` при старте OpenCode.
   Изменения `.env` подхватываются на лету (опрос каждые 2 с). Ручной запуск: `npm start` в каталоге `tg-bridge`.
   Перезапуск из Telegram — `/restart_bridge` или кнопка в веб-интерфейсе.

3. **Вход в веб-приложение:**
   - **Safari на iPhone / браузер:** откройте `http://<адрес-ПК>:4097/?key=<WEBAPP_ACCESS_KEY>` (ключ сохранится в `HttpOnly` cookie `oc_key`), либо введите ключ на экране входа. Для установки как приложение: «Поделиться → На экран „Домой“» (нужен HTTPS или localhost/tunnel для service worker).
   - **Telegram Mini App:** оставьте `WEBAPP_PUBLIC_URL` пустым — туннель поднимется автоматически, а кнопка Menu в чате с ботом обновится на актуальный `https://…` (тип `web_app`). Команда `/webapp` (или `/app`) присылает кнопку Web App и обычную ссылку `?key=…` для Safari. Авторизация внутри Telegram происходит автоматически по подписанному `initData` (извлекается из hash `tgWebAppData`; внешний `telegram-web-app.js` грузится асинхронно и не блокирует запуск, если telegram.org недоступен).
   - Можно задать и статический `WEBAPP_PUBLIC_URL=https://…` — тогда автотуннель отключается.

## Автоматический публичный HTTPS-туннель

Если `WEBAPP_PUBLIC_URL` пуст, при старте моста `TunnelManager` (`src/tunnel.js`) поднимает туннель на `http://127.0.0.1:${WEBAPP_PORT}`:

1. **cloudflared** (ищется в `CLOUDFLARED_PATH`, `%LOCALAPPDATA%\Programs\cloudflared\cloudflared.exe`, `Program Files`, WinGet/Chocolatey/Scoop, `/usr/local/bin` и `PATH`):
   `cloudflared tunnel --url http://127.0.0.1:PORT --no-autoupdate`. Ждём URL из stdout/stderr **15 с**; при неудаче пробуем `--protocol http2` (если заданы proxy-переменные `HTTPS_PROXY/HTTP_PROXY/ALL_PROXY` — ещё и вариант `--protocol http2` с очищенным окружением, чтобы системный прокси не мешал).
2. Если `cloudflared` не найден или не выдал URL — **резервный SSH Pinggy**:
   `ssh -o StrictHostKeyChecking=no -o ServerAliveInterval=30 -p 443 -R0:127.0.0.1:PORT a.pinggy.io` (ожидание URL 15 с).

Полученный `https://…` сохраняется в `state.json` (`tunnel.url`, `provider`, `status`, `updatedAt`, …), при обрыве процесса туннель автоматически перезапускается (сначала пробуется провайдер, работавший последним) и ссылка обновляется.
При получении/смене ссылки:
- бот вызывает `setChatMenuButton` (`type: 'web_app'`, текст «OpenCode», URL туннеля + `/`), а при потере URL сбрасывает кнопку в `default`;
- `/webapp` и алиас `/app` присылают кнопку «Открыть Web App» (вход внутри Telegram по `initData`) и обычную ссылку `https://…/?key=WEBAPP_ACCESS_KEY` (Safari на iPhone → «На экран „Домой“»);
- `/tunnel` показывает режим, статус, провайдера/протокол, HTTPS-адрес, PID, время обновления, последнюю ошибку и попытки; `/tunnel reconnect` или кнопка «🔄 Переподключить туннель» принудительно перезапускают туннель.

## Блокировка api.telegram.org (РФ)

В РФ `api.telegram.org` может резолвиться в заблокированный `149.154.166.110`, тогда как `149.154.167.220` доступен.
Мост сам подбирает рабочий IP (параллельная проверка DNS-адресов и резервного `149.154.167.220`, TLS с SNI `api.telegram.org`) и использует его для всех запросов Bot API, включая скачивание файлов.
При необходимости: `TELEGRAM_API_IP=149.154.167.220` или `TELEGRAM_PROXY_URL=http://127.0.0.1:7890` (HTTP/HTTPS-прокси).
MTProto-прокси (TgWsProxy для Telegram-клиентов) для Bot API не подходит.

## Веб-приложение: два независимых модуля

Нижняя панель навигации переключает режимы; состояние каждого модуля сохраняется независимо.

### 1. OpenCode Desktop (Mobile)
- **Drawer (☰):** выбор рабочей папки проекта (список + «Открыть путь…»), список сессий с пагинацией («Загрузить ещё»), кнопка «＋ Новая сессия».
- **Чат и стриминг:** ответы модели в реальном времени через SSE (`/api/events`), сворачиваемые блоки размышлений (thinking) и вызовов инструментов, подсветка кода (highlight.js) с кнопкой «Копировать», markdown-рендер.
- **Диффы и разрешения:** изменения файлов отображаются красно-зелёным unified diff (из `metadata.files[].patch` инструментов `edit`/`write`/`patch`, плюс панель `/api/sessions/:id/diff`); запросы `permission.asked` показываются карточкой с кнопками **Allow Once / Allow Always / Reject**.
- **Панель управления:** поле ввода промпта (автоувеличение), переключатель агента **Build / Plan**, выпадающий список моделей (сгруппирован по провайдерам) и вариантов модели (low/high/max/…).
- **Надёжность:** при обрыве SSE — автопереподключение и фолбэк-поллинг во время выполнения; после завершения хода история подтягивается из API.

### 2. Файловый менеджер и редактор ПК (независим от OpenCode)
- **Навигация:** диски Windows (`C:\`, `D:\`, …), кликабельные хлебные крошки, закладки (Диски, Домой, Рабочий стол, Проекты, `~/.config/opencode`), фильтр по имени в текущей папке с подсветкой совпадений.
- **Операции:** создать файл, создать папку, переименовать, дублировать, удалить (диалог подтверждения), скачать на телефон (blob / Web Share на iOS), загрузить файлы с телефона (XHR с прогресс-баром, несколько файлов).
- **Редактор:** CodeMirror 6 (локальный бандл, без CDN) — подсветка синтаксиса (Markdown, JSON, TS/JS/JSX/TSX, Python, HTML/CSS/XML, SQL, YAML, C/C++, Java, PHP, Rust, Go, Shell, PowerShell, BAT/CMD, INI/ENV, TOML, Dockerfile и др.), номера строк, перенос строк, поиск/автодополнение, панель быстрых символов над клавиатурой (`Tab`, `{}`, `[]`, `()`, `<>`, `#`, `` ` ``, `/`, `\`, …).
- **Сохранение:** индикатор несохранённых изменений (`●`), подтверждение выхода без сохранения, `Ctrl/Cmd+S`; перед каждой перезаписью автоматически создаётся резервная копия в `backups/` с датой и временем в имени. Бинарные файлы и изображения открываются в просмотрщике с возможностью скачивания.
- **Резервные копии** также создаются перед удалением, перезаписью при загрузке/дублировании/перемещении; хранятся последние 500 копий. Удаление папок > 1 ГБ / 20 000 элементов отменяется (защита от отсутствия бэкапа).

## Telegram-бот (кратко)

- `/projects`, `/sessions` — проекты и сессии; текст → промпт в активную сессию; ответы режутся на части ≤ 4000 символов.
- `/status`, `/stop`, `/cancel`, `/restart_bridge`; разрешения приходят с кнопками «Разрешить один раз / всегда / Отклонить».
- `/webapp` (и `/app`) — кнопка Web App + ссылка с ключом для Safari; `/tunnel` — статус HTTPS-туннеля, `/tunnel reconnect` — принудительное переподключение.
- `/files [путь]` (проводник с inline-кнопками: диски, пагинация, «Наверх», «Создать папку»), `/read`, `/write`, `/append`, `/mkdir`, `/mv a | b`, `/cp a | b`, `/rm` (только после подтверждения), загрузка документа в открытую папку с подтверждением.
- `/help` — полный список команд.

## Безопасность

- **Whitelist бота:** первым middleware проверяется `ctx.from?.id === Number(process.env.ALLOWED_USER_ID)`. При несовпадении или незаполненном `.env` сообщения, команды, файлы и нажатия кнопок игнорируются без ответа.
- **Все `/api/*` (включая SSE `/api/events`, файловые операции, разрешения, смену модели/агента)** защищены `requireAuth`:
  1) криптографическая проверка подписи `initData` Telegram WebApp (HMAC-SHA256 с `TELEGRAM_BOT_TOKEN`, проверка `auth_date` и `user.id === ALLOWED_USER_ID`); заголовок `X-Telegram-Init-Data`;
  2) либо `WEBAPP_ACCESS_KEY` (заголовок `X-Access-Key`, `?key=` с установкой `HttpOnly; SameSite=Lax` cookie `oc_key`).
- CSP, `X-Content-Type-Options`, `Referrer-Policy`; секреты редактируются в `bridge.log`; ротация лога 5 МБ.
- PID-файл и `/healthz` не дают запустить дубликаты; плагин использует `.autostart.lock`.

## Структура

```
tg-bridge/
├── .env / .env.example
├── src/
│   ├── index.js          # запуск, PID-lock, SSE, hot-reload .env, перезапуск
│   ├── bot.js            # Telegram-бот (grammy)
│   ├── opencode.js       # клиент REST API v2 + SSE
│   ├── telegram-net.js   # подбор рабочего IP api.telegram.org / прокси
│   ├── tunnel.js         # автотуннель: cloudflared (QUIC/HTTP2) → SSH Pinggy, автоперезапуск
│   ├── event-hub.js      # SSE-рассылка событий OpenCode веб-клиентам
│   ├── webapp.js         # Express: PWA-статика, API, авторизация
│   ├── files.js          # файловые операции и резервные копии
│   ├── store.js, config.js, logger.js, formatting.js
├── public/
│   ├── index.html, app.css, app.js
│   ├── manifest.json, sw.js
│   ├── icons/            # icon-192/512, apple-touch-icon, favicon
│   └── vendor/           # editor.js (CodeMirror 6), highlight.js
├── web/                  # исходники браузерных бандлов (editor-entry.js, hljs-entry.js)
├── scripts/              # build-web.mjs, gen-icons.mjs
├── test/                 # run-tests.js, bot-tests.js, e2e-tests.js, ui-tests.mjs
└── backups/, bridge.log, state.json, tg-bridge.pid
```

## Сборка и тесты

```
npm run build:web   # пересобрать public/vendor/editor.js и highlight.js (esbuild)
npm run build:icons # перегенерировать PNG-иконки
npm test            # 42 unit/WebApp + 10 тестов туннеля + 64 бот-теста (без сети)
npm run test:tunnel # только тесты TunnelManager (фейковые процессы)
npm run test:e2e    # реальный цикл OpenCode (создаёт и удаляет тестовую сессию)
npm run test:ui     # 18 UI-тестов в headless Chrome против изолированного экземпляра моста
```
