# OpenCode TG Bridge — Setup & Control Wizard

Автономный графический мастер установки и панель управления для **OpenCode TG Bridge** (Telegram-бот + мобильное PWA для управления OpenCode и файлами ПК) в эстетике OpenCode Desktop: угольный фон `#0A0A0B` / `#111113`, тонкие границы `1px solid rgba(255,255,255,0.07)`, моноширинные статусы и аккуратный живой терминал логов.

## Быстрый запуск

1. Запустите единый установщик **`OpenCode-TG-Bridge-Installer-v1.0.0.exe`** (или портативно — `Start-Installer.bat` / `OpenCode-TG-Bridge-Setup.exe`).
2. `OpenCode-TG-Bridge-Setup.exe` — быстрый нативный WinExe: **напрямую** (без `powershell.exe`) проверяет `node.exe`, запускает скрытый `node installer/server.js`, ждёт готовности локального TCP-порта `127.0.0.1` и сразу открывает **отдельное чистое окно Edge/Chrome** с флагами `--app=http://127.0.0.1:… --window-size=980,720` (обычно ~0.4–0.5 секунды).
3. Если **Node.js не найден** (или версия ниже 20), появится диалог с предложением автоматической установки:
   `winget install --id OpenJS.NodeJS.LTS --exact --accept-package-agreements --accept-source-agreements`.
   После установки мастер запускается автоматически.
4. При **повторном запуске**, если система уже установлена, лаунчер сразу открывает **панель управления (Dashboard)**.

Для отладки: `OpenCode-TG-Bridge-Setup.exe --wizard` (принудительно мастер), `--no-browser` (запустить сервер и вывести URL), `--uninstall` (окно подтверждения полного удаления). `Start-Installer.bat` также предпочитает напрямую запускать `.exe`; `--console` оставлен как отладочный запуск через PowerShell.

## Единый установщик Inno Setup

- Классический установщик одним файлом: `dist\OpenCode-TG-Bridge-Installer-v1.0.0.exe` (сборка `installer.iss`, Inno Setup 6/7).
- Тёмная строгая стилистика (`WizardStyle=modern dark hidebevels includetitlebar`, фон `#0A0A0B`) и фирменная иконка/графика `launcher/app.ico`.
- Выбор каталога установки, по умолчанию `%LOCALAPPDATA%\Programs\OpenCodeTGBridge` — **без прав администратора**.
- Экран задач: «Создать ярлык на Рабочем столе», «Создать ярлык в меню «Пуск»».
- Автоматическая регистрация в «Установленных приложениях» Windows через `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge` (`UninstallString` ведёт на `unins000.exe`, `NoModify=1`, `NoRepair=1`).
- Финальный экран с включённой по умолчанию галочкой **«Запустить OpenCode TG Bridge»** — открывает установленную панель управления / мастер настройки Telegram-бота.
- При удалении через Windows установщик задаёт вопрос, удалять ли данные моста; при согласии аккуратно останавливает фоновые процессы, удаляет `~/.config/opencode/tg-bridge`, плагин `tg-autostart.ts`, ярлыки и служебные файлы мастера (`launcher/uninstall-cleanup.ps1`).

## Что делает мастер (4 шага)

### Шаг 1. Диагностика системы
- Проверяет **OpenCode** (`~/.config/opencode/`, сервер OpenCode по `service.json` / `OPENCODE_URL`), **Node.js**, **cloudflared**, а также `npm`, `winget` и наличие Edge/Chrome.
- Анимированные статус-индикаторы и кнопки **«Установить в 1 клик»** для недостающих компонентов:
  - `cloudflared` — скачивание официального `cloudflared.exe` с GitHub Releases в `%LOCALAPPDATA%\Programs\cloudflared\` (резерв — `winget install Cloudflare.cloudflared`);
  - `OpenCode CLI` — `npm install -g opencode-ai` + создание каталога `~/.config/opencode`;
  - `Node.js LTS` — `winget install OpenJS.NodeJS.LTS`.
- Весь вывод установки транслируется в живой терминал мастера (SSE).

### Шаг 2. Подключение Telegram-бота
- Слева — визуальный гайд с кнопками перехода в **@BotFather** и **@userinfobot** и копируемой командой `/newbot`.
- Справа — поля `TELEGRAM_BOT_TOKEN` и `ALLOWED_USER_ID`, кнопка **«Проверить и привязать»**: реальный запрос `getMe` к Telegram Bot API (с автоподбором рабочего IP `api.telegram.org`, актуально для РФ) и карточка подключённого бота с галочкой.

### Шаг 3. Режим связи с телефоном
- **Авто-туннель HTTPS (Cloudflare / Pinggy)** — рекомендуется: работает из любой сети и с мобильного интернета без VPN, поддерживает Telegram Mini App и Safari на iPhone.
- **Локальная сеть / Tailscale** — прямое подключение без внешних сервисов: мост слушает `0.0.0.0`, автотуннель отключается, в `WEBAPP_PUBLIC_URL` записывается локальный адрес.
- Краткое сравнение режимов по доступности, настройке, приватности и Telegram Mini App.

### Шаг 4. Установка и тест
- Развёртывание файлов в `~/.config/opencode/tg-bridge/` (быстрое копирование через `robocopy` на Windows; production-зависимости уже включены в `payload/tg-bridge/node_modules` — офлайн-дистрибутив, при их отсутствии выполняется `npm install --omit=dev`).
- Регистрация плагина автозапуска `~/.config/opencode/plugins/tg-autostart.ts`.
- Генерация нового `WEBAPP_ACCESS_KEY` (32 hex-символа) и запись `.env` (прежний `.env` сохраняется в `.env.bak-…`).
- Опции интеграции с Windows (включены по умолчанию):
  - **«Установить панель управления в систему и добавить в меню «Пуск»»** — копирует `OpenCode-TG-Bridge-Setup.exe`, `Start-Installer.bat`, `launcher/`, `installer/` (и `payload/` для переустановки) в `%LOCALAPPDATA%\Programs\OpenCodeTGBridge\`, регистрирует приложение в `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge` (`DisplayName`, `DisplayVersion`, `Publisher`, `DisplayIcon`, `InstallLocation`, `UninstallString` с `--uninstall`, `NoModify=1`, `NoRepair=1`) и создаёт ярлык в меню «Пуск»;
  - **«Создать ярлык на Рабочем столе»** — создаёт `OpenCode TG Bridge.lnk` с иконкой `app.ico` на Рабочем столе и в меню «Пуск» (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\OpenCode TG Bridge.lnk`).
  Программа появляется в поиске Windows, меню «Пуск» и разделе «Параметры → Приложения → Установленные приложения» без прав администратора.
- Запуск моста в фоне и ожидание `/healthz`; прогресс по шагам с чек-листом и живым терминалом.
- Результат: ссылка доступа (с ключом) и **QR-код для iPhone**, кнопка **«Отправить тестовое сообщение в Telegram»** (`sendMessage` + кнопка Web App / Safari) и переход в панель управления.

## Панель управления (Dashboard)

- Живые индикаторы состояния (обновление каждые ~2 секунды): **OpenCode API**, **Telegram Bot** (`getMe`), **HTTPS-туннель / локальный доступ**, процесс моста.
- Кнопки **«Перезапустить» / «Остановить» / «Запустить»** (завершение дерева процессов моста и туннеля, ожидание `/healthz`).
- Ссылка для телефона с кнопкой копирования, QR-код, локальные адреса (Wi-Fi / Tailscale), сведения о провайдере и протоколе туннеля.
- Смена `TELEGRAM_BOT_TOKEN` / `ALLOWED_USER_ID` на лету (с проверкой нового токена через `getMe`); мост подхватывает `.env` автоматически.
- Кнопка **«Тест в Telegram»**.
- Живой просмотр `bridge.log` (SSE-хвост файла, фильтр уровней, следование за логом, очистка вида).
- Раздел **«Интеграция с Windows»**: статус установки в систему, ярлыков и записи в «Установленных приложениях», кнопки **«Установить в систему»**, **«Создать ярлык на Рабочем столе»** и **«Добавить в меню «Пуск»»** — на случай, если опции были отключены при первой установке.
- **Полное удаление (Uninstall)**: остановка моста и туннеля, удаление `~/.config/opencode/tg-bridge` вместе с `.env`, `backups/`, `state.json`, `bridge.log` и плагина автозапуска, ярлыков с Рабочего стола и из меню «Пуск», ветки реестра `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge` и отложенное удаление `%LOCALAPPDATA%\Programs\OpenCodeTGBridge\` фоновым `cmd /c ... rmdir /s /q` после закрытия окна. После удаления мастер возвращается к шагу 1. При запуске с `--uninstall` (из списка приложений Windows) сразу открывается панель управления с окном подтверждения удаления.

## Безопасность

- Сервер мастера слушает только `127.0.0.1` на случайном порту; все `/api/*` (включая SSE) требуют одноразовый токен запуска (`X-Installer-Token` / `?t=`), чужие `Origin` отклоняются.
- Токен бота и `WEBAPP_ACCESS_KEY` не выводятся в логи и не передаются третьим лицам; запросы идут только на `api.telegram.org`.
- Сервер мастера автоматически завершается через несколько минут после закрытия окна приложения (нет heartbeat-пингов).

## Структура

```
opencode-tg-bridge-installer/
├── Start-Installer.bat          # запуск в один клик (напрямую OpenCode-TG-Bridge-Setup.exe)
├── Build-Portable.ps1           # сборка portable-папки, ZIP и единого установщика Inno Setup
├── installer.iss                # скрипт классического установщика Inno Setup 6/7
├── OpenCode-TG-Bridge-Setup.exe # быстрый нативный лаунчер (компилируется из C#)
├── launcher/
│   ├── OpenCodeTGSetup.cs       # исходник WinExe-лаунчера: Node.js → server.js → TCP 127.0.0.1 → Edge/Chrome --app
│   ├── uninstall-cleanup.ps1    # остановка моста и очистка при деинсталляции через Inno Setup
│   ├── launcher.ps1             # резервный PowerShell-лаунчер (--console)
│   ├── launch-hidden.vbs        # скрытый запуск PowerShell из .bat
│   └── app.ico                  # иконка
├── installer/
│   ├── server.js                # HTTP-сервер: API мастера, Dashboard, SSE-логи, установка/удаление
│   ├── lib/                     # paths, integration (Windows: файлы/ярлыки/реестр/удаление), telegram, system, bridge, qr
│   ├── public/                  # index.html, app.css, app.js (интерфейс мастера и панели управления)
│   └── vendor/qrcode.mjs        # qrcode-generator (MIT) для QR-кодов
├── payload/
│   ├── tg-bridge/               # runtime моста + production node_modules (офлайн)
│   └── plugins/tg-autostart.ts  # плагин автозапуска OpenCode
├── tools/                       # build-payload.mjs, make-ico.mjs, make-installer-art.ps1
└── dist/                        # portable-папка, ZIP, единый установщик и backups/
```

## Сборка портативного дистрибутива

Полная пересборка (рекомендуется) — из корня `D:\aiprod\opencodebot`:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\aiprod\opencodebot\scripts\rebuild-all.ps1
```

Скрипт создаёт резервную копию с меткой времени в `~/.config/opencode/tg-bridge/backups/rebuild-YYYY-MM-DD_HH-mm-ss/`, при необходимости пересобирает бандлы редактора (`scripts/build-web.mjs`), синхронизирует `payload/` из `~/.config/opencode/tg-bridge` и плагина автозапуска, запускает `Build-Portable.ps1`, прогоняет тесты и мягко перезапускает живой мост на порту из `.env` (по умолчанию `4097`) через `/api/bridge/restart`. Ключ `-WithUiTests` добавляет UI-тесты, `-NoRestart`/`-SkipTests`/`-NoBackup` отключают соответствующие шаги.

Только дистрибутив (без тестов и перезапуска):

```powershell
powershell -ExecutionPolicy Bypass -File .\Build-Portable.ps1
```

Скрипт пересобирает `payload/` из `~/.config/opencode/tg-bridge` (только runtime-файлы и production-зависимости), генерирует иконку и тёмную графику установщика, компилирует `OpenCode-TG-Bridge-Setup.exe` встроенным `csc.exe` и собирает:
- `dist\OpenCode-TG-Bridge-Setup\` — портативную папку;
- `dist\OpenCode-TG-Bridge-Setup-v1.0.0.zip` — ZIP-архив;
- `dist\OpenCode-TG-Bridge-Installer-v1.0.0.exe` — единый классический установщик Inno Setup.

Предыдущие ZIP и установщик при каждой сборке сохраняются в `dist\backups\<дата_время>\` (ротация через `-KeepDistBackups`, по умолчанию 12). Для сборки установщика нужен `ISCC.exe` (Inno Setup 6/7); если он не найден, `Build-Portable.ps1` попробует установить его через `winget install --id JRSoftware.InnoSetup --exact --accept-package-agreements --accept-source-agreements`.

**Защита от утечки личных данных:** и `tools/build-payload.mjs`, и `Build-Portable.ps1` явно исключают и проверяют отсутствие `.env` (кроме `.env.example`), `backups/`, `bridge.log`, `state.json`, `tg-bridge.pid` и `.autostart.lock` в `payload/`, `dist/` и ZIP-архиве — при обнаружении сборка прерывается с ошибкой.

## Переменные окружения (для отладки и тестов)

| Переменная | Назначение |
|---|---|
| `OC_TG_HOME` | Подменяет домашний каталог (изолированная установка в тестах) |
| `OC_TG_INSTALLER_DATA` | Каталог состояния мастера (по умолчанию `%LOCALAPPDATA%\OpenCodeTGBridge\installer`) |
| `OC_TG_PAYLOAD_DIR` | Альтернативный путь к `payload/` |
| `OC_TG_INSTALLER_IDLE_MS` | Таймаут простоя сервера мастера (по умолчанию 180000 мс) |
| `OC_TG_INSTALL_DIR` | Переопределение каталога установки приложения (по умолчанию `%LOCALAPPDATA%\Programs\OpenCodeTGBridge`) |
| `OC_TG_DESKTOP_DIR` | Переопределение каталога Рабочего стола (для изолированных тестов) |
| `OC_TG_START_MENU_DIR` | Переопределение каталога меню «Пуск» → Программы (для изолированных тестов) |
| `OC_TG_REGISTRY_KEY` | Тестовая ветка реестра вместо `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenCodeTGBridge` |
| `OC_TG_UNINSTALL` | `1` — включить режим `--uninstall` без аргумента командной строки |
| `TELEGRAM_API_IP` | Принудительный IP для `api.telegram.org` |

## Тесты

```powershell
node installer\test\installer-tests.mjs
```

Тест запускается в изолированном окружении: подменяются `LOCALAPPDATA`, `USERPROFILE`/`OC_TG_HOME`, `APPDATA`, Рабочий стол, меню «Пуск» и ветка реестра `HKCU\Software\OpenCodeTGBridgeTests\<run>\Uninstall`; рабочие каталоги и временные файлы — только в `%TEMP%`, без мусора в рабочей папке проекта. Проверяются копирование файлов в систему, запись `Uninstall` в реестр, ярлыки `.lnk`, установка через API с опциями шага 4, прямой запуск `OpenCode-TG-Bridge-Setup.exe` (включая `--uninstall`), отложенное удаление каталога и полное удаление.
