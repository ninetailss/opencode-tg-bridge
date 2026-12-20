# OpenCode TG Bridge

Мобильное управление [OpenCode](https://opencode.ai) из Telegram и через встроенный WebApp (PWA / Telegram Mini App), плюс установщик для Windows.

## Скачать и установить

Готовый установщик публикуется в разделе **Releases** этого репозитория:

- `OpenCode-TG-Bridge-Installer-v1.0.0.exe` — единый установщик для Windows (без прав администратора, в профиль пользователя). Он сам разворачивает мост, панель управления, ярлыки и запись в «Установленных приложениях».

Исходники обеих частей приложения находятся в этом же репозитории (см. ниже).

## Что в репозитории

| Путь | Назначение |
|---|---|
| `tg-bridge/` | Исходники моста: Telegram-бот (grammy), WebApp/PWA (Express + SSE + CodeMirror 6), туннель HTTPS (cloudflared / Pinggy), API для работы с файлами ПК |
| `tg-bridge/test/` | Юнит-тесты API, тесты бота, туннеля и UI E2E-тесты (headless Chrome + реальный OpenCode) |
| `plugins/tg-autostart.ts` | Плагин OpenCode для автозапуска моста |
| `opencode-tg-bridge-installer/` | Мастер установки и управления для Windows: Dashboard, настройка Telegram/OpenCode/туннеля, установка в систему, Inno Setup сборка |
| `scripts/rebuild-all.ps1` | Полная пересборка: payload → дистрибутив → тесты → мягкий перезапуск живого моста |

Подробная документация:
- [`tg-bridge/README.md`](tg-bridge/README.md) — возможности, `.env`, команды Telegram, WebApp, туннели;
- [`opencode-tg-bridge-installer/README.md`](opencode-tg-bridge-installer/README.md) — установщик, мастер, Dashboard, сборка Inno Setup.

## Быстрый старт (мост)

Требования: Node.js 20+, OpenCode v2.5+ (REST `/api/*` + SSE `/api/event`).

```powershell
cd tg-bridge
Copy-Item .env.example .env   # заполните TELEGRAM_BOT_TOKEN, ALLOWED_USER_ID, WEBAPP_ACCESS_KEY
npm install
npm start
```

Дополнительно:
- скопируйте `plugins/tg-autostart.ts` в `~/.config/opencode/plugins/`, чтобы мост поднимался вместе с OpenCode;
- WebApp доступен на `http://127.0.0.1:4097/?key=<WEBAPP_ACCESS_KEY>` (или через HTTPS-туннель);
- в Telegram: `/start`, `/webapp`, `/status`, `/tunnel`, `/help`.

## Установщик Windows

```powershell
cd opencode-tg-bridge-installer
powershell -ExecutionPolicy Bypass -File .\Build-Portable.ps1
```

На выходе:
- `dist\OpenCode-TG-Bridge-Setup\` — портативная папка;
- `dist\OpenCode-TG-Bridge-Setup-v1.0.0.zip` — портативный архив;
- `dist\OpenCode-TG-Bridge-Installer-v1.0.0.exe` — единый установщик Inno Setup.

## Полная пересборка и тесты

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\rebuild-all.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\rebuild-all.ps1 -WithUiTests
```

Или вручную:

```powershell
cd tg-bridge
npm test            # unit / tunnel / bot
npm run test:ui     # UI E2E: headless Chrome + изолированный мост + реальный OpenCode
```

## Безопасность

- Не коммитьте личные файлы: `.env`, `backups/`, `bridge.log`, `state.json`, `tg-bridge.pid`, `.autostart.lock` — они в `.gitignore`.
- `WEBAPP_ACCESS_KEY` — секретный ключ доступа к WebApp и API; не публикуйте его.
- Доступ к боту ограничен `ALLOWED_USER_ID`; WebApp дополнительно проверяет Telegram `initData` или ключ доступа.
