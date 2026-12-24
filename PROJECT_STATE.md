# PROJECT_STATE — OpenCode TG Bridge

Обновлено: 2026-12-24 (аудит, синхронизация зеркала, watchdog SSE, DeepSeek в UI-тестах).

## Что это
Удалённое управление OpenCode v2.5+ с телефона: Telegram-бот (grammy, whitelist по `ALLOWED_USER_ID`) + встроенный WebApp (PWA / Telegram Mini App) на Express 5, с файловым менеджером ПК, редактором CodeMirror 6, разрешениями/вопросами OpenCode, очередью сообщений и авто-HTTPS-туннелем (cloudflared → SSH Pinggy). Плюс Windows-установщик/панель управления (Inno Setup + локальный мастер на Node).

## Расположение
- Репозиторий (git): `D:\aiprod\opencodebot` (`tg-bridge/` — зеркало исходников, `opencode-tg-bridge-installer/`, `plugins/tg-autostart.ts`, `scripts/rebuild-all.ps1`).
- Живой рантайм (источник истины для `rebuild-all.ps1`): `%USERPROFILE%\.config\opencode\tg-bridge\`.
- Плагин автозапуска: `%USERPROFILE%\.config\opencode\plugins\tg-autostart.ts` (идентичен `plugins/tg-autostart.ts`).
- Состояние/секреты (не коммитить): `.env`, `state.json`, `bridge.log`, `tg-bridge.pid`, `backups/`.
- Постоянный MCP проекта (`./opencode.json`): `context7`, `sequential-thinking`, `playwright` — все `disabled: false`.

## Стек
- Backend: Node.js 20+ ESM, Express 5, grammy, dotenv, https-proxy-agent.
- Frontend: vanilla JS + CSS (PWA), CodeMirror 6 + highlight.js (esbuild-бандлы `public/vendor/`), service worker.
- Установщик: Node HTTP-сервер (только `127.0.0.1`, токен запуска), PowerShell/Inno Setup, C# лаунчер.

## Команды
```powershell
cd $env:USERPROFILE\.config\opencode\tg-bridge
npm test              # unit 48 + tunnel 10 + bot 74
npm run test:ui       # UI E2E 29 (headless Chrome + изолированный мост + реальный OpenCode)
npm run test:e2e      # реальный бот-цикл (нужен OpenCode)
node D:\aiprod\opencodebot\opencode-tg-bridge-installer\test\installer-tests.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File D:\aiprod\opencodebot\scripts\rebuild-all.ps1 -WithUiTests
```
Линтера/тайпчекера в проекте нет; синтаксис проверяется `node --check`, сборка фронта — `npm run build:web` (входит в `rebuild-all.ps1`).

## Архитектура (кратко)
- `src/index.js` — запуск: PID-lock, `.env` watch, HTTP-сервер, SSE-цикл OpenCode, бот, туннель, мягкий перезапуск.
- `src/webapp.js` — статика PWA, `/healthz`, `/api/*` (авторизация: `X-Access-Key` / `?key=` / HttpOnly-cookie `oc_key` / Telegram `initData` HMAC), SSE `/api/events`, файловый API, формы/разрешения.
- `src/bot.js` — команды, файловый менеджер в inline-кнопках, разрешения, уведомления, туннель.
- `src/opencode.js` — REST-клиент OpenCode + бесконечный SSE-цикл с reconnect.
- `src/tunnel.js` — автозапуск cloudflared/Pinggy, состояние в `store.state.tunnel`.
- `src/files.js` — файловые операции, бэкапы в `backups/`, лимиты (1 ГБ / 20 000 элементов).
- `src/store.js` — атомарный `state.json` (tmp+rename), токены путей, pending-режимы.
- `src/event-hub.js` — SSE-хаб веб-клиентов, heartbeat 15 с.
- `public/app.js` / `app.css` / `index.html` — WebApp: 2 модуля (OpenCode, Файлы ПК), редактор, очередь, вложения, формы.
- `opencode-tg-bridge-installer/` — мастер установки/дашборд, `dist/` и `payload/` собираются скриптом.

## Текущее состояние (2026-12-24, аудит: зависание ожидания, Enter на iOS, загрузки)
- WebApp: `api()` с таймаутом 20 с; сторож хода 8 с; watchdog SSE 45 с (сервер шлёт ping каждые 15 с); textarea `enterkeyhint="enter"`; кнопка «Сохранить» для iOS (`offerSave`); прогресс скачивания; лимиты 1 ГБ (скачивание/загрузка).
- Мост: `opencode.js` не повторяет не-GET запросы при таймауте (защита от дубля промпта).
- Мост: watchdog upstream-SSE (`runEventLoop`): 5 мин без данных → переподключение (OpenCode не шлёт heartbeat).
- Git-зеркало `tg-bridge/` синхронизировано с рантаймом (коммит `fcf698f`).
- Бот: сообщение о файлах >50 МБ отправляет в WebApp (лимит Bot API не обойти без локального `telegram-bot-api`).
- Верификация (2026-12-24, финал): `rebuild-all.ps1 -WithUiTests` — EXIT=0 (182,5 с), UI-тесты 31/0 на `opencode-go/deepseek-v4.1-flash` (тест назначает её тестовой сессии, `TEST_MODEL` в `ui-tests.mjs`); мост PID 5988 → 21268.
- Релиз v1.1.0 (2026-12-24): версия во всех местах (`tg-bridge/package.json`, `config.js APP_VERSION`, установщик, `installer.iss`, `Build-Portable.ps1`, README). UI-тест «Скролл и инкрементальный рендер» переведён с фиксированного `sleep(320)` на опрос до 3 с (реальный стрим модели двигал низ, флейк).
- Не делаем: переход `/api/event` → `/api/experimental/session/:id/wait`. Эндпоинт experimental и не проверен на живом OpenCode; потери событий при переподключении уже компенсируются пересинхронизацией разрешений (`onConnected`) и гидратацией из истории; watchdog 5 мин закрывает зависание. Вернуться, если OpenCode выпустит стабильный wait-эндпоинт.
- DevLog: `DevLog/2026-12-24 OpenCode TG Bridge — зависание ожидания и Enter на iOS.md`.

## Текущее состояние (2026-12-22, фикс Pinggy)
- Туннель:
  - Pinggy перестал пускать SSH без ключа (`Permission denied (publickey,password)`): `TunnelManager._ensureSshKey()` один раз генерирует ed25519-ключ в `%USERPROFILE%\.config\opencode\tg-bridge-ssh\id_ed25519`, SSH запускается с `-i`, `BatchMode=yes`, `PreferredAuthentications=publickey`, `ConnectTimeout=10`.
  - `_tryPinggy` при недоступности порта 443 автоматически пробует порт 80 (обе ошибки видны в `attempts`).
  - `extractTunnelUrl` понимает новые домены Pinggy (`run.pinggy-free.link`, `free.pinggy.net`) и выбирает основной `run.pinggy-free.link`.
  - Тесты `tunnel-tests.js`: 11/0; живой прогон без cloudflared получил URL Pinggy и status active.
  - `scripts/rebuild-all.ps1` (2026-12-22): EXIT=0 за 121,9 с; run-tests 49/0, tunnel 11/0, bot 79/0, installer 8/8; payload/dist/ZIP/EXE собраны; живой мост PID 5408 → 12792.

## Текущее состояние (2026-12-21, раунд 2: WebApp UX + уведомления)
- WebApp:
  - `public/app.js` `hydrateLiveFromMessages()` — после reload/реконнекта live-карточка собирается из незавершённого сообщения истории; дублирующее сообщение скрывается; `session.step.started/first-token/ended`, `session.usage.updated` дают модель/уровень размышлений и токены; «Ожидание ответа модели…» — компактная строка внизу только в реальных паузах (не во время стрима и не после блоков навсегда).
  - Скролл переписан (pin-to-bottom как в OpenCode Desktop): rAF + Resize/MutationObserver; отпускает **любое** движение вверх (колесо/свайп/клавиши/скроллбар, даже 1px и очень медленно — rAF-цикл отменяется сразу, повторное прилипание только по движению вниз до низа/кнопке «Вниз»/End/отправке); уменьшение контента не отпускает; вложенные прокручиваемые блоки (код/вывод инструментов) скроллятся сами и не отпускают чат; drag скроллбара не перебивается пином; свайп-порог 3px; при активном стриме unpin держится, кнопка возвращает и снова следует росту.
  - Папка проекта: кнопка «Новая папка» в drawer → `openFolderPicker` (навигация, закладки, создание папки через `/api/fs/mkdir`, выбор → `selectProject`), тот же файловый API, что у «Файлы ПК».
  - Ответ: футер с «Размышления: <вариант|авто> · <N> tok/s» (по `tokens.output` и времени от `firstToken`/`created` до `completed`) и кнопкой «Копировать ответ»; `/api/messages` отдаёт `tokens`, `timing {created, firstToken, completed}`, `ordinal` частей.
  - Композер: скрытая кнопка отправки не занимает ширину (absolute), placeholder «Сообщение…», короткие имена моделей (`modelDisplayName`), ✦-иконка уровня размышлений, спокойные кнопки; toast под шапкой.
- Бот:
  - `bot.js` `isSessionRelevant()` — уведомления о вопросах/формах (`onUserInputRequired`), разрешениях (`onPermissionAsked`, `syncPendingPermissions`) и ошибках (`notifyOpenCodeError`) отправляются только для активной сессии или сессии активного проекта; события чужих проектов (UI-тесты в Temp/opencode, другие проекты OpenCode) игнорируются.
  - Дедупликация `question.asked` + `form.created` по id вызова инструмента (`metadata.tool.id`).
  - `taskCompleted`: уведомления о завершении теперь работают для **всех сессий активного проекта**, а не только для промптов из Telegram: `passiveTexts` копит `session.text.ended` для сессий без `turns`; `finalizeTurn` для них берёт текст из `passiveTexts`, при отсутствии — из истории OpenCode (`fetchRecentAssistantText`), добавляет заголовок «Сессия «…»» и кнопку Mini App; `session.idle` — страховка и для пассивных сессий; `taskCompleted=false` подавляет; чужие проекты игнорируются (`isSessionRelevant`).
- Telegram-вывод: `formatting.js` `plainFromMarkdown()` превращает Markdown ответа модели в чистый текст (без `##`, `**`, `` ` ``, таблицы → читаемые списки с подписями колонок, код сохраняется как есть); применяется в `finalizeTurn` и ошибках бота. Тест `run-tests.js` (49/0).
- Скролл-механика проверена изолированной headless-пробой (17/17 PASS): медленное колесо по 1px, очень медленный реальный touch-свайп через CDP (шаг 2px), рост контента при unpin, докрутка вниз, уменьшение контента, вложенный скроллер, активный стрим (unpin + «Вниз» + следование), клавиатура PageUp/End.
- Верификация (2026-12-21, финал): `scripts/rebuild-all.ps1 -WithUiTests` — EXIT=0 (239,5 с): `run-tests` 49/0, `tunnel` 10/0, `bot` 79/0, `installer` 8/8, `ui-tests` 31/0 (добавлен тест медленного колеса и клавиатуры); живой мост PID 12240 (`/healthz` ok, бот @opencodemob_bot запущен).

## Состояние после аудита 2026-12-21 (раунд 1)
- Тесты до правок: `npm test` ✅ (48/10/74), installer-tests ✅ 8, `npm run test:ui` — прогон 1: 28/29 (флейк смены модели), прогон 2: 29/29.
- Исправлено:
  - `webapp.js`: временные вложения удаляются в `finally` и при ошибке OpenCode; проверка длины промпта до чтения файлов; файловый поток скачивания закрывается при обрыве клиента; `/api/fs/bookmarks` отдаёт имена иконок (`home/desktop/folder/settings`).
  - `files.js`: ошибки валидации путей/операций получили HTTP-статусы 400/409 (раньше 500).
  - `public/app.js`: гонка SSE `session.model.selected` с локальным выбором модели (`modelPushPending`, откат UI по бэкенду при ошибке); `renderToolHtml` — live tool-блок всегда `defaultOpen` (флейк быстрого `read`); emoji-иконки заменены на SVG; `inert`/`aria-hidden` для закрытого drawer; клавиатурная активация строк файлов/дисков; сессионные бейджи — статус-точки.
  - `public/index.html`: убран запрет zoom (`maximum-scale=1, user-scalable=no`), добавлены `aria-label` полям, иконка refresh — SVG.
  - `public/app.css`: контраст `--muted-2` → `#86868C`; `:focus-visible` для полей; без gradient/glow/uppercase-лейблов; размеры мелких кнопок увеличены; статус-точки сессий.
  - `opencode-tg-bridge-installer/installer/public/app.css`: тот же unslop/a11y-проход (плоские поверхности, без glow/uppercase, focus-visible, контраст).
  - `test/run-tests.js`: регрессии на удаление вложений при успехе/ошибке, имена иконок закладок, 400 на пустой путь.
- Верификация раунда 1 (2026-12-21): `scripts/rebuild-all.ps1 -WithUiTests` — EXIT=0 (203,3 с); run-tests 48/0, tunnel 10/0, bot 74/0, installer 8/8, ui-tests 29/0; живой мост PID 16016 → 23476.
- Исправленные флейки UI-тестов: смена модели (SSE `session.model.selected` vs локальный выбор → `modelPushPending`), свёрнутый live tool-блок быстрого инструмента (`defaultOpen = live || ...`).

## Инварианты
- Личные файлы (`.env`, `backups/`, `bridge.log`, `state.json`, `tg-bridge.pid`, `.autostart.lock`) не попадают в `payload/`, `dist/` и git.
- Перед перезаписью/удалением файлов ПК создаётся бэкап в `tg-bridge/backups/`.
- Бот отвечает только `ALLOWED_USER_ID`; все `/api/*` требуют ключ или подписанный Telegram `initData`.
- `payload/` и `dist/` — только через `scripts/rebuild-all.ps1` (или `Build-Portable.ps1`).

## Ссылки
- Obsidian: `Projects/OpenCode TG Bridge/` — карточка, `Architecture.md`, `IPC Contracts.md`, `Flow.canvas`, `Audit.md`.
- DevLog: `DevLog/2026-12-21 OpenCode TG Bridge — аудит и исправления.md`.
