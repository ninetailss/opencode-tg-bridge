/* OpenCode TG Bridge — Setup & Control Wizard (vanilla JS, без внешних зависимостей) */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad2 = (n) => String(n).padStart(2, '0');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // -------------------------------------------------------------------------
  // Иконки (монохромные SVG, наследуют currentColor)
  // -------------------------------------------------------------------------
  const ICONS = {
    terminal: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M7 9.5l3 2.5-3 2.5M12.5 15H17"/>',
    folder: '<path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.2l2 2H18a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5z"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4.5V9h-4.5"/>',
    restart: '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2h.01"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.8h.01"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 6.1A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17.6 17.6 0 0 1-3.2 4M6.3 6.9A17.3 17.3 0 0 0 2.5 12s3.5 6.5 9.5 6.5c1.4 0 2.6-.3 3.8-.8"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    play: '<path d="M7 5l12 7-12 7z"/>',
    square: '<rect x="6.5" y="6.5" width="11" height="11" rx="2.2"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4.5A1.5 1.5 0 0 1 16.5 20h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10"/>',
    shield: '<path d="M12 3l7.5 3v5.5c0 4.8-3.1 8.1-7.5 9.5-4.4-1.4-7.5-4.7-7.5-9.5V6z"/><path d="M9 12.2l2.2 2.2 4-4.2"/>',
    bot: '<rect x="4" y="7.5" width="16" height="12" rx="3.5"/><path d="M12 3.5v4M8.5 13h.01M15.5 13h.01M9 16.5h6"/><path d="M2.5 12v3M21.5 12v3"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    home: '<path d="M4 11.5L12 4l8 7.5"/><path d="M6 10v9.5h12V10"/><path d="M10 19.5v-5.5h4v5.5"/>',
    wifi: '<path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.3a9.5 9.5 0 0 1 13 0M8.6 15.5a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19" r="1" fill="currentColor" stroke="none"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M10.8 12.2L19 4M15 8l3 3M17.5 5.5l2.5 2.5"/>',
    trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/><path d="M10 11v5M14 11v5"/>',
    send: '<path d="M21 3L10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5z"/>',
    log: '<path d="M5 5h14M5 10h14M5 15h9M5 20h6"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.2a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.2a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.2a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.2a1.7 1.7 0 0 0-1.4 1z"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2.5"/><path d="M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3"/>',
    cloud: '<path d="M7 18.5h10.5a4 4 0 0 0 .7-7.9A6 6 0 0 0 6.6 9.2 4.7 4.7 0 0 0 7 18.5z"/>',
    node: '<path d="M12 2.8l8 4.6v9.2l-8 4.6-8-4.6V7.4z"/><path d="M9.2 15.5V8.5l5.6 7V8.5"/>',
    opencode: '<rect x="3" y="4" width="18" height="16" rx="3.5"/><path d="M7.5 9.5l3 2.5-3 2.5M13 15h4"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>',
    lock: '<rect x="4.5" y="10" width="15" height="10.5" rx="2.5"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/>',
    download: '<path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M4.5 19.5h15"/>',
    spark: '<path d="M11 3.5l1.7 4.8 4.8 1.7-4.8 1.7L11 16.5l-1.7-4.8L4.5 10l4.8-1.7z"/><path d="M18.5 15l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7z"/>',
    chevron: '<path d="M9 6l6 6-6 6"/>',
    qr: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
    keyOff: '<circle cx="8" cy="15" r="4"/><path d="M10.8 12.2L19 4M15 8l3 3"/>',
  };
  function ico(name, cls) {
    const body = ICONS[name] || ICONS.info;
    return '<svg class="ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }

  // -------------------------------------------------------------------------
  // Состояние
  // -------------------------------------------------------------------------
  const STEPS = [
    {
      short: 'Диагностика',
      sub: 'OpenCode · Node.js · cloudflared',
      eyebrow: 'УСТАНОВКА · ШАГ 01 ИЗ 04',
      heading: 'Проверка окружения',
      desc: 'Убедимся, что на компьютере есть всё необходимое для работы моста. Недостающие утилиты можно установить в один клик — прогресс появится в терминале ниже.',
    },
    {
      short: 'Telegram-бот',
      sub: 'Токен и ваш ID',
      eyebrow: 'УСТАНОВКА · ШАГ 02 ИЗ 04',
      heading: 'Подключение Telegram-бота',
      desc: 'Создайте бота у @BotFather и узнайте свой числовой ID. Бот будет принимать команды только от вас — остальные пользователи игнорируются.',
    },
    {
      short: 'Режим связи',
      sub: 'Туннель или локальная сеть',
      eyebrow: 'УСТАНОВКА · ШАГ 03 ИЗ 04',
      heading: 'Как телефон подключится к ПК',
      desc: 'Авто-туннель работает из любой сети и не требует настройки. Локальный режим — только в вашей Wi-Fi сети или через Tailscale.',
    },
    {
      short: 'Установка и тест',
      sub: 'Запуск и проверка на телефоне',
      eyebrow: 'УСТАНОВКА · ШАГ 04 ИЗ 04',
      heading: 'Установка и проверка',
      desc: 'Мастер развернёт мост в ~/.config/opencode/tg-bridge, зарегистрирует плагин автозапуска, сгенерирует ключ доступа и запустит мост в фоне.',
    },
  ];

  const state = {
    token: '',
    mode: '', // 'wizard' | 'dashboard'
    step: 0,
    stepDir: 'forward',
    furthest: 0,
    overview: null,
    diagSignature: '',
    diagBusy: false,
    toolInstalling: null,
    polling: false,
    telegramInitialized: false,
    telegram: { token: '', userId: '', bot: null, verified: false, verifiedToken: '', verifiedUserId: '', verifying: false, error: '' },
    modeChoice: 'auto',
    port: 4097,
    installToSystem: true,
    desktopShortcut: true,
    installing: false,
    installError: '',
    installResultShown: false,
    systemBusy: '',
    systemMsg: null,
    allowDashboardUninstalled: false,
    uninstallRequested: false,
    testSending: false,
    testResult: null,
    bridgeBusy: false,
    headersSig: '',
    accessSig: '',
    qrSig: '',
    localSig: '',
    settingsDirty: false,
    settingsResult: null,
    dashTestSending: false,
    dashTestResult: null,
    terminalCollapsed: false,
    installerEvents: null,
    bridgeEvents: null,
    lastInstallerSeq: 0,
    lastBridgeSeq: 0,
    bridgeLogLines: [],
    followLog: true,
    pollTimer: null,
  };

  // -------------------------------------------------------------------------
  // API
  // -------------------------------------------------------------------------
  async function api(path, opts = {}) {
    const headers = Object.assign({ 'X-Installer-Token': state.token }, opts.headers || {});
    const init = { method: opts.method || 'GET', headers, cache: 'no-store' };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    let resp;
    try {
      resp = await fetch(path, init);
    } catch (e) {
      const err = new Error('Сервер мастера недоступен: ' + (e && e.message ? e.message : e));
      err.network = true;
      throw err;
    }
    const text = await resp.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { ok: false, error: text.slice(0, 300) };
    }
    if (!resp.ok || (data && data.ok === false)) {
      const err = new Error((data && data.error) || 'HTTP ' + resp.status);
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  // -------------------------------------------------------------------------
  // Тосты, модальные окна, буфер обмена
  // -------------------------------------------------------------------------
  function toast(message, kind = 'info') {
    const host = $('toastHost');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    const iconName = kind === 'ok' ? 'check' : kind === 'err' ? 'alert' : 'info';
    el.innerHTML = '<span class="toast-ico">' + ico(iconName) + '</span><span class="toast-text">' + esc(message) + '</span>';
    host.appendChild(el);
    while (host.childElementCount > 4) host.removeChild(host.firstElementChild);
    const ttl = kind === 'err' ? 5200 : 3200;
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 380);
    }, ttl);
  }

  function openModal(html) {
    const root = $('modalRoot');
    root.innerHTML = '<div class="modal-backdrop" data-modal-close="1"></div><div class="modal-card" role="document">' + html + '</div>';
    root.classList.remove('hidden');
  }
  function closeModal() {
    const root = $('modalRoot');
    root.classList.add('hidden');
    root.innerHTML = '';
  }

  async function copyToClipboard(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  async function handleCopyButton(btn) {
    const text = btn.getAttribute('data-copy') || '';
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (!ok) {
      toast('Не удалось скопировать в буфер обмена', 'err');
      return;
    }
    if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
    btn.classList.add('copied');
    const iconOnly = btn.classList.contains('copy-inline') || btn.classList.contains('copy-mini');
    btn.innerHTML = ico('check') + (iconOnly ? '' : '<span>Скопировано</span>');
    clearTimeout(Number(btn.dataset.copyTimer || 0));
    btn.dataset.copyTimer = String(
      setTimeout(() => {
        if (btn.dataset.origHtml) btn.innerHTML = btn.dataset.origHtml;
        btn.classList.remove('copied');
      }, 1600)
    );
    toast('Скопировано в буфер обмена', 'ok');
  }

  // -------------------------------------------------------------------------
  // Терминал и SSE
  // -------------------------------------------------------------------------
  function fmtClock(ts) {
    const d = new Date(Number(ts) || Date.now());
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  const SOURCE_LABELS = { installer: 'master', tools: 'tools', install: 'install', system: 'system' };

  function appendLogRow(container, entry, maxRows) {
    if (!container) return;
    const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 64;
    const row = document.createElement('div');
    row.className = 'log-line lvl-' + (entry.level || 'info');
    const src = entry.source && entry.source !== 'bridge' ? '<span class="log-src">' + esc(SOURCE_LABELS[entry.source] || entry.source) + '</span>' : '';
    row.innerHTML = '<span class="log-ts">' + fmtClock(entry.ts) + '</span>' + src + '<span class="log-text">' + esc(entry.line || '') + '</span>';
    container.appendChild(row);
    while (container.childElementCount > (maxRows || 320)) container.removeChild(container.firstElementChild);
    if (nearBottom || state.followLog) container.scrollTop = container.scrollHeight;
  }

  function handleInstallerEntry(entry) {
    if (!entry || typeof entry !== 'object') return;
    if (entry.seq != null) {
      if (entry.seq <= state.lastInstallerSeq) return;
      state.lastInstallerSeq = entry.seq;
    }
    if (entry.type === 'log') {
      appendLogRow($('terminalBody'), entry, 320);
      return;
    }
    if (entry.type === 'event') {
      if (entry.name === 'diagnostics-updated') {
        refreshDiagnostics().catch(() => {});
      } else if (entry.name === 'telegram-verified') {
        const d = entry.data || {};
        if (d.bot) {
          state.telegram.bot = d.bot;
          state.telegram.verified = true;
          state.telegram.verifiedToken = state.telegram.token.trim();
          state.telegram.verifiedUserId = String(d.allowedUserId || state.telegram.userId).trim();
        }
      } else if (entry.name === 'install-step') {
        const d = entry.data || {};
        if (state.overview && state.overview.install && Array.isArray(d.steps)) {
          state.overview.install.steps = d.steps;
        }
        if (state.mode === 'wizard' && state.step === 3) updateInstallChecklist();
      } else if (entry.name === 'install-done') {
        onInstallDone(entry.data || {}).catch(() => {});
      }
    }
  }

  function connectInstallerEvents() {
    if (state.installerEvents) return;
    try {
      const es = new EventSource('/api/events?channel=installer&t=' + encodeURIComponent(state.token));
      state.installerEvents = es;
      es.onopen = () => setTerminalBadge(true);
      es.onmessage = (ev) => {
        try {
          handleInstallerEntry(JSON.parse(ev.data));
        } catch {}
      };
      es.onerror = () => setTerminalBadge(false);
    } catch {}
  }

  function handleBridgeEntry(entry) {
    if (!entry || typeof entry !== 'object') return;
    if (entry.seq != null) {
      if (entry.seq <= state.lastBridgeSeq) return;
      state.lastBridgeSeq = entry.seq;
    }
    if (entry.type !== 'log') return;
    state.bridgeLogLines.push(entry);
    if (state.bridgeLogLines.length > 500) state.bridgeLogLines.splice(0, state.bridgeLogLines.length - 500);
    appendLogRow($('bridgeLogBody'), entry, 320);
    updateBridgeLogCount();
  }

  function connectBridgeEvents() {
    closeBridgeEvents();
    state.lastBridgeSeq = 0;
    state.bridgeLogLines = [];
    const body = $('bridgeLogBody');
    if (body) body.innerHTML = '';
    try {
      const es = new EventSource('/api/events?channel=bridge&t=' + encodeURIComponent(state.token));
      state.bridgeEvents = es;
      es.onopen = () => setBridgeLogBadge(true);
      es.onmessage = (ev) => {
        try {
          handleBridgeEntry(JSON.parse(ev.data));
        } catch {}
      };
      es.onerror = () => setBridgeLogBadge(false);
    } catch {}
  }

  function closeBridgeEvents() {
    if (state.bridgeEvents) {
      try {
        state.bridgeEvents.close();
      } catch {}
      state.bridgeEvents = null;
    }
  }

  function setTerminalBadge(online) {
    const b = $('terminalBadge');
    if (!b) return;
    b.textContent = online ? 'LIVE' : 'RECONNECT';
    b.className = 'badge mono ' + (online ? 'badge-run' : 'badge-warn');
  }
  function setBridgeLogBadge(online) {
    const b = $('bridgeLogBadge');
    if (!b) return;
    b.textContent = online ? 'LIVE' : 'RECONNECT';
    b.className = 'badge mono ' + (online ? 'badge-run' : 'badge-warn');
  }
  function updateBridgeLogCount() {
    const el = $('bridgeLogCount');
    if (el) el.textContent = state.bridgeLogLines.length + ' строк';
  }

  // -------------------------------------------------------------------------
  // Сводка / опрос
  // -------------------------------------------------------------------------
  async function refreshOverview({ fresh = false } = {}) {
    const ov = await api('/api/overview' + (fresh ? '?fresh=1' : ''));
    state.overview = ov;
    return ov;
  }

  async function refreshDiagnostics() {
    const res = await api('/api/diagnostics');
    if (state.overview) state.overview.diagnostics = res.items || [];
    if (state.mode === 'wizard') {
      if (state.step === 0) renderDiagCards();
      updateSidebarStatuses();
      updateDiagCallout();
    }
    return res.items || [];
  }

  function onOverview(ov) {
    const prev = state.overview;
    state.overview = ov;
    if (state.mode === 'dashboard') {
      if (!ov.installed && !state.allowDashboardUninstalled) {
        enterWizard(0);
        return;
      }
      updateDashboard(ov);
      return;
    }
    if (state.mode === 'wizard') applyWizardLive(ov, prev);
  }

  async function pollOverview() {
    if (document.hidden || state.polling || !state.token) return;
    state.polling = true;
    try {
      const ov = await api('/api/overview');
      onOverview(ov);
    } catch (e) {
      if (e && e.status === 401) showFatal('Сессия мастера устарела. Перезапустите Start-Installer.bat.');
    } finally {
      state.polling = false;
    }
  }

  // -------------------------------------------------------------------------
  // Sidebar: мастер
  // -------------------------------------------------------------------------
  function stepAllowed(i) {
    if (state.installing) return false;
    if (i === state.step) return false;
    if (i <= state.furthest) return true;
    return false;
  }

  function diagById(ov, id) {
    return ((ov && ov.diagnostics) || []).find((d) => d.id === id) || null;
  }

  function renderSidebarWizard() {
    const ov = state.overview;
    let html = '<div class="side-label mono">Мастер установки</div><nav class="stepper" aria-label="Шаги установки">';
    STEPS.forEach((s, i) => {
      const active = i === state.step;
      const visited = state.furthest > i;
      const done = visited && !active;
      const allowed = stepAllowed(i);
      html +=
        '<button class="step-item' + (active ? ' active' : '') + (done ? ' done' : '') + '" type="button" data-step="' + i + '"' + (allowed ? '' : ' disabled') + '>' +
        '<span class="step-rail"><span class="step-node mono">' + (done ? ico('check') : '0' + (i + 1)) + '</span>' + (i < STEPS.length - 1 ? '<span class="step-connector"></span>' : '') + '</span>' +
        '<span class="step-text"><span class="step-title">' + esc(s.short) + '</span><span class="step-sub">' + esc(s.sub) + '</span></span>' +
        '</button>';
    });
    html += '</nav>';
    html +=
      '<div class="side-card">' +
      '<div class="side-card-label mono">Каталог установки</div>' +
      '<div class="side-card-path mono">~/.config/opencode/<wbr>tg-bridge</div>' +
      '<div class="side-card-note">Плагин автозапуска<br><span class="mono">plugins/tg-autostart.ts</span></div>' +
      '</div>';
    $('sidebarBody').innerHTML = html;

    const mini = (id, label) => {
      const d = diagById(ov, id);
      const st = d ? (d.ok ? 'ok' : 'miss') : 'idle';
      const val = d ? (d.ok ? (id === 'node' ? d.version || 'OK' : id === 'cloudflared' ? d.version || 'OK' : d.connected ? 'v' + d.version : 'каталог') : 'нет') : '…';
      return (
        '<div class="side-mini" data-side-diag="' + id + '">' +
        '<span class="status-dot ' + st + '"></span><span class="side-mini-label">' + esc(label) + '</span>' +
        '<span class="side-mini-val mono" data-side-diag-val="' + id + '">' + esc(val) + '</span></div>'
      );
    };
    let foot =
      '<div class="side-label mono">Компоненты</div>' +
      '<div class="side-mini-list">' + mini('opencode', 'OpenCode') + mini('node', 'Node.js') + mini('cloudflared', 'cloudflared') + '</div>';
    if (ov && ov.installed) {
      foot += '<button class="btn btn-secondary btn-sm btn-block" type="button" data-side-dash="1">' + ico('terminal') + '<span>Панель управления</span></button>';
    }
    foot += '<div class="side-foot-note mono">127.0.0.1 · локальный режим</div>';
    $('sidebarFoot').innerHTML = foot;
  }

  function updateSidebarStatuses() {
    const ov = state.overview;
    ['opencode', 'node', 'cloudflared'].forEach((id) => {
      const row = document.querySelector('[data-side-diag="' + id + '"]');
      if (!row) return;
      const d = diagById(ov, id);
      const dot = row.querySelector('.status-dot');
      const val = row.querySelector('[data-side-diag-val="' + id + '"]');
      let cls = 'idle';
      let text = '…';
      if (state.toolInstalling === id) {
        cls = 'run';
        text = 'установка…';
      } else if (d) {
        cls = d.ok ? 'ok' : 'miss';
        text = d.ok ? (id === 'node' ? d.version || 'OK' : id === 'cloudflared' ? d.version || 'OK' : d.connected ? 'v' + d.version : 'каталог') : 'нет';
      }
      if (dot) dot.className = 'status-dot ' + cls;
      if (val) val.textContent = text;
    });
  }

  // -------------------------------------------------------------------------
  // Sidebar: панель управления
  // -------------------------------------------------------------------------
  function renderSidebarDashboard(ov) {
    const nav = [
      { id: 'dashOverview', label: 'Обзор', icon: 'cpu' },
      { id: 'dashAccess', label: 'Доступ с телефона', icon: 'globe' },
      { id: 'dashSettings', label: 'Настройки Telegram', icon: 'settings' },
      { id: 'dashSystem', label: 'Система и ярлыки', icon: 'home' },
      { id: 'dashLogCard', label: 'Журнал bridge.log', icon: 'log' },
      { id: 'dashDanger', label: 'Удаление', icon: 'trash' },
    ];
    let html = '<div class="side-label mono">Состояние системы</div><div class="side-mini-list side-status-list">';
    html +=
      '<div class="side-mini" data-side-status="opencode"><span class="status-dot idle"></span><span class="side-mini-label">OpenCode API</span><span class="side-mini-val mono">…</span></div>' +
      '<div class="side-mini" data-side-status="telegram"><span class="status-dot idle"></span><span class="side-mini-label">Telegram Bot</span><span class="side-mini-val mono">…</span></div>' +
      '<div class="side-mini" data-side-status="tunnel"><span class="status-dot idle"></span><span class="side-mini-label" data-side-tunnel-label>Туннель</span><span class="side-mini-val mono">…</span></div>' +
      '<div class="side-mini" data-side-status="bridge"><span class="status-dot idle"></span><span class="side-mini-label">Мост</span><span class="side-mini-val mono">…</span></div>';
    html += '</div><div class="side-label mono">Разделы</div><nav class="side-nav">';
    nav.forEach((n, i) => {
      html +=
        '<button class="side-nav-item' + (i === 0 ? ' active' : '') + '" type="button" data-side-nav="' + n.id + '">' +
        ico(n.icon) + '<span>' + esc(n.label) + '</span>' + ico('chevron', 'nav-arrow') + '</button>';
    });
    html += '</nav>';
    html +=
      '<div class="side-card">' +
      '<div class="side-card-label mono">Установлено в</div>' +
      '<div class="side-card-path mono">' + esc(ov ? ov.paths.bridgeDir : '~/.config/opencode/tg-bridge') + '</div>' +
      '</div>';
    $('sidebarBody').innerHTML = html;
    $('sidebarFoot').innerHTML =
      '<button class="btn btn-secondary btn-sm btn-block" type="button" data-side-wizard="1">' + ico('refresh') + '<span>Мастер установки</span></button>' +
      '<div class="side-foot-note mono">127.0.0.1 · локальный режим</div>';
  }

  function updateSidebarDashboard(ov) {
    const set = (key, cls, val, label) => {
      const row = document.querySelector('[data-side-status="' + key + '"]');
      if (!row) return;
      const dot = row.querySelector('.status-dot');
      const v = row.querySelector('.side-mini-val');
      if (dot) dot.className = 'status-dot ' + cls;
      if (v) v.textContent = val;
      if (label) {
        const l = row.querySelector('.side-mini-label');
        if (l) l.textContent = label;
      }
    };
    const oc = ov.opencode || {};
    set('opencode', oc.connected ? 'ok' : 'err', oc.connected ? 'online' : 'offline');
    const tg = ov.telegram || {};
    set('telegram', tg.ok ? 'ok' : tg.configured ? 'err' : 'idle', tg.ok && tg.bot ? '@' + (tg.bot.username || 'bot') : tg.configured ? 'offline' : 'не задан');
    const tun = ov.tunnel || {};
    const modeLocal = tun.mode === 'local';
    const tunCls = tun.status === 'active' ? 'ok' : tun.status === 'error' ? 'err' : ov.bridge.running ? 'run' : 'idle';
    const tunVal = tunCls === 'ok' ? 'active' : tunCls === 'run' ? 'starting' : tunCls === 'err' ? 'error' : 'off';
    set('tunnel', tunCls, tunVal, modeLocal ? 'Локальная сеть' : 'HTTPS-туннель');
    set('bridge', ov.bridge.running ? 'ok' : 'idle', ov.bridge.running ? 'PID ' + (ov.bridge.pid || '?') : 'остановлен');
  }

  // -------------------------------------------------------------------------
  // Заголовок и футер мастера
  // -------------------------------------------------------------------------
  function setWizardHeader() {
    const s = STEPS[state.step];
    $('headEyebrow').textContent = s.eyebrow;
    $('headTitle').textContent = s.heading;
    $('headSubtitle').textContent = s.desc;
    if (state.step === 0) {
      $('headActions').innerHTML =
        '<button class="btn btn-secondary btn-sm" type="button" id="headRefreshBtn"' + (state.diagBusy || state.toolInstalling ? ' disabled' : '') + '>' +
        (state.diagBusy ? '<span class="spinner"></span><span>Проверка…</span>' : ico('refresh') + '<span>Проверить снова</span>') +
        '</button>';
    } else {
      $('headActions').innerHTML = '';
    }
  }

  function footerPrimary(label, action, opts = {}) {
    const icon = opts.icon ? ico(opts.icon) : '';
    const spin = opts.loading ? '<span class="spinner"></span>' : icon;
    return (
      '<button class="btn btn-primary" type="button" data-footer-action="' + action + '"' + (opts.disabled ? ' disabled' : '') + '>' +
      spin + '<span>' + esc(label) + '</span>' + (opts.arrow && !opts.loading ? ico('arrowRight') : '') + '</button>'
    );
  }

  function renderFooterWizard() {
    const bar = $('footerBar');
    if (state.mode !== 'wizard') {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    const step = state.step;
    const ov = state.overview;
    let info = '';
    let buttons = '';
    const back =
      step > 0 && !(step === 3 && ov && ov.installed)
        ? '<button class="btn btn-ghost" type="button" data-footer-action="back"' + (state.installing ? ' disabled' : '') + '>' + ico('arrowLeft') + '<span>Назад</span></button>'
        : '';
    if (step === 0) {
      const main = ['opencode', 'node', 'cloudflared'].map((id) => diagById(ov, id));
      const missing = main.filter((d) => d && !d.ok).map((d) => d.label);
      info = state.toolInstalling
        ? 'Устанавливаем ' + (diagById(ov, state.toolInstalling) || {}).label + '…'
        : missing.length
          ? 'Не найдено: ' + missing.join(', ') + ' — можно установить в 1 клик'
          : 'Все ключевые компоненты готовы';
      buttons = footerPrimary('Далее', 'next', { arrow: true, disabled: Boolean(state.toolInstalling) });
    } else if (step === 1) {
      info = state.telegram.verified
        ? 'Бот @' + ((state.telegram.bot && state.telegram.bot.username) || 'bot') + ' привязан · можно продолжать'
        : 'Введите токен и ID, затем нажмите «Проверить и привязать»';
      buttons = back + footerPrimary('Далее', 'next', { arrow: true, disabled: !state.telegram.verified || state.telegram.verifying });
    } else if (step === 2) {
      info = 'Выбрано: ' + modeLabel(state.modeChoice);
      buttons = back + footerPrimary('Далее', 'next', { arrow: true });
    } else if (step === 3) {
      if (state.installing || (ov && ov.install && ov.install.active)) {
        info = 'Идёт установка — логи и прогресс обновляются в реальном времени';
        buttons = footerPrimary('Установка…', 'install', { loading: true, disabled: true });
      } else if (ov && ov.installed) {
        info = 'Мост установлен и работает · порт ' + (ov.bridge.port || 4097);
        buttons = footerPrimary('Открыть панель управления', 'dashboard', { icon: 'terminal', arrow: true });
      } else if (state.installError || (ov && ov.install && ov.install.lastError)) {
        info = 'Установка не завершена — проверьте терминал';
        buttons =
          '<button class="btn btn-ghost" type="button" data-footer-action="back">' + ico('arrowLeft') + '<span>Назад</span></button>' +
          footerPrimary('Повторить установку', 'install', { icon: 'download' });
      } else {
        info = 'Файлы, зависимости, плагин и запуск — автоматически';
        buttons = back + footerPrimary('Установить и запустить', 'install', { icon: 'play' });
      }
    }
    bar.innerHTML = '<div class="footer-info">' + esc(info) + '</div><div class="footer-actions">' + buttons + '</div>';
  }

  // -------------------------------------------------------------------------
  // Шаг 1: Диагностика
  // -------------------------------------------------------------------------
  function diagIcon(id) {
    if (id === 'opencode') return ico('opencode');
    if (id === 'node') return ico('node');
    if (id === 'cloudflared') return ico('cloud');
    if (id === 'npm') return ico('folder');
    if (id === 'winget') return ico('download');
    return ico('globe');
  }

  function renderStepDiagnostics() {
    $('viewRoot').innerHTML =
      '<section class="step-panel from-' + state.stepDir + '">' +
      '<div class="diag-list" id="diagList"></div>' +
      '<div class="diag-mini-grid" id="diagMini"></div>' +
      '<div class="callout" id="diagCallout"></div>' +
      '</section>';
    renderDiagCards();
  }

  function diagCardHtml(d) {
    const installing = state.toolInstalling === d.id;
    const checking = state.diagBusy;
    let statusCls = d.ok ? 'ok' : 'miss';
    let badgeText = d.ok ? 'ГОТОВО' : 'НЕ НАЙДЕНО';
    let badgeCls = d.ok ? 'badge-ok' : 'badge-err';
    if (installing) {
      statusCls = 'run';
      badgeText = 'УСТАНОВКА…';
      badgeCls = 'badge-run';
    } else if (checking) {
      statusCls = 'run';
      badgeText = 'ПРОВЕРКА…';
      badgeCls = 'badge-run';
    }
    const badge =
      '<span class="badge mono ' + badgeCls + '">' +
      (installing || checking ? '<span class="spinner sm"></span>' : '<span class="dot"></span>') +
      badgeText + '</span>';
    let action = '';
    if (installing) {
      action = '<button class="btn btn-primary btn-sm" type="button" disabled><span class="spinner"></span><span>Установка…</span></button>';
    } else if (!d.ok && d.action) {
      action =
        '<button class="btn btn-primary btn-sm" type="button" data-install-tool="' + esc(d.action) + '"' + (state.toolInstalling || state.diagBusy ? ' disabled' : '') + '>' +
        ico('download') + '<span>' + esc(d.actionLabel || 'Установить в 1 клик') + '</span></button>';
    } else if (d.ok) {
      action = '<span class="diag-ok-mark">' + ico('check') + '</span>';
    }
    const extra = d.id === 'opencode' && d.ok && d.connected === false ? '<span class="diag-extra">запустите OpenCode, чтобы мост подключился к нему</span>' : '';
    return (
      '<article class="diag-card' + (d.ok ? '' : ' missing') + (installing ? ' installing' : '') + '" data-diag-card="' + esc(d.id) + '">' +
      '<div class="diag-icon ' + statusCls + '">' + diagIcon(d.id) + '</div>' +
      '<div class="diag-main">' +
      '<div class="diag-title-row"><span class="diag-title">' + esc(d.label) + '</span>' + badge + '</div>' +
      '<div class="diag-detail">' + esc(d.detail || '') + '</div>' +
      (d.path ? '<div class="diag-path mono">' + esc(d.path) + '</div>' : '') +
      extra +
      '</div>' +
      '<div class="diag-action">' + action + '</div>' +
      '</article>'
    );
  }

  function renderDiagCards() {
    const ov = state.overview;
    const list = $('diagList');
    if (!list) return;
    const diag = (ov && ov.diagnostics) || [];
    const main = ['opencode', 'node', 'cloudflared'].map((id) => diag.find((d) => d.id === id)).filter(Boolean);
    if (!main.length) {
      list.innerHTML =
        '<div class="diag-card skeleton-card"><span class="sk sk-ico"></span><div class="diag-main"><span class="sk sk-line w40"></span><span class="sk sk-line w70"></span></div></div>'.repeat(3);
    } else {
      list.innerHTML = main.map(diagCardHtml).join('');
    }
    const mini = ['npm', 'winget', 'browser'].map((id) => diag.find((d) => d.id === id)).filter(Boolean);
    const miniHost = $('diagMini');
    if (miniHost) {
      miniHost.innerHTML = mini
        .map((d) => {
          const installing = state.toolInstalling === d.id;
          return (
            '<div class="diag-mini' + (d.ok ? '' : ' warn') + '">' +
            '<span class="status-dot ' + (installing ? 'run' : d.ok ? 'ok' : 'warn') + '"></span>' +
            '<div class="diag-mini-text"><div class="diag-mini-title">' + esc(d.label) + '</div><div class="diag-mini-detail mono">' + esc(d.detail || '') + '</div></div>' +
            '</div>'
          );
        })
        .join('');
    }
    updateDiagCallout();
  }

  function updateDiagCallout() {
    const el = $('diagCallout');
    if (!el || !state.overview) return;
    const oc = diagById(state.overview, 'opencode');
    const cf = diagById(state.overview, 'cloudflared');
    const missing = ['opencode', 'node', 'cloudflared'].map((id) => diagById(state.overview, id)).filter((d) => d && !d.ok);
    let text;
    let kind = 'info';
    if (state.toolInstalling) {
      text = 'Устанавливаем компонент… Подробный вывод — в терминале ниже.';
      kind = 'info';
    } else if (missing.length) {
      text = 'Не найдено: ' + missing.map((d) => d.label).join(', ') + '. Нажмите «Установить в 1 клик» — мастер всё сделает сам.';
      kind = 'warn';
    } else if (oc && oc.ok && !oc.connected) {
      text = 'OpenCode установлен, но его сервер сейчас не запущен. Это не помешает установке — запустите OpenCode, и мост подключится автоматически.';
      kind = 'info';
    } else if (cf && !cf.ok) {
      text = 'cloudflared не найден — для авто-туннеля будет использован резервный SSH Pinggy (нужен ssh из Windows).';
      kind = 'warn';
    } else {
      text = 'Всё готово: OpenCode, Node.js и cloudflared найдены. Можно переходить к подключению Telegram-бота.';
      kind = 'ok';
    }
    el.className = 'callout ' + kind;
    el.innerHTML = '<span class="callout-ico">' + ico(kind === 'ok' ? 'check' : kind === 'warn' ? 'alert' : 'info') + '</span><span>' + esc(text) + '</span>';
  }

  async function installTool(tool) {
    if (state.toolInstalling) return;
    const label = tool === 'cloudflared' ? 'cloudflared' : tool === 'opencode' ? 'OpenCode CLI' : 'Node.js LTS';
    state.toolInstalling = tool;
    renderDiagCards();
    updateSidebarStatuses();
    setWizardHeader();
    renderFooterWizard();
    toast('Устанавливаем ' + label + '…', 'info');
    try {
      await api('/api/tools/install', { method: 'POST', body: { tool } });
      toast(label + ' установлен', 'ok');
    } catch (e) {
      toast('Ошибка установки: ' + e.message, 'err');
    } finally {
      state.toolInstalling = null;
      try {
        await refreshDiagnostics();
        await refreshOverview({ fresh: true });
      } catch {}
      if (state.step === 0) renderDiagCards();
      updateSidebarStatuses();
      setWizardHeader();
      renderFooterWizard();
    }
  }

  // -------------------------------------------------------------------------
  // Шаг 2: Telegram-бот
  // -------------------------------------------------------------------------
  function botInitial(bot) {
    const s = String((bot && (bot.first_name || bot.username)) || 'B').trim();
    return (s.charAt(0) || 'B').toUpperCase();
  }

  function renderStepTelegram() {
    if (!state.telegramInitialized) {
      const wiz = (state.overview && state.overview.wizard) || {};
      state.telegram.token = wiz.token || '';
      state.telegram.userId = wiz.allowedUserId || '';
      state.telegram.bot = wiz.bot || null;
      state.telegram.verified = Boolean(wiz.verifiedAt && wiz.bot && wiz.token && wiz.allowedUserId);
      state.telegram.verifiedToken = state.telegram.verified ? wiz.token || '' : '';
      state.telegram.verifiedUserId = state.telegram.verified ? String(wiz.allowedUserId || '') : '';
      state.telegramInitialized = true;
    }
    $('viewRoot').innerHTML =
      '<section class="step-panel from-' + state.stepDir + '">' +
      '<div class="step2-grid">' +
      '  <div class="card guide-card">' +
      '    <div class="card-head"><div><div class="section-title">Как получить данные</div><div class="section-desc">Два коротких шага в Telegram</div></div><span class="badge badge-accent mono">~1 МИНУТА</span></div>' +
      '    <div class="guide-steps">' +
      '      <div class="guide-step">' +
      '        <div class="guide-num mono">01</div>' +
      '        <div class="guide-body">' +
      '          <div class="guide-title">Создайте бота в <span class="accent-text">@BotFather</span></div>' +
      '          <p class="guide-text">Отправьте команду <code class="inline mono">/newbot</code>, задайте имя и username (заканчивается на <span class="mono">bot</span>).</p>' +
      '          <div class="code-row"><code class="mono">/newbot</code><button class="copy-inline" type="button" data-copy="/newbot" title="Скопировать команду" aria-label="Скопировать /newbot">' + ico('copy') + '</button></div>' +
      '          <a class="btn btn-secondary btn-sm guide-link" href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer">' + ico('send') + '<span>Открыть @BotFather</span>' + ico('external') + '</a>' +
      '          <p class="guide-note">BotFather пришлёт токен вида <span class="mono">123456789:AAH…</span> — скопируйте его целиком.</p>' +
      '        </div>' +
      '      </div>' +
      '      <div class="guide-step">' +
      '        <div class="guide-num mono">02</div>' +
      '        <div class="guide-body">' +
      '          <div class="guide-title">Узнайте свой ID в <span class="accent-text">@userinfobot</span></div>' +
      '          <p class="guide-text">Нажмите <b>Start</b> — бот пришлёт ваш числовой ID. Это значение <span class="mono">ALLOWED_USER_ID</span>.</p>' +
      '          <a class="btn btn-secondary btn-sm guide-link" href="https://t.me/userinfobot" target="_blank" rel="noopener noreferrer">' + ico('send') + '<span>Открыть @userinfobot</span>' + ico('external') + '</a>' +
      '          <p class="guide-note">ID состоит только из цифр, например <span class="mono">123456789</span>.</p>' +
      '        </div>' +
      '      </div>' +
      '    </div>' +
      '    <div class="guide-security">' + ico('shield') + '<span>Бот отвечает только владельцу с этим ID — остальные сообщения игнорируются.</span></div>' +
      '  </div>' +
      '  <div class="card form-card">' +
      '    <div class="card-head"><div><div class="section-title">Реквизиты бота</div><div class="section-desc">Проверим токен реальным запросом <span class="mono">getMe</span></div></div></div>' +
      '    <div class="field">' +
      '      <label class="field-label mono" for="tgToken">TELEGRAM_BOT_TOKEN</label>' +
      '      <div class="input-wrap">' +
      '        <input id="tgToken" class="input mono" type="password" value="' + esc(state.telegram.token) + '" placeholder="123456789:AAH…" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">' +
      '        <button id="tgTokenEye" class="eye-btn" type="button" aria-label="Показать токен">' + ico('eye') + '</button>' +
      '      </div>' +
      '    </div>' +
      '    <div class="field">' +
      '      <label class="field-label mono" for="tgUserId">ALLOWED_USER_ID</label>' +
      '      <div class="input-wrap">' +
      '        <input id="tgUserId" class="input mono" type="text" inputmode="numeric" value="' + esc(state.telegram.userId) + '" placeholder="123456789" autocomplete="off" spellcheck="false">' +
      '      </div>' +
      '      <div class="field-hint">Числовой Telegram ID владельца бота (узнать у @userinfobot)</div>' +
      '    </div>' +
      '    <div id="tgError" class="form-error hidden"></div>' +
      '    <button id="verifyBotBtn" class="btn btn-primary btn-block" type="button">' + ico('shield') + '<span>Проверить и привязать</span></button>' +
      '    <div id="botCard" class="bot-card hidden"></div>' +
      '    <div class="form-note">' + ico('lock') + '<span>Токен сохраняется локально в <span class="mono">~/.config/opencode/tg-bridge/.env</span> и никуда не отправляется, кроме api.telegram.org.</span></div>' +
      '  </div>' +
      '</div>' +
      '</section>';
    updateTelegramUi();
  }

  function updateTelegramUi() {
    const tg = state.telegram;
    const errEl = $('tgError');
    const btn = $('verifyBotBtn');
    const card = $('botCard');
    if (errEl) {
      if (tg.error) {
        errEl.textContent = tg.error;
        errEl.classList.remove('hidden');
      } else {
        errEl.classList.add('hidden');
        errEl.textContent = '';
      }
    }
    if (btn) {
      btn.disabled = tg.verifying;
      btn.innerHTML = tg.verifying ? '<span class="spinner"></span><span>Проверяем через getMe…</span>' : ico('shield') + '<span>Проверить и привязать</span>';
    }
    if (!card) return;
    if (!tg.bot || (!tg.verified && !tg.verifiedToken)) {
      card.classList.add('hidden');
      card.innerHTML = '';
      return;
    }
    const bot = tg.bot;
    const stale = !tg.verified;
    card.classList.remove('hidden');
    card.classList.toggle('stale', stale);
    card.innerHTML =
      '<div class="bot-avatar verified mono">' + esc(botInitial(bot)) +
      '<span class="bot-avatar-check' + (stale ? ' stale' : '') + '">' + ico(stale ? 'refresh' : 'check') + '</span></div>' +
      '<div class="bot-main">' +
      '  <div class="bot-name-row"><span class="bot-name">' + esc(bot.first_name || 'Бот') + '</span>' +
      (bot.username ? '<span class="bot-username mono">@' + esc(bot.username) + '</span>' : '') + '</div>' +
      '  <div class="bot-status mono ' + (stale ? 'stale' : 'ok') + '">' + ico(stale ? 'refresh' : 'check') + '<span>' + (stale ? 'данные изменены — проверьте снова' : 'подключён · getMe OK') + '</span></div>' +
      '  <div class="bot-meta mono">ID ' + esc(bot.id) + ' · ALLOWED_USER_ID ' + esc(tg.userId || tg.verifiedUserId || '—') + '</div>' +
      '</div>';
  }

  async function verifyTelegram() {
    const tg = state.telegram;
    if (tg.verifying) return;
    const token = String(tg.token || '').trim();
    const userId = String(tg.userId || '').trim();
    tg.error = '';
    if (!token) {
      tg.error = 'Вставьте токен бота из @BotFather';
      updateTelegramUi();
      return;
    }
    if (!/^\d{1,15}$/.test(userId)) {
      tg.error = 'ALLOWED_USER_ID должен состоять только из цифр';
      updateTelegramUi();
      return;
    }
    tg.verifying = true;
    updateTelegramUi();
    renderFooterWizard();
    try {
      const res = await api('/api/telegram/verify', { method: 'POST', body: { token, allowedUserId: userId } });
      tg.bot = res.bot;
      tg.verified = true;
      tg.verifiedToken = token;
      tg.verifiedUserId = userId;
      tg.error = '';
      state.furthest = Math.max(state.furthest, 2);
      if (state.overview) {
        state.overview.wizard = Object.assign({}, state.overview.wizard, { bot: res.bot, token, allowedUserId: userId, verifiedAt: Date.now() });
      }
      toast('Бот @' + (res.bot.username || res.bot.id) + ' подключён', 'ok');
    } catch (e) {
      tg.error = e.message;
      tg.verified = false;
      toast('Проверка не пройдена: ' + e.message, 'err');
    } finally {
      tg.verifying = false;
      updateTelegramUi();
      renderFooterWizard();
      renderSidebarWizard();
    }
  }

  // -------------------------------------------------------------------------
  // Шаг 3: Режим связи
  // -------------------------------------------------------------------------
  function modeLabel(mode) {
    return mode === 'local' ? 'Локальная сеть / Tailscale' : 'Авто-туннель HTTPS (Cloudflare / Pinggy)';
  }

  function localIpInfo(ov) {
    const ips = (ov && ov.tunnel && ov.tunnel.localIps) || [];
    const primary = (ov && ov.wizard && ov.wizard.localIp) || (ips[0] && ips[0].address) || '';
    const tail = ips.filter((x) => x.kind === 'tailscale').map((x) => x.address);
    return { ips, primary, tail };
  }

  function compareRow(label, a, b, aOk, bOk) {
    const cell = (text, ok) => '<div class="compare-cell"><span class="compare-ico ' + (ok === true ? 'ok' : ok === false ? 'muted' : '') + '">' + ico(ok === true ? 'check' : 'x') + '</span><span>' + text + '</span></div>';
    return '<div class="compare-label">' + esc(label) + '</div>' + cell(a, aOk) + cell(b, bOk);
  }

  function renderStepMode() {
    const ov = state.overview;
    const { primary, tail } = localIpInfo(ov);
    const cf = diagById(ov, 'cloudflared');
    const mode = state.modeChoice;
    const cfNote = cf && cf.ok ? 'cloudflared ' + esc(cf.version || '') + ' найден — туннель поднимется автоматически.' : 'cloudflared не найден — будет использован резервный SSH Pinggy (нужен ssh из Windows).';
    const localNote = primary
      ? 'Локальный IP: <span class="mono accent-text">' + esc(primary) + '</span> · мост будет слушать <span class="mono">0.0.0.0</span>' + (tail.length ? ' · Tailscale: <span class="mono">' + esc(tail.join(', ')) + '</span>' : '')
      : 'Локальный IP не определён — проверьте подключение к сети.';
    $('viewRoot').innerHTML =
      '<section class="step-panel from-' + state.stepDir + '">' +
      '<div class="mode-grid">' +
      '  <button class="mode-card' + (mode === 'auto' ? ' selected' : '') + '" type="button" data-mode-choice="auto" aria-pressed="' + (mode === 'auto') + '">' +
      '    <div class="mode-top"><span class="mode-icon">' + ico('globe') + '</span><span class="mode-radio">' + (mode === 'auto' ? ico('check') : '') + '</span></div>' +
      '    <div class="mode-title-row"><span class="mode-title">Авто-туннель HTTPS</span><span class="badge badge-accent mono">РЕКОМЕНДУЕТСЯ</span></div>' +
      '    <div class="mode-tags mono">CLOUDFLARED → PINGGY</div>' +
      '    <p class="mode-desc">Мост сам поднимает защищённый HTTPS-адрес и обновляет кнопку Web App в Telegram. Работает из любой сети — Wi-Fi, LTE, без VPN на телефоне.</p>' +
      '    <ul class="mode-features">' +
      '      <li>' + ico('check') + '<span>Доступ с мобильного интернета и из любой сети</span></li>' +
      '      <li>' + ico('check') + '<span>Telegram Mini App и Safari на iPhone «из коробки»</span></li>' +
      '      <li>' + ico('check') + '<span>Не нужно настраивать роутер и пробрасывать порты</span></li>' +
      '    </ul>' +
      '    <div class="mode-note" id="autoCfNote">' + ico('info') + '<span>' + cfNote + '</span></div>' +
      '  </button>' +
      '  <button class="mode-card' + (mode === 'local' ? ' selected' : '') + '" type="button" data-mode-choice="local" aria-pressed="' + (mode === 'local') + '">' +
      '    <div class="mode-top"><span class="mode-icon">' + ico('home') + '</span><span class="mode-radio">' + (mode === 'local' ? ico('check') : '') + '</span></div>' +
      '    <div class="mode-title-row"><span class="mode-title">Локальная сеть / Tailscale</span><span class="badge badge-muted mono">LAN · TAILSCALE</span></div>' +
      '    <div class="mode-tags mono">ПРЯМОЕ ПОДКЛЮЧЕНИЕ</div>' +
      '    <p class="mode-desc">Без внешних сервисов: телефон и компьютер в одной Wi-Fi сети или в вашем Tailscale. Автотуннель отключается.</p>' +
      '    <ul class="mode-features">' +
      '      <li>' + ico('check') + '<span>Полная приватность — трафик не выходит наружу</span></li>' +
      '      <li>' + ico('check') + '<span>Подходит для доверенной домашней сети</span></li>' +
      '      <li class="minus">' + ico('x') + '<span>Telegram Mini App требует HTTPS — используйте Safari или Tailscale Serve</span></li>' +
      '    </ul>' +
      '    <div class="mode-note" id="localIpHint">' + ico('wifi') + '<span>' + localNote + '</span></div>' +
      '  </button>' +
      '</div>' +
      '<div class="card compare-card">' +
      '  <div class="compare-grid">' +
      '    <div class="compare-label compare-head">Сравнение</div><div class="compare-head">Авто-туннель</div><div class="compare-head">Локальная сеть</div>' +
      compareRow('Доступ из любой сети', 'Да, с любого интернета', 'Только своя Wi-Fi сеть / Tailscale', true, false) +
      compareRow('Настройка', '0 действий — всё автоматически', 'Wi-Fi или установленный Tailscale', true, false) +
      compareRow('Приватность', 'Трафик идёт через Cloudflare', 'Напрямую между устройствами', false, true) +
      compareRow('Telegram Mini App', 'Работает (HTTPS)', 'Safari или Tailscale Serve', true, false) +
      '  </div>' +
      '</div>' +
      '<div class="callout info">' + ico('info') + '<span>Режим можно изменить позже в панели управления или заново запустив мастер.</span></div>' +
      '</section>';
  }

  async function selectMode(m) {
    if (state.modeChoice === m) return;
    state.modeChoice = m;
    if (state.overview) state.overview.wizard.mode = m;
    document.querySelectorAll('[data-mode-choice]').forEach((el) => {
      const on = el.getAttribute('data-mode-choice') === m;
      el.classList.toggle('selected', on);
      el.setAttribute('aria-pressed', String(on));
      const radio = el.querySelector('.mode-radio');
      if (radio) radio.innerHTML = on ? ico('check') : '';
    });
    renderFooterWizard();
    try {
      const res = await api('/api/mode', { method: 'POST', body: { mode: m } });
      if (state.overview && res.localIps) {
        state.overview.tunnel.localIps = res.localIps;
      }
    } catch (e) {
      toast('Не удалось сохранить режим: ' + e.message, 'err');
    }
  }

  // -------------------------------------------------------------------------
  // Шаг 4: Установка и тест
  // -------------------------------------------------------------------------
  function initialStepsClient() {
    const steps = [
      { id: 'files', title: 'Развёртывание файлов', status: 'pending', detail: '' },
      { id: 'deps', title: 'Зависимости Node.js', status: 'pending', detail: '' },
      { id: 'plugin', title: 'Плагин автозапуска', status: 'pending', detail: '' },
      { id: 'key', title: 'Ключ доступа и .env', status: 'pending', detail: '' },
    ];
    if (state.installToSystem || state.desktopShortcut) {
      steps.push({ id: 'system', title: 'Панель управления и ярлыки', status: 'pending', detail: '' });
    }
    steps.push({ id: 'bridge', title: 'Запуск моста', status: 'pending', detail: '' });
    return steps;
  }

  function iconForStepStatus(status) {
    if (status === 'done') return '<span class="check-ico done">' + ico('check') + '</span>';
    if (status === 'run') return '<span class="check-ico run"><span class="spinner"></span></span>';
    if (status === 'error') return '<span class="check-ico error">' + ico('x') + '</span>';
    return '<span class="check-ico pending"></span>';
  }

  function renderStepInstall() {
    const ov = state.overview;
    if (state.installing || (ov && ov.install && ov.install.active)) {
      state.installing = true;
      if (ov && ov.installed) {
        renderInstallResult();
        return;
      }
      renderInstallSetup();
      return;
    }
    if (ov && ov.installed) {
      state.installing = false;
      renderInstallResult();
      return;
    }
    renderInstallSetup();
  }

  function renderInstallSetup() {
    const ov = state.overview || {};
    const wiz = ov.wizard || {};
    const bot = (state.telegram.bot && state.telegram.verified ? state.telegram.bot : null) || wiz.bot || state.telegram.bot;
    const mode = state.modeChoice || wiz.mode || 'auto';
    if (!state.port) state.port = Number(wiz.port) || 4097;
    const paths = ov.paths || {};
    const { primary } = localIpInfo(ov);
    const steps = (ov.install && ov.install.steps && ov.install.steps.some((s) => s.status !== 'pending')) ? ov.install.steps : initialStepsClient();
    const err = state.installError || (ov.install && ov.install.lastError) || '';
    $('viewRoot').innerHTML =
      '<section class="step-panel from-' + state.stepDir + '">' +
      '<div class="install-grid">' +
      '  <div class="card summary-card">' +
      '    <div class="card-head"><div><div class="section-title">Параметры установки</div><div class="section-desc">Проверьте перед запуском</div></div><span class="badge badge-accent mono">ГОТОВО К СТАРТУ</span></div>' +
      '    <div class="sum-rows">' +
      '      <div class="sum-row"><span class="sum-label">Telegram-бот</span><span class="sum-value">' +
      (bot
        ? '<span class="bot-avatar sm mono">' + esc(botInitial(bot)) + '</span><span class="bot-line"><b>' + esc(bot.first_name || 'Бот') + '</b>' + (bot.username ? ' <span class="mono muted">@' + esc(bot.username) + '</span>' : '') + '</span>'
        : '<span class="muted">не подключён</span>') +
      '</span></div>' +
      '      <div class="sum-row"><span class="sum-label mono">ALLOWED_USER_ID</span><span class="sum-value mono">' + esc(wiz.allowedUserId || state.telegram.userId || '—') + '</span></div>' +
      '      <div class="sum-row"><span class="sum-label">Режим связи</span><span class="sum-value">' + esc(modeLabel(mode)) + (mode === 'local' && primary ? ' <span class="mono muted">· ' + esc(primary) + '</span>' : '') + '</span></div>' +
      '      <div class="sum-row"><span class="sum-label mono">WEBAPP_PORT</span><span class="sum-value"><input id="portInput" class="input mono port-input" type="text" inputmode="numeric" value="' + esc(state.port) + '" aria-label="Порт веб-приложения"></span></div>' +
      '      <div class="sum-row"><span class="sum-label">Каталог установки</span><span class="sum-value mono sum-path">' + esc(paths.bridgeDir || '~/.config/opencode/tg-bridge') + '</span></div>' +
      '      <div class="sum-row"><span class="sum-label">Плагин автозапуска</span><span class="sum-value mono sum-path">' + esc(paths.pluginPath || '~/.config/opencode/plugins/tg-autostart.ts') + '</span></div>' +
      '      <div class="sum-row"><span class="sum-label">Ключ доступа</span><span class="sum-value">Новый <span class="mono">WEBAPP_ACCESS_KEY</span> (32 hex) будет сгенерирован автоматически</span></div>' +
      '    </div>' +
      '    <div class="install-options">' +
      '      <div class="install-options-title mono">ИНТЕГРАЦИЯ С WINDOWS</div>' +
      '      <label class="check-option' + (state.installToSystem ? ' checked' : '') + '">' +
      '        <input type="checkbox" id="optInstallSystem"' + (state.installToSystem ? ' checked' : '') + (state.installing ? ' disabled' : '') + '>' +
      '        <span class="check-option-body"><span class="check-option-title">Установить панель управления в систему и добавить в меню «Пуск»</span>' +
      '        <span class="check-option-desc">Копирует лаунчер и мастер в <span class="mono">%LOCALAPPDATA%\\Programs\\OpenCodeTGBridge</span> и регистрирует приложение в «Установленных приложениях» Windows.</span></span>' +
      '      </label>' +
      '      <label class="check-option' + (state.desktopShortcut ? ' checked' : '') + '">' +
      '        <input type="checkbox" id="optDesktopShortcut"' + (state.desktopShortcut ? ' checked' : '') + (state.installing ? ' disabled' : '') + '>' +
      '        <span class="check-option-body"><span class="check-option-title">Создать ярлык на Рабочем столе</span>' +
      '        <span class="check-option-desc">Создаёт <span class="mono">OpenCode TG Bridge.lnk</span> с иконкой <span class="mono">app.ico</span> на Рабочем столе и в меню «Пуск» — программа находится через поиск Windows.</span></span>' +
      '      </label>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card install-card">' +
      '    <div class="card-head"><div><div class="section-title">Ход установки</div><div class="section-desc" id="installStepsCount">' + esc(String(steps.length)) + ' автоматических шагов</div></div><span class="badge mono badge-muted" id="installPctBadge">0%</span></div>' +
      '    <div class="checklist" id="installChecklist"></div>' +
      '    <div class="progress-track"><div class="progress-bar" id="installProgressBar" style="width:0%"></div></div>' +
      '    <div id="installMessage"></div>' +
      '  </div>' +
      '</div>' +
      '</section>';
    state.lastStepsRef = steps;
    updateInstallChecklist(steps, err);
  }

  function updateInstallChecklist(stepsArg, errArg) {
    const host = $('installChecklist');
    if (!host) return;
    const ov = state.overview || {};
    const rawSteps = stepsArg || (ov.install && ov.install.steps) || state.lastStepsRef || initialStepsClient();
    state.lastStepsRef = rawSteps;
    const err = errArg !== undefined ? errArg : state.installError || (ov.install && ov.install.lastError) || '';
    host.innerHTML = rawSteps
      .map(
        (s) =>
          '<div class="check-row ' + esc(s.status) + '" data-check="' + esc(s.id) + '">' +
          iconForStepStatus(s.status) +
          '<div class="check-main"><div class="check-title">' + esc(s.title) + '</div>' +
          (s.detail ? '<div class="check-detail mono">' + esc(s.detail) + '</div>' : '') +
          '</div>' +
          '<span class="check-status mono">' + (s.status === 'done' ? 'DONE' : s.status === 'run' ? 'RUN' : s.status === 'error' ? 'ERROR' : 'WAIT') + '</span>' +
          '</div>'
      )
      .join('');
    const done = rawSteps.filter((s) => s.status === 'done').length;
    const pct = Math.round((done / Math.max(1, rawSteps.length)) * 100);
    const bar = $('installProgressBar');
    if (bar) bar.style.width = pct + '%';
    const badge = $('installPctBadge');
    if (badge) {
      badge.textContent = pct + '%';
      badge.className = 'badge mono ' + (err ? 'badge-err' : pct === 100 ? 'badge-ok' : pct > 0 ? 'badge-run' : 'badge-muted');
    }
    const msg = $('installMessage');
    if (msg) {
      if (err && !state.installing) {
        msg.innerHTML = '<div class="install-error">' + ico('alert') + '<div><b>Установка не завершена</b><span>' + esc(err) + '</span></div></div>';
      } else if (state.installing) {
        msg.innerHTML = '<div class="install-hint"><span class="pulse-dot accent"></span><span>Выполняется… Подробный вывод — в терминале ниже. Не закрывайте окно.</span></div>';
      } else {
        msg.innerHTML = '';
      }
    }
  }

  async function startInstall() {
    if (state.installing) return;
    const port = Number(state.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      toast('Порт должен быть числом от 1024 до 65535', 'err');
      const inp = $('portInput');
      if (inp) inp.focus();
      return;
    }
    state.installing = true;
    state.installError = '';
    if (state.overview) {
      state.overview.install.active = true;
      state.overview.install.steps = initialStepsClient();
      state.overview.install.lastError = null;
    }
    state.lastStepsRef = initialStepsClient();
    renderFooterWizard();
    updateInstallChecklist(state.lastStepsRef, '');
    setWizardHeader();
    try {
      await api('/api/install', {
        method: 'POST',
        body: { port, installToSystem: Boolean(state.installToSystem), desktopShortcut: Boolean(state.desktopShortcut) },
      });
    } catch (e) {
      state.installing = false;
      state.installError = e.message;
      if (state.overview) state.overview.install.active = false;
      updateInstallChecklist(null, e.message);
      renderFooterWizard();
      toast('Не удалось запустить установку: ' + e.message, 'err');
    }
  }

  async function onInstallDone(data) {
    state.installing = false;
    state.installError = data && data.ok ? '' : (data && data.error) || 'Ошибка установки';
    try {
      await refreshOverview({ fresh: true });
    } catch {}
    if (data && data.ok) {
      toast('Установка завершена — мост запущен', 'ok');
      if (state.mode === 'wizard' && state.step === 3) {
        renderStepInstall();
        renderSidebarWizard();
        renderFooterWizard();
      }
    } else {
      toast('Ошибка установки: ' + state.installError, 'err');
      if (state.mode === 'wizard' && state.step === 3) {
        if (state.overview && state.overview.installed) renderInstallResult();
        else {
          updateInstallChecklist(null, state.installError);
          renderFooterWizard();
          renderSidebarWizard();
        }
      }
    }
  }

  function setTerminalCollapsed(collapsed) {
    state.terminalCollapsed = Boolean(collapsed);
    const panel = $('terminalPanel');
    const btn = $('terminalToggle');
    if (panel) panel.classList.toggle('collapsed', state.terminalCollapsed);
    if (btn) btn.textContent = state.terminalCollapsed ? 'Развернуть' : 'Свернуть';
  }

  function renderInstallResult() {
    const ov = state.overview;
    state.installResultShown = true;
    setTerminalCollapsed(true);
    const bot = (ov.telegram && ov.telegram.bot) || (ov.wizard && ov.wizard.bot) || state.telegram.bot;
    const port = ov.bridge.port || 4097;
    $('viewRoot').innerHTML =
      '<section class="step-panel from-' + state.stepDir + '">' +
      '<div id="installResult" class="install-result">' +
      '  <div class="card success-hero">' +
      '    <div class="success-check">' + ico('check') + '</div>' +
      '    <div class="success-text"><div class="success-title">OpenCode TG Bridge установлен и запущен</div>' +
      '    <div class="success-sub">Мост работает в фоне на порту <span class="mono">' + esc(port) + '</span> и будет автоматически запускаться вместе с OpenCode.</div></div>' +
      '  </div>' +
      '  <div class="result-grid">' +
      '    <div class="card access-card">' +
      '      <div class="card-head"><div><div class="section-title">Доступ с телефона</div><div class="section-desc" id="resModeDesc"></div></div><span id="resTunnelBadge" class="badge mono badge-muted"><span class="dot"></span>…</span></div>' +
      '      <div id="resLinkArea" class="res-link-area"></div>' +
      '      <div class="result-actions">' +
      '        <button id="testMsgBtn" class="btn btn-secondary" type="button">' + ico('send') + '<span>Отправить тестовое сообщение в Telegram</span></button>' +
      '        <button id="openDashBtn" class="btn btn-primary" type="button">' + ico('terminal') + '<span>Открыть панель управления</span></button>' +
      '      </div>' +
      '      <div id="testMsgResult" class="inline-result hidden"></div>' +
      '    </div>' +
      '    <div class="card qr-card">' +
      '      <div class="card-head"><div><div class="section-title">QR-код для iPhone</div><div class="section-desc">Быстрое открытие в Safari</div></div></div>' +
      '      <div id="resQrBox" class="qr-box"><div class="qr-placeholder">' + ico('qr') + '</div></div>' +
      '      <div class="qr-caption" id="resQrCaption">Наведите камеру iPhone — ссылка откроется в Safari</div>' +
      '    </div>' +
      '  </div>' +
      '  <div class="card result-details" id="resDetails"></div>' +
      '</div>' +
      '</section>';
    state.accessSig = '';
    state.qrSig = '';
    state.testResult = null;
    updateInstallResult(ov);
    if (state.testResult) renderTestResultInline();
  }

  function linkBoxHtml(url, extraClass) {
    return (
      '<div class="link-box ' + (extraClass || '') + '">' +
      '<span class="link-box-ico">' + ico('link') + '</span>' +
      '<code class="link-url mono" id="resShareUrl">' + esc(url) + '</code>' +
      '<button class="btn btn-secondary btn-sm" type="button" data-copy="' + esc(url) + '">' + ico('copy') + '<span>Копировать</span></button>' +
      '</div>'
    );
  }

  function updateInstallResult(ov) {
    if (!ov || state.mode !== 'wizard' || state.step !== 3) return;
    const tun = ov.tunnel || {};
    const isLocal = tun.mode === 'local';
    const desc = document.getElementById('resModeDesc');
    if (desc) desc.textContent = isLocal ? 'Режим: локальная сеть / Tailscale · автотуннель отключён' : 'Режим: авто-туннель HTTPS · Cloudflare → Pinggy';
    const badge = document.getElementById('resTunnelBadge');
    if (badge) {
      let cls = 'badge-muted';
      let text = 'ОСТАНОВЛЕН';
      if (tun.status === 'active') {
        cls = 'badge-ok';
        text = isLocal ? 'ЛОКАЛЬНЫЙ ДОСТУП' : 'ТУННЕЛЬ АКТИВЕН';
      } else if (tun.status === 'error') {
        cls = 'badge-err';
        text = 'ОШИБКА ТУННЕЛЯ';
      } else if (ov.bridge.running) {
        cls = 'badge-run';
        text = 'ПОДКЛЮЧАЕМ…';
      }
      badge.className = 'badge mono ' + cls;
      badge.innerHTML = '<span class="dot"></span>' + text;
    }
    const linkArea = $('resLinkArea');
    if (linkArea) {
      const shareUrl = tun.shareUrl || '';
      if (!ov.bridge.running) {
        const sig = 'off';
        if (state.accessSig !== sig) {
          state.accessSig = sig;
          linkArea.innerHTML = '<div class="link-off">' + ico('alert') + '<span>Мост остановлен. Запустите его в панели управления, чтобы получить ссылку.</span></div>';
        }
      } else if (shareUrl) {
        const sig = 'link|' + shareUrl;
        if (state.accessSig !== sig) {
          state.accessSig = sig;
          let extra = '';
          if (isLocal) {
            const others = (tun.localUrls || []).filter((x) => x.url !== shareUrl).slice(0, 2);
            if (others.length) {
              extra = '<div class="alt-links"><div class="alt-links-label mono">ДРУГИЕ АДРЕСА</div>' + others.map((x) => '<div class="alt-link"><span class="alt-label">' + esc(x.label) + '</span><code class="mono">' + esc(x.url) + '</code></div>').join('') + '</div>';
            }
          }
          linkArea.innerHTML =
            linkBoxHtml(shareUrl) +
            '<div class="access-hint">' + ico('lock') + '<span>Ссылка содержит ключ доступа <span class="mono">WEBAPP_ACCESS_KEY</span> — не пересылайте её посторонним.</span></div>' +
            extra;
        }
      } else {
        const sig = 'starting';
        if (state.accessSig !== sig) {
          state.accessSig = sig;
          linkArea.innerHTML =
            '<div class="link-skeleton"><div class="sk sk-line w70"></div><div class="sk sk-line w45"></div></div>' +
            '<div class="access-hint accent">' + ico('clock') + '<span>Поднимаем HTTPS-туннель Cloudflare… Обычно это занимает 3–10 секунд, ссылка появится автоматически.</span></div>';
        }
      }
    }
    const qrBox = $('resQrBox');
    if (qrBox) {
      const svg = tun.qrSvg || '';
      const sig = svg ? 'qr|' + (tun.shareUrl || '') : 'noqr';
      if (state.qrSig !== sig) {
        state.qrSig = sig;
        if (svg) qrBox.innerHTML = svg;
        else if (ov.bridge.running) qrBox.innerHTML = '<div class="qr-placeholder loading"><span class="spinner"></span><span class="mono">ждём ссылку…</span></div>';
        else qrBox.innerHTML = '<div class="qr-placeholder">' + ico('qr') + '</div>';
      }
    }
    const cap = $('resQrCaption');
    if (cap) {
      if (tun.qrSvg) cap.textContent = isLocal ? 'Наведите камеру iPhone (телефон в той же сети / Tailscale)' : 'Наведите камеру iPhone — ссылка откроется в Safari';
      else if (ov.bridge.running) cap.textContent = 'QR-код появится, как только туннель будет готов';
      else cap.textContent = 'QR-код недоступен, пока мост остановлен';
    }
    const details = $('resDetails');
    if (details) {
      const bot = (ov.telegram && ov.telegram.bot) || (ov.wizard && ov.wizard.bot) || state.telegram.bot || {};
      const sys = ov.system || {};
      const sysBits = [];
      sysBits.push(sys.installed ? 'панель управления: установлена' : 'панель управления: не установлена');
      sysBits.push(sys.desktopShortcutExists ? 'Рабочий стол: ярлык создан' : 'Рабочий стол: без ярлыка');
      sysBits.push(sys.startMenuShortcutExists ? 'меню «Пуск»: ярлык создан' : 'меню «Пуск»: без ярлыка');
      if (sys.registered) sysBits.push('реестр HKCU: зарегистрировано');
      const rows = [
        ['Мост', (ov.bridge.running ? 'работает · PID ' + (ov.bridge.pid || '?') : 'остановлен') + ' · порт ' + (ov.bridge.port || 4097) + ' · v' + (ov.bridge.version || ov.version || '1.0.0')],
        ['Telegram-бот', bot && bot.username ? '@' + bot.username + ' · ID ' + bot.id : (ov.telegram && ov.telegram.ok ? 'подключён' : '—') + ' · ALLOWED_USER_ID ' + (ov.telegram.allowedUserId || '—')],
        ['Туннель', isLocal ? 'локальная сеть / Tailscale (автотуннель отключён)' : (tun.provider || 'cloudflared') + (tun.protocol ? ' · ' + tun.protocol : '') + (tun.url ? ' · ' + tun.url : ' · запускается…')],
        ['Интеграция с Windows', sysBits.join(' · ')],
        ['Плагин автозапуска', ov.paths.pluginPath],
        ['Каталог установки', ov.paths.bridgeDir],
      ];
      details.innerHTML =
        '<div class="section-title sm">Детали установки</div><div class="detail-rows">' +
        rows.map(([k, v]) => '<div class="detail-row"><span class="detail-key">' + esc(k) + '</span><span class="detail-val mono">' + esc(v) + '</span></div>').join('') +
        '</div>';
    }
    updateTestMessageButton();
  }

  function updateTestMessageButton() {
    const btn = $('testMsgBtn');
    if (!btn) return;
    btn.disabled = state.testSending;
    btn.innerHTML = state.testSending ? '<span class="spinner"></span><span>Отправляем в Telegram…</span>' : ico('send') + '<span>' + (state.testResult && state.testResult.ok ? 'Отправить ещё раз' : 'Отправить тестовое сообщение в Telegram') + '</span>';
    renderTestResultInline();
  }

  function renderTestResultInline() {
    const el = $('testMsgResult');
    if (!el) return;
    if (!state.testResult) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');
    el.className = 'inline-result ' + (state.testResult.ok ? 'ok' : 'err');
    el.innerHTML = ico(state.testResult.ok ? 'check' : 'alert') + '<span>' + esc(state.testResult.message) + '</span>';
  }

  async function sendTestMessage() {
    if (state.testSending) return;
    state.testSending = true;
    state.testResult = null;
    updateTestMessageButton();
    try {
      const res = await api('/api/test-message', { method: 'POST', body: {} });
      state.testResult = { ok: true, message: 'Сообщение отправлено в Telegram — проверьте телефон' + (res.link ? ' и нажмите кнопку «Открыть».' : '.') };
      toast('Тестовое сообщение отправлено', 'ok');
    } catch (e) {
      state.testResult = { ok: false, message: e.message };
      toast('Не удалось отправить: ' + e.message, 'err');
    } finally {
      state.testSending = false;
      updateTestMessageButton();
    }
  }

  // -------------------------------------------------------------------------
  // Dashboard
  // -------------------------------------------------------------------------
  function enterDashboard(opts) {
    const force = Boolean(opts && opts.force);
    if (!state.overview || (!state.overview.installed && !force)) {
      enterWizard(0);
      return;
    }
    if (force) state.allowDashboardUninstalled = true;
    state.systemMsg = null;
    state.mode = 'dashboard';
    state.step = -1;
    state.installing = false;
    $('app').classList.add('mode-dashboard');
    $('app').classList.remove('mode-wizard');
    state.accessSig = '';
    state.qrSig = '';
    state.localSig = '';
    state.headersSig = '';
    state.settingsResult = null;
    state.dashTestResult = null;
    $('footerBar').classList.add('hidden');
    $('terminalPanel').classList.add('hidden');
    const ov = state.overview;
    $('headEyebrow').textContent = 'ПАНЕЛЬ УПРАВЛЕНИЯ';
    $('headTitle').textContent = 'OpenCode TG Bridge';
    $('headSubtitle').textContent = 'Мост работает в фоне и автоматически запускается вместе с OpenCode.';
    $('headActions').innerHTML = '';
    state.headersSig = '';
    renderSidebarDashboard(ov);
    renderDashboard(ov);
    connectBridgeEvents();
  }

  function statusCardHtml(prefix, iconName, label) {
    return (
      '<article class="card status-card" id="' + prefix + 'Card">' +
      '<div class="status-top"><span class="status-ico">' + ico(iconName) + '</span><span class="status-label mono">' + esc(label) + '</span><span class="badge mono badge-muted" id="' + prefix + 'Badge"><span class="dot"></span>…</span></div>' +
      '<div class="status-value-row"><span class="status-dot idle" id="' + prefix + 'Dot"></span><span class="status-value" id="' + prefix + 'Value">…</span></div>' +
      '<div class="status-detail mono" id="' + prefix + 'Detail"></div>' +
      '</article>'
    );
  }

  function renderDashboard(ov) {
    $('viewRoot').innerHTML =
      '<section class="dash-wrap">' +
      '  <div class="status-grid" id="dashOverview">' +
      statusCardHtml('dsOpencode', 'opencode', 'OPENCODE API') +
      statusCardHtml('dsTelegram', 'bot', 'TELEGRAM BOT') +
      statusCardHtml('dsTunnel', 'globe', 'HTTPS-ТУННЕЛЬ') +
      '  </div>' +
      '  <section class="card access-card dash-access" id="dashAccess">' +
      '    <div class="card-head"><div><div class="section-title">Доступ с телефона</div><div class="section-desc" id="dashAccessDesc"></div></div><span class="badge mono badge-muted" id="dashAccessBadge"><span class="dot"></span>…</span></div>' +
      '    <div class="dash-access-grid">' +
      '      <div class="dash-access-left">' +
      '        <div id="dashLinkArea"></div>' +
      '        <div class="access-hint">' + ico('lock') + '<span>Ссылка содержит ключ доступа <span class="mono">WEBAPP_ACCESS_KEY</span> — не пересылайте её посторонним.</span></div>' +
      '        <div id="dashLocalUrls"></div>' +
      '        <div class="access-meta mono" id="dashTunnelMeta"></div>' +
      '      </div>' +
      '      <div class="dash-qr-col">' +
      '        <div class="qr-box lg" id="dashQrBox"><div class="qr-placeholder">' + ico('qr') + '</div></div>' +
      '        <div class="qr-caption" id="dashQrCaption">Наведите камеру iPhone — ссылка откроется в Safari</div>' +
      '      </div>' +
      '    </div>' +
      '  </section>' +
      '  <section class="card settings-card" id="dashSettings">' +
      '    <div class="card-head"><div><div class="section-title">Настройки Telegram</div><div class="section-desc">Смена токена или ID применяется на лету — мост перезапустит бота автоматически.</div></div><button class="btn btn-secondary btn-sm" type="button" id="dashTestBtn">' + ico('send') + '<span>Тест в Telegram</span></button></div>' +
      '    <div class="settings-grid">' +
      '      <div class="field"><label class="field-label mono" for="dashToken">TELEGRAM_BOT_TOKEN</label><div class="input-wrap"><input id="dashToken" class="input mono" type="password" placeholder="Оставить текущий токен" autocomplete="off" autocapitalize="off" spellcheck="false"><button id="dashTokenEye" class="eye-btn" type="button" aria-label="Показать токен">' + ico('eye') + '</button></div></div>' +
      '      <div class="field"><label class="field-label mono" for="dashUserId">ALLOWED_USER_ID</label><div class="input-wrap"><input id="dashUserId" class="input mono" type="text" inputmode="numeric" placeholder="123456789" autocomplete="off" spellcheck="false"></div></div>' +
      '      <div class="field field-btn"><button class="btn btn-primary" type="button" id="dashSaveBtn">' + ico('shield') + '<span>Сохранить и проверить</span></button></div>' +
      '    </div>' +
      '    <div id="dashSettingsMsg" class="inline-result hidden"></div>' +
      '    <div id="dashTestResult" class="inline-result hidden"></div>' +
      '  </section>' +
      '  <section class="card system-card" id="dashSystem">' +
      '    <div class="card-head"><div><div class="section-title">Интеграция с Windows</div><div class="section-desc">Панель управления в системе, ярлыки и запись в «Установленных приложениях» Windows.</div></div><span class="badge mono badge-muted" id="dashSystemBadge"><span class="dot"></span>…</span></div>' +
      '    <div class="system-rows">' +
      '      <div class="system-row"><span class="system-key">Панель управления в системе</span><span class="system-val" id="sysInstalledVal">…</span></div>' +
      '      <div class="system-row"><span class="system-key">Ярлык на Рабочем столе</span><span class="system-val" id="sysDesktopVal">…</span></div>' +
      '      <div class="system-row"><span class="system-key">Меню «Пуск»</span><span class="system-val" id="sysStartMenuVal">…</span></div>' +
      '      <div class="system-row"><span class="system-key">«Установленные приложения»</span><span class="system-val" id="sysRegistryVal">…</span></div>' +
      '    </div>' +
      '    <div class="system-path mono" id="sysInstallPath"></div>' +
      '    <div class="system-actions">' +
      '      <button class="btn btn-secondary" type="button" id="dashInstallSystem">' + ico('download') + '<span>Установить в систему</span></button>' +
      '      <button class="btn btn-secondary" type="button" id="dashCreateDesktopShortcut">' + ico('folder') + '<span>Создать ярлык на Рабочем столе</span></button>' +
      '      <button class="btn btn-secondary" type="button" id="dashAddStartMenu">' + ico('home') + '<span>Добавить в меню «Пуск»</span></button>' +
      '    </div>' +
      '    <div id="dashSystemMsg" class="inline-result hidden"></div>' +
      '  </section>' +
      '  <section class="card log-card" id="dashLogCard">' +
      '    <div class="card-head"><div><div class="section-title">Журнал bridge.log</div><div class="section-desc mono" id="dashLogPath">' + ico('log') + ' ~/.config/opencode/tg-bridge/bridge.log</div></div>' +
      '      <div class="log-head-actions"><span class="badge mono badge-run" id="bridgeLogBadge"><span class="dot"></span>LIVE</span><span class="mono log-count" id="bridgeLogCount">0 строк</span>' +
      '      <button class="term-btn" type="button" id="bridgeLogFollow" title="Автоматически прокручивать">Следовать: вкл</button>' +
      '      <button class="term-btn" type="button" id="bridgeLogClear" title="Очистить вид">Очистить</button></div></div>' +
      '    <div id="bridgeLogBody" class="log-terminal" aria-live="polite"></div>' +
      '  </section>' +
      '  <section class="card danger-card" id="dashDanger">' +
      '    <div class="danger-text"><div class="section-title">Удаление</div><div class="section-desc">Полностью остановит мост и удалит каталог <span class="mono">~/.config/opencode/tg-bridge</span> (включая <span class="mono">.env</span>, backups, state.json и bridge.log), плагин автозапуска, ярлыки, запись в реестре и папку <span class="mono">%LOCALAPPDATA%\\Programs\\OpenCodeTGBridge</span>. Действие необратимо.</div></div>' +
      '    <button class="btn btn-danger" type="button" id="uninstallBtn">' + ico('trash') + '<span>Удалить полностью…</span></button>' +
      '  </section>' +
      '</section>';
    $('dashLogPath').innerHTML = ico('log') + ' ' + esc((ov.paths && ov.paths.envPath ? ov.paths.envPath : '~/.config/opencode/tg-bridge/.env').replace(/\.env$/, 'bridge.log'));
    updateDashboard(ov);
  }

  function setCardStatus(prefix, dotCls, value, detail, badgeText, badgeCls) {
    const dot = $(prefix + 'Dot');
    if (dot) dot.className = 'status-dot ' + dotCls;
    const v = $(prefix + 'Value');
    if (v) v.textContent = value;
    const d = $(prefix + 'Detail');
    if (d) d.textContent = detail || '';
    const b = $(prefix + 'Badge');
    if (b) {
      b.className = 'badge mono ' + badgeCls;
      b.innerHTML = '<span class="dot"></span>' + esc(badgeText);
    }
  }

  function updateDashboardHeader(ov) {
    const running = Boolean(ov.bridge && ov.bridge.running);
    const sig = [running ? 1 : 0, state.bridgeBusy ? 1 : 0, ov.bridge && ov.bridge.pid, ov.install && ov.install.active ? 1 : 0].join('|');
    if (state.headersSig === sig) return;
    state.headersSig = sig;
    const busy = state.bridgeBusy || (ov.install && ov.install.active);
    $('headActions').innerHTML =
      '<span class="badge mono ' + (running ? 'badge-ok' : 'badge-muted') + ' head-status"><span class="dot"></span>' + (running ? 'РАБОТАЕТ' : 'ОСТАНОВЛЕН') + '</span>' +
      '<button class="btn btn-secondary btn-sm" type="button" data-dash-action="restart"' + (busy ? ' disabled' : '') + '>' + (state.bridgeBusy === 'restart' ? '<span class="spinner"></span>' : ico('restart')) + '<span>Перезапустить</span></button>' +
      '<button class="btn ' + (running ? 'btn-danger' : 'btn-primary') + ' btn-sm" type="button" data-dash-action="' + (running ? 'stop' : 'start') + '"' + (busy ? ' disabled' : '') + '>' +
      (state.bridgeBusy === (running ? 'stop' : 'start') ? '<span class="spinner"></span>' : ico(running ? 'square' : 'play')) + '<span>' + (running ? 'Остановить' : 'Запустить') + '</span></button>';
    const sub = $('headSubtitle');
    if (sub) {
      const tg = ov.telegram || {};
      const parts = [];
      if (tg.bot && tg.bot.username) parts.push('@' + tg.bot.username);
      parts.push(ov.tunnel.mode === 'local' ? 'локальный режим' : 'авто-туннель HTTPS');
      if (running) parts.push('PID ' + (ov.bridge.pid || '?'));
      sub.textContent = parts.join(' · ');
    }
  }

  function updateDashboard(ov) {
    if (state.mode !== 'dashboard' || !ov) return;
    updateDashboardHeader(ov);
    updateSidebarDashboard(ov);

    // 1. OpenCode API
    const oc = ov.opencode || {};
    if (oc.connected) {
      setCardStatus('dsOpencode', 'ok', 'Подключён', 'v' + (oc.version || '?') + ' · ' + (oc.url || ''), 'LIVE', 'badge-ok');
    } else {
      setCardStatus('dsOpencode', 'err', 'Недоступен', oc.detail || 'Запустите OpenCode на компьютере', 'OFFLINE', 'badge-err');
    }

    // 2. Telegram Bot
    const tg = ov.telegram || {};
    if (tg.ok && tg.bot) {
      setCardStatus('dsTelegram', 'ok', '@' + (tg.bot.username || tg.bot.first_name || 'bot'), 'ID ' + tg.bot.id + ' · user ' + (tg.allowedUserId || '—'), 'LIVE', 'badge-ok');
    } else if (!tg.configured) {
      setCardStatus('dsTelegram', 'idle', 'Не настроен', 'Укажите токен и ID в настройках ниже', 'OFF', 'badge-muted');
    } else {
      setCardStatus('dsTelegram', 'err', 'Нет ответа', tg.error || 'Проверьте токен бота', 'ERROR', 'badge-err');
    }

    // 3. Tunnel / Local access
    const tun = ov.tunnel || {};
    const isLocal = tun.mode === 'local';
    const tunLabel = document.querySelector('[data-side-tunnel-label]');
    if (tunLabel) tunLabel.textContent = isLocal ? 'Локальный доступ' : 'HTTPS-туннель';
    let shortUrl = '';
    try {
      if (tun.url) shortUrl = new URL(tun.url).host;
    } catch {
      shortUrl = tun.url || '';
    }
    let hostDetail = '';
    if (isLocal) hostDetail = tun.url || 'локальный адрес';
    else if (tun.url) hostDetail = (tun.provider || 'cloudflared') + (tun.protocol ? ' · ' + tun.protocol : '') + ' · ' + shortUrl;
    if (tun.status === 'active') {
      setCardStatus('dsTunnel', 'ok', isLocal ? 'Локальный доступ' : 'Туннель активен', hostDetail, 'LIVE', 'badge-ok');
    } else if (tun.status === 'error') {
      setCardStatus('dsTunnel', 'err', 'Ошибка туннеля', tun.lastError || 'Не удалось поднять туннель', 'ERROR', 'badge-err');
    } else if (ov.bridge.running) {
      setCardStatus('dsTunnel', 'run', 'Поднимаем туннель…', 'Cloudflare Tunnel → резерв SSH Pinggy', 'STARTING', 'badge-run');
    } else {
      setCardStatus('dsTunnel', 'idle', 'Мост остановлен', isLocal ? 'Запустите мост, чтобы открыть локальный доступ' : 'Запустите мост, чтобы поднять туннель', 'OFF', 'badge-muted');
    }
    // Update tunnel card label
    const tunnelLabel = document.querySelector('#dsTunnelCard .status-label');
    if (tunnelLabel) tunnelLabel.textContent = isLocal ? 'ЛОКАЛЬНЫЙ ДОСТУП' : 'HTTPS-ТУННЕЛЬ';

    // Access block
    const desc = $('dashAccessDesc');
    if (desc) desc.textContent = isLocal ? 'Режим: локальная сеть / Tailscale · автотуннель отключён' : 'Режим: авто-туннель HTTPS · Cloudflare → Pinggy';
    const badge = $('dashAccessBadge');
    if (badge) {
      let cls = 'badge-muted';
      let text = 'ОСТАНОВЛЕН';
      if (tun.status === 'active') {
        cls = 'badge-ok';
        text = isLocal ? 'ЛОКАЛЬНЫЙ ДОСТУП' : 'ТУННЕЛЬ АКТИВЕН';
      } else if (tun.status === 'error') {
        cls = 'badge-err';
        text = 'ОШИБКА';
      } else if (ov.bridge.running) {
        cls = 'badge-run';
        text = 'ПОДКЛЮЧАЕМ…';
      }
      badge.className = 'badge mono ' + cls;
      badge.innerHTML = '<span class="dot"></span>' + text;
    }
    const linkArea = $('dashLinkArea');
    if (linkArea) {
      const shareUrl = tun.shareUrl || '';
      if (!ov.bridge.running) {
        const sig = 'off';
        if (state.accessSig !== sig) {
          state.accessSig = sig;
          linkArea.innerHTML = '<div class="link-off">' + ico('alert') + '<span>Мост остановлен. Нажмите «Запустить» вверху, чтобы получить ссылку и QR-код.</span></div>';
        }
      } else if (shareUrl) {
        const sig = 'link|' + shareUrl;
        if (state.accessSig !== sig) {
          state.accessSig = sig;
          linkArea.innerHTML = linkBoxHtml(shareUrl, 'lg') + '<div class="access-actions"><button class="btn btn-ghost btn-sm" type="button" data-open-url="' + esc(shareUrl) + '">' + ico('external') + '<span>Открыть в браузере</span></button></div>';
        }
      } else {
        const sig = 'starting';
        if (state.accessSig !== sig) {
          state.accessSig = sig;
          linkArea.innerHTML =
            '<div class="link-skeleton"><div class="sk sk-line w70"></div><div class="sk sk-line w45"></div></div>' +
            '<div class="access-hint accent">' + ico('clock') + '<span>Поднимаем HTTPS-туннель… Ссылка и QR-код появятся автоматически через несколько секунд.</span></div>';
        }
      }
    }
    const qrBox = $('dashQrBox');
    if (qrBox) {
      const svg = tun.qrSvg || '';
      const sig = svg ? 'qr|' + (tun.shareUrl || '') : 'noqr';
      if (state.qrSig !== sig) {
        state.qrSig = sig;
        if (svg) qrBox.innerHTML = svg;
        else if (ov.bridge.running) qrBox.innerHTML = '<div class="qr-placeholder loading"><span class="spinner"></span><span class="mono">ждём ссылку…</span></div>';
        else qrBox.innerHTML = '<div class="qr-placeholder">' + ico('qr') + '</div>';
      }
    }
    const qrCap = $('dashQrCaption');
    if (qrCap) {
      if (tun.qrSvg) qrCap.textContent = isLocal ? 'Наведите камеру iPhone — телефон должен быть в той же сети или в Tailscale' : 'Наведите камеру iPhone — ссылка откроется в Safari';
      else if (ov.bridge.running) qrCap.textContent = 'QR-код появится, как только туннель будет готов';
      else qrCap.textContent = 'QR-код недоступен, пока мост остановлен';
    }
    const localHost = $('dashLocalUrls');
    if (localHost) {
      const urls = (tun.localUrls || []).filter((x) => x.label !== 'Этот компьютер' || isLocal === false);
      const sig = JSON.stringify(urls.map((u) => [u.label, u.url]));
      if (state.localSig !== sig) {
        state.localSig = sig;
        if (urls.length) {
          localHost.innerHTML =
            '<div class="alt-links"><div class="alt-links-label mono">ЛОКАЛЬНЫЕ АДРЕСА (WI-FI / TAILSCALE)</div>' +
            urls
              .map(
                (x) =>
                  '<div class="alt-link"><span class="alt-label">' + esc(x.label) + '</span><code class="mono">' + esc(x.url) + '</code><button class="copy-inline" type="button" data-copy="' + esc(x.url) + '" title="Скопировать">' + ico('copy') + '</button></div>'
              )
              .join('') +
            '</div>';
        } else {
          localHost.innerHTML = '';
        }
      }
    }
    const meta = $('dashTunnelMeta');
    if (meta) {
      const bits = [];
      if (isLocal) bits.push('режим: локальная сеть / Tailscale');
      else {
        bits.push('провайдер: ' + (tun.provider || 'cloudflared'));
        if (tun.protocol) bits.push('протокол: ' + tun.protocol);
        if (tun.updatedAt) bits.push('обновлён: ' + fmtClock(tun.updatedAt));
        if (tun.lastError) bits.push('ошибка: ' + tun.lastError);
      }
      meta.textContent = bits.join(' · ');
    }

    // Settings: prefill userId if untouched
    const userIdInput = $('dashUserId');
    if (userIdInput && !state.settingsDirty && document.activeElement !== userIdInput) {
      const val = ov.config && ov.config.allowedUserId ? String(ov.config.allowedUserId) : '';
      if (userIdInput.value !== val) userIdInput.value = val;
    }
    const tokenInput = $('dashToken');
    if (tokenInput) {
      const masked = ov.config && ov.config.tokenSet ? 'Оставить текущий токен (' + (ov.config.tokenMasked || '•••') + ')' : 'Вставьте токен от @BotFather';
      tokenInput.placeholder = masked;
    }
    renderSettingsMessage();
    renderDashTestResult();
    updateSystemCard(ov);
  }

  function renderSettingsMessage() {
    const el = $('dashSettingsMsg');
    if (!el) return;
    const r = state.settingsResult;
    if (!r) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');
    el.className = 'inline-result ' + (r.ok ? 'ok' : 'err');
    el.innerHTML = ico(r.ok ? 'check' : 'alert') + '<span>' + esc(r.message) + '</span>';
  }

  function renderDashTestResult() {
    const el = $('dashTestResult');
    if (!el) return;
    const r = state.dashTestResult;
    if (!r) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');
    el.className = 'inline-result ' + (r.ok ? 'ok' : 'err');
    el.innerHTML = ico(r.ok ? 'check' : 'alert') + '<span>' + esc(r.message) + '</span>';
  }

  function renderSystemMsg() {
    const el = $('dashSystemMsg');
    if (!el) return;
    const r = state.systemMsg;
    if (!r) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.classList.remove('hidden');
    el.className = 'inline-result ' + (r.ok ? 'ok' : 'err');
    el.innerHTML = ico(r.ok ? 'check' : 'alert') + '<span>' + esc(r.message) + '</span>';
  }

  function updateSystemCard(ov) {
    const sys = (ov && ov.system) || {};
    const badge = $('dashSystemBadge');
    if (badge) {
      const ok = Boolean(sys.installed && sys.registered);
      badge.className = 'badge mono ' + (ok ? 'badge-ok' : sys.installed ? 'badge-run' : 'badge-muted');
      badge.innerHTML = '<span class="dot"></span>' + (ok ? 'УСТАНОВЛЕНО' : sys.installed ? 'ЧАСТИЧНО' : 'НЕ УСТАНОВЛЕНО');
    }
    const setRow = (id, text, ok) => {
      const el = $(id);
      if (!el) return;
      el.textContent = text;
      el.className = 'system-val ' + (ok === true ? 'ok' : ok === false ? 'miss' : '');
    };
    setRow('sysInstalledVal', sys.installed ? 'установлена в систему' : 'не установлена', sys.installed);
    setRow('sysDesktopVal', sys.desktopShortcutExists ? 'ярлык создан' : 'ярлыка нет', sys.desktopShortcutExists);
    setRow('sysStartMenuVal', sys.startMenuShortcutExists ? 'ярлык добавлен' : 'ярлыка нет', sys.startMenuShortcutExists);
    setRow('sysRegistryVal', sys.registered ? 'зарегистрировано в HKCU' : 'не зарегистрировано', sys.registered);
    const pathEl = $('sysInstallPath');
    if (pathEl) {
      pathEl.textContent = sys.installDir ? 'Каталог установки: ' + sys.installDir : '';
    }
    const busy = Boolean(state.systemBusy);
    const installBtn = $('dashInstallSystem');
    if (installBtn) {
      installBtn.disabled = busy;
      installBtn.classList.toggle('hidden', Boolean(sys.installed && sys.registered));
      installBtn.innerHTML = state.systemBusy === 'install'
        ? '<span class="spinner"></span><span>Устанавливаем…</span>'
        : ico('download') + '<span>Установить в систему</span>';
    }
    const deskBtn = $('dashCreateDesktopShortcut');
    if (deskBtn) {
      deskBtn.disabled = busy;
      deskBtn.innerHTML = state.systemBusy === 'desktop'
        ? '<span class="spinner"></span><span>Создаём ярлык…</span>'
        : ico('folder') + '<span>' + (sys.desktopShortcutExists ? 'Ярлык на Рабочем столе создан' : 'Создать ярлык на Рабочем столе') + '</span>';
    }
    const menuBtn = $('dashAddStartMenu');
    if (menuBtn) {
      menuBtn.disabled = busy;
      menuBtn.innerHTML = state.systemBusy === 'startmenu'
        ? '<span class="spinner"></span><span>Добавляем…</span>'
        : ico('home') + '<span>' + (sys.startMenuShortcutExists ? 'Ярлык в меню «Пуск» добавлен' : 'Добавить в меню «Пуск»') + '</span>';
    }
    renderSystemMsg();
  }

  async function dashSystemAction(action) {
    if (state.systemBusy) return;
    state.systemBusy = action;
    state.systemMsg = null;
    updateSystemCard(state.overview);
    try {
      let res;
      if (action === 'install') {
        res = await api('/api/system/install', { method: 'POST', body: {} });
        state.systemMsg = { ok: true, message: 'Панель управления установлена в систему и добавлена в «Установленные приложения» Windows.' };
        toast('Панель управления установлена в систему', 'ok');
      } else {
        res = await api('/api/system/shortcut', { method: 'POST', body: { location: action } });
        state.systemMsg = {
          ok: true,
          message: action === 'desktop' ? 'Ярлык «OpenCode TG Bridge» создан на Рабочем столе.' : 'Ярлык «OpenCode TG Bridge» добавлен в меню «Пуск».',
        };
        toast(action === 'desktop' ? 'Ярлык на Рабочем столе создан' : 'Ярлык добавлен в меню «Пуск»', 'ok');
      }
      if (res && res.system && state.overview) state.overview.system = res.system;
      await refreshOverview({ fresh: true });
      updateDashboard(state.overview);
    } catch (e) {
      state.systemMsg = { ok: false, message: e.message };
      toast('Ошибка: ' + e.message, 'err');
      renderSystemMsg();
    } finally {
      state.systemBusy = '';
      if (state.overview) updateDashboard(state.overview);
    }
  }

  async function dashBridgeAction(action) {
    if (state.bridgeBusy) return;
    state.bridgeBusy = action;
    state.headersSig = '';
    if (state.overview) updateDashboard(state.overview);
    try {
      const res = await api('/api/bridge/' + action, { method: 'POST', body: {} });
      if (res.overview) {
        state.overview = res.overview;
        updateDashboard(res.overview);
      } else {
        await refreshOverview({ fresh: true });
      }
      const labels = { start: 'Мост запущен', stop: 'Мост остановлен', restart: 'Мост перезапущен' };
      toast(labels[action] || 'Готово', 'ok');
    } catch (e) {
      toast('Ошибка: ' + e.message, 'err');
      try {
        await refreshOverview({ fresh: true });
      } catch {}
    } finally {
      state.bridgeBusy = false;
      state.headersSig = '';
      if (state.overview) updateDashboard(state.overview);
    }
  }

  async function saveDashboardSettings() {
    const btn = $('dashSaveBtn');
    const tokenEl = $('dashToken');
    const userEl = $('dashUserId');
    const token = tokenEl ? tokenEl.value.trim() : '';
    const userId = userEl ? userEl.value.trim() : '';
    if (!token && !userId) {
      state.settingsResult = { ok: false, message: 'Укажите новый токен или ALLOWED_USER_ID' };
      renderSettingsMessage();
      return;
    }
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span><span>Сохраняем…</span>';
    }
    state.settingsResult = null;
    renderSettingsMessage();
    try {
      const res = await api('/api/config', { method: 'POST', body: { token: token || undefined, allowedUserId: userId || undefined } });
      if (tokenEl) tokenEl.value = '';
      state.settingsDirty = false;
      state.settingsResult = { ok: !res.warning, message: res.warning ? 'Сохранено, но Telegram вернул ошибку: ' + res.warning : 'Настройки сохранены' + (res.bot && res.bot.username ? ' · бот @' + res.bot.username : '') + '. Мост применит изменения автоматически.' };
      toast(res.warning ? 'Сохранено с предупреждением' : 'Настройки сохранены', res.warning ? 'info' : 'ok');
      await refreshOverview({ fresh: true });
      updateDashboard(state.overview);
    } catch (e) {
      state.settingsResult = { ok: false, message: e.message };
      renderSettingsMessage();
      toast('Не удалось сохранить: ' + e.message, 'err');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = ico('shield') + '<span>Сохранить и проверить</span>';
      }
    }
  }

  async function dashTestMessage() {
    if (state.dashTestSending) return;
    state.dashTestSending = true;
    state.dashTestResult = null;
    const btn = $('dashTestBtn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span><span>Отправляем…</span>';
    }
    renderDashTestResult();
    try {
      await api('/api/test-message', { method: 'POST', body: {} });
      state.dashTestResult = { ok: true, message: 'Тестовое сообщение отправлено в Telegram — проверьте телефон.' };
      toast('Тестовое сообщение отправлено', 'ok');
    } catch (e) {
      state.dashTestResult = { ok: false, message: e.message };
      toast('Не удалось отправить: ' + e.message, 'err');
    } finally {
      state.dashTestSending = false;
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = ico('send') + '<span>Тест в Telegram</span>';
      }
      renderDashTestResult();
    }
  }

  function openUninstallModal() {
    openModal(
      '<div class="modal-icon danger">' + ico('trash') + '</div>' +
      '<div class="modal-title">Удалить OpenCode TG Bridge?</div>' +
      '<div class="modal-text">Будут выполнены следующие действия:</div>' +
      '<ul class="modal-list">' +
      '<li>мост будет остановлен, процесс туннеля завершён;</li>' +
      '<li>каталог <span class="mono">~/.config/opencode/tg-bridge</span> удалён полностью — включая <span class="mono">.env</span>, <span class="mono">backups/</span>, <span class="mono">state.json</span> и <span class="mono">bridge.log</span>;</li>' +
      '<li>плагин автозапуска <span class="mono">~/.config/opencode/plugins/tg-autostart.ts</span> будет удалён;</li>' +
      '<li>ярлыки с Рабочего стола и из меню «Пуск» будут удалены;</li>' +
      '<li>запись в «Установленных приложениях» Windows (реестр <span class="mono">HKCU</span>) будет удалена;</li>' +
      '<li>папка <span class="mono">%LOCALAPPDATA%\\Programs\\OpenCodeTGBridge</span> будет удалена после закрытия окна.</li>' +
      '</ul>' +
      '<div class="modal-warn">' + ico('alert') + '<span>Действие необратимо. Резервные копии файлов и настройки бота сохранены не будут.</span></div>' +
      '<div class="modal-actions">' +
      '<button class="btn btn-danger btn-block" type="button" id="confirmUninstallBtn">' + ico('trash') + '<span>Удалить безвозвратно</span></button>' +
      '<button class="btn btn-secondary btn-block" type="button" data-modal-close="1">Отмена</button>' +
      '</div>'
    );
  }

  async function confirmUninstall() {
    const btn = $('confirmUninstallBtn');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span><span>Удаляем…</span>';
    }
    try {
      await api('/api/uninstall', { method: 'POST', body: {} });
      closeModal();
      toast('OpenCode TG Bridge полностью удалён', 'ok');
      await resetAfterUninstall();
    } catch (e) {
      closeModal();
      toast('Не удалось удалить: ' + e.message, 'err');
    }
  }

  async function resetAfterUninstall() {
    state.telegramInitialized = false;
    state.telegram = { token: '', userId: '', bot: null, verified: false, verifiedToken: '', verifiedUserId: '', verifying: false, error: '' };
    state.modeChoice = 'auto';
    state.furthest = 0;
    state.port = 4097;
    state.installToSystem = true;
    state.desktopShortcut = true;
    state.installing = false;
    state.installError = '';
    state.installResultShown = false;
    state.testResult = null;
    state.settingsResult = null;
    state.dashTestResult = null;
    state.systemBusy = '';
    state.systemMsg = null;
    state.systemSig = '';
    state.allowDashboardUninstalled = false;
    state.uninstallRequested = false;
    state.lastStepsRef = null;
    state.furthest = 0;
    try {
      await refreshOverview({ fresh: true });
    } catch {}
    enterWizard(0);
  }

  // -------------------------------------------------------------------------
  // Навигация мастера
  // -------------------------------------------------------------------------
  function goStep(n) {
    if (state.mode !== 'wizard' || state.installing) return;
    if (n < 0 || n > 3 || n === state.step) return;
    if (n > state.step && n > state.furthest && n !== state.step + 1) return;
    state.stepDir = n > state.step ? 'forward' : 'back';
    state.step = n;
    state.furthest = Math.max(state.furthest, n);
    if (n === 3) {
      state.installing = Boolean(state.overview && state.overview.install && state.overview.install.active);
      state.installError = '';
    }
    renderSidebarWizard();
    renderWizardStep();
    renderFooterWizard();
    const sc = $('mainScroll');
    if (sc) sc.scrollTop = 0;
  }

  function renderWizardStep() {
    setWizardHeader();
    if (state.step === 0) renderStepDiagnostics();
    else if (state.step === 1) renderStepTelegram();
    else if (state.step === 2) renderStepMode();
    else if (state.step === 3) renderStepInstall();
  }

  function enterWizard(step) {
    state.mode = 'wizard';
    $('app').classList.add('mode-wizard');
    $('app').classList.remove('mode-dashboard');
    closeBridgeEvents();
    const ov = state.overview;
    if (ov) {
      state.modeChoice = (ov.wizard && ov.wizard.mode) || 'auto';
      if (ov.wizard && ov.wizard.port && !state.overview.install.active) state.port = Number(ov.wizard.port) || 4097;
      if (!state.telegramInitialized) {
        state.furthest = ov.wizard && ov.wizard.verifiedAt && ov.wizard.bot ? 2 : 0;
      }
    }
    state.step = typeof step === 'number' ? step : 0;
    if (state.step === 3) state.furthest = Math.max(state.furthest, 3);
    state.stepDir = 'forward';
    $('terminalPanel').classList.remove('hidden');
    $('footerBar').classList.remove('hidden');
    setTerminalCollapsed(false);
    renderSidebarWizard();
    renderWizardStep();
    renderFooterWizard();
    connectInstallerEvents();
    const sc = $('mainScroll');
    if (sc) sc.scrollTop = 0;
  }

  function handleFooterAction(action) {
    if (action === 'back') goStep(state.step - 1);
    else if (action === 'next') {
      if (state.step === 1 && !state.telegram.verified) {
        toast('Сначала проверьте и привяжите бота', 'err');
        return;
      }
      if (state.step < 3) {
        if (state.step === 2) api('/api/mode', { method: 'POST', body: { mode: state.modeChoice } }).catch(() => {});
        goStep(state.step + 1);
      }
    } else if (action === 'install') {
      startInstall();
    } else if (action === 'dashboard') {
      enterDashboard();
    }
  }

  function applyWizardLive(ov, prev) {
    const diag = ov.diagnostics || [];
    const sig = JSON.stringify(diag.map((d) => [d.id, d.ok, d.status, d.version, d.detail, d.action]));
    const diagChanged = sig !== state.diagSignature;
    state.diagSignature = sig;

    if (state.step === 0 && !state.toolInstalling && !state.diagBusy && diagChanged) {
      renderDiagCards();
      updateSidebarStatuses();
      setWizardHeader();
      renderFooterWizard();
    }
    if (state.step === 2) {
      const cf = diagById(ov, 'cloudflared');
      const note = $('autoCfNote');
      if (note) {
        note.innerHTML = ico('info') + '<span>' + (cf && cf.ok ? 'cloudflared ' + esc(cf.version || '') + ' найден — туннель поднимется автоматически.' : 'cloudflared не найден — будет использован резервный SSH Pinggy (нужен ssh из Windows).') + '</span>';
      }
      const { primary, tail } = localIpInfo(ov);
      const hint = $('localIpHint');
      if (hint) {
        const localNote = primary
          ? 'Локальный IP: <span class="mono accent-text">' + esc(primary) + '</span> · мост будет слушать <span class="mono">0.0.0.0</span>' + (tail.length ? ' · Tailscale: <span class="mono">' + esc(tail.join(', ')) + '</span>' : '')
          : 'Локальный IP не определён — проверьте подключение к сети.';
        hint.innerHTML = ico('wifi') + '<span>' + localNote + '</span>';
      }
    }
    if (state.step === 3) {
      const active = Boolean(ov.install && ov.install.active);
      if (active && !state.installing) {
        state.installing = true;
        renderWizardStep();
        renderFooterWizard();
      } else if (!active && state.installing) {
        // Страница была перезагружена или событие install-done не пришло
        state.installing = false;
        if (ov.installed) {
          renderWizardStep();
          renderSidebarWizard();
        } else {
          updateInstallChecklist(null, ov.install && ov.install.lastError);
        }
        renderFooterWizard();
      } else if (ov.installed && !state.installing) {
        if (!$('installResult') && state.step === 3) {
          renderStepInstall();
          renderSidebarWizard();
          renderFooterWizard();
        } else {
          updateInstallResult(ov);
        }
      } else if (state.installing && $('installChecklist')) {
        updateInstallChecklist(ov.install && ov.install.steps);
      }
    }
    updateSidebarStatuses();
  }

  // -------------------------------------------------------------------------
  // Делегированные события
  // -------------------------------------------------------------------------
  function bindEvents() {
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (!(t instanceof Element)) return;

      const copyBtn = t.closest('[data-copy]');
      if (copyBtn) {
        e.preventDefault();
        handleCopyButton(copyBtn).catch(() => {});
        return;
      }
      const stepBtn = t.closest('[data-step]');
      if (stepBtn) {
        const idx = Number(stepBtn.getAttribute('data-step'));
        if (stepBtn.disabled) return;
        if (idx >= 0 && idx <= state.furthest && idx !== state.step && !state.installing) goStep(idx);
        return;
      }
      const sideDash = t.closest('[data-side-dash]');
      if (sideDash) {
        enterDashboard();
        return;
      }
      const sideWizard = t.closest('[data-side-wizard]');
      if (sideWizard) {
        enterWizard(0);
        return;
      }
      const sideNav = t.closest('[data-side-nav]');
      if (sideNav) {
        const id = sideNav.getAttribute('data-side-nav');
        const target = $(id);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        document.querySelectorAll('[data-side-nav]').forEach((x) => x.classList.toggle('active', x === sideNav));
        return;
      }
      const footerBtn = t.closest('[data-footer-action]');
      if (footerBtn) {
        handleFooterAction(footerBtn.getAttribute('data-footer-action'));
        return;
      }
      const installBtn = t.closest('[data-install-tool]');
      if (installBtn) {
        installTool(installBtn.getAttribute('data-install-tool'));
        return;
      }
      const modeBtn = t.closest('[data-mode-choice]');
      if (modeBtn) {
        selectMode(modeBtn.getAttribute('data-mode-choice'));
        return;
      }
      if (t.closest('#verifyBotBtn')) {
        verifyTelegram();
        return;
      }
      if (t.closest('#tgTokenEye')) {
        const inp = $('tgToken');
        if (inp) {
          const show = inp.type === 'password';
          inp.type = show ? 'text' : 'password';
          const btn = $('tgTokenEye');
          if (btn) {
            btn.innerHTML = ico(show ? 'eyeOff' : 'eye');
            btn.setAttribute('aria-label', show ? 'Скрыть токен' : 'Показать токен');
          }
        }
        return;
      }
      if (t.closest('#dashTokenEye')) {
        const inp = $('dashToken');
        if (inp) {
          const show = inp.type === 'password';
          inp.type = show ? 'text' : 'password';
          const btn = $('dashTokenEye');
          if (btn) {
            btn.innerHTML = ico(show ? 'eyeOff' : 'eye');
            btn.setAttribute('aria-label', show ? 'Скрыть токен' : 'Показать токен');
          }
        }
        return;
      }
      if (t.closest('#testMsgBtn')) {
        sendTestMessage();
        return;
      }
      if (t.closest('#openDashBtn')) {
        enterDashboard();
        return;
      }
      if (t.closest('#headRefreshBtn')) {
        if (state.diagBusy || state.toolInstalling) return;
        state.diagBusy = true;
        setWizardHeader();
        renderDiagCards();
        refreshDiagnostics()
          .catch((err) => toast('Не удалось проверить систему: ' + err.message, 'err'))
          .finally(async () => {
            state.diagBusy = false;
            try {
              await refreshOverview({ fresh: true });
            } catch {}
            if (state.step === 0) {
              renderDiagCards();
              setWizardHeader();
              renderFooterWizard();
              renderSidebarWizard();
            }
          });
        return;
      }
      const dashAction = t.closest('[data-dash-action]');
      if (dashAction) {
        dashBridgeAction(dashAction.getAttribute('data-dash-action'));
        return;
      }
      if (t.closest('#dashSaveBtn')) {
        saveDashboardSettings();
        return;
      }
      if (t.closest('#dashTestBtn')) {
        dashTestMessage();
        return;
      }
      if (t.closest('#dashCreateDesktopShortcut')) {
        dashSystemAction('desktop');
        return;
      }
      if (t.closest('#dashAddStartMenu')) {
        dashSystemAction('startmenu');
        return;
      }
      if (t.closest('#dashInstallSystem')) {
        dashSystemAction('install');
        return;
      }
      if (t.closest('#uninstallBtn')) {
        openUninstallModal();
        return;
      }
      if (t.closest('#confirmUninstallBtn')) {
        confirmUninstall();
        return;
      }
      if (t.closest('[data-modal-close]')) {
        closeModal();
        return;
      }
      if (t.closest('#bridgeLogClear')) {
        state.bridgeLogLines = [];
        const body = $('bridgeLogBody');
        if (body) body.innerHTML = '';
        updateBridgeLogCount();
        return;
      }
      if (t.closest('#bridgeLogFollow')) {
        state.followLog = !state.followLog;
        const b = $('bridgeLogFollow');
        if (b) {
          b.textContent = 'Следовать: ' + (state.followLog ? 'вкл' : 'выкл');
          b.classList.toggle('off', !state.followLog);
        }
        if (state.followLog) {
          const body = $('bridgeLogBody');
          if (body) body.scrollTop = body.scrollHeight;
        }
        return;
      }
      if (t.closest('#terminalClear')) {
        const body = $('terminalBody');
        if (body) body.innerHTML = '';
        return;
      }
      if (t.closest('#terminalToggle')) {
        setTerminalCollapsed(!state.terminalCollapsed);
        return;
      }
      const openUrl = t.closest('[data-open-url]');
      if (openUrl) {
        const u = openUrl.getAttribute('data-open-url');
        if (u) window.open(u, '_blank', 'noopener');
        return;
      }
    });

    document.addEventListener('input', (e) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement)) return;
      if (t.id === 'tgToken') {
        state.telegram.token = t.value;
        state.telegram.error = '';
        const stillVerified = state.telegram.verified && t.value.trim() === state.telegram.verifiedToken && String(state.telegram.userId).trim() === state.telegram.verifiedUserId;
        state.telegram.verified = stillVerified;
        updateTelegramUi();
        renderFooterWizard();
      } else if (t.id === 'tgUserId') {
        state.telegram.userId = t.value;
        state.telegram.error = '';
        const stillVerified = state.telegram.verified && t.value.trim() === state.telegram.verifiedUserId && state.telegram.token.trim() === state.telegram.verifiedToken;
        state.telegram.verified = stillVerified;
        updateTelegramUi();
        renderFooterWizard();
      } else if (t.id === 'portInput') {
        state.port = t.value.replace(/[^\d]/g, '');
        if (t.value !== state.port) t.value = state.port;
      } else if (t.id === 'dashToken' || t.id === 'dashUserId') {
        state.settingsDirty = true;
      }
    });

    document.addEventListener('change', (e) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement)) return;
      if (t.id === 'optInstallSystem') {
        state.installToSystem = Boolean(t.checked);
      } else if (t.id === 'optDesktopShortcut') {
        state.desktopShortcut = Boolean(t.checked);
      } else {
        return;
      }
      const label = t.closest('.check-option');
      if (label) label.classList.toggle('checked', Boolean(t.checked));
      const steps = initialStepsClient();
      const count = $('installStepsCount');
      if (count) count.textContent = steps.length + ' автоматических шагов';
      updateInstallChecklist(steps, state.installError || '');
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('modalRoot').classList.contains('hidden')) closeModal();
    });
  }

  // -------------------------------------------------------------------------
  // Старт
  // -------------------------------------------------------------------------
  function showFatal(message) {
    const root = $('viewRoot');
    if (root) {
      root.innerHTML =
        '<section class="step-panel"><div class="card fatal-card"><div class="fatal-ico">' + ico('alert') + '</div>' +
        '<div class="section-title">Мастер не может продолжить</div><p class="section-desc">' + esc(message) + '</p></div></section>';
    }
    const bar = $('footerBar');
    if (bar) {
      bar.classList.remove('hidden');
      bar.innerHTML = '<div class="footer-info">Перезапустите Start-Installer.bat</div><div class="footer-actions"></div>';
    }
  }

  async function init() {
    const params = new URLSearchParams(window.location.search);
    state.token = params.get('t') || '';
    bindEvents();
    if (!state.token) {
      showFatal('В адресе нет токена запуска. Откройте мастер через Start-Installer.bat или ярлык OpenCode TG Bridge.');
      return;
    }
    $('viewRoot').innerHTML = '<div class="boot-loading"><span class="spinner"></span><span>Проверяем систему…</span></div>';
    $('headEyebrow').textContent = 'OPENCODE TG BRIDGE';
    $('headTitle').textContent = 'Загрузка…';
    $('headSubtitle').textContent = 'Проверяем окружение и состояние установки';
    try {
      await refreshOverview({ fresh: true });
    } catch (e) {
      showFatal(e && e.message ? e.message : 'Не удалось связаться с локальным сервером мастера.');
      return;
    }
    const ov = state.overview;
    if (ov && ov.version) $('brandVersion').textContent = 'v' + ov.version;
    state.modeChoice = (ov.wizard && ov.wizard.mode) || 'auto';
    state.port = Number(ov.wizard && ov.wizard.port) || 4097;
    state.furthest = ov.installed ? 3 : ov.wizard && ov.wizard.verifiedAt && ov.wizard.bot ? 2 : 0;
    if (ov.install && ov.install.active) state.installing = true;
    $('app').classList.remove('is-loading');
    connectInstallerEvents();
    const modeParam = params.get('mode') || '';
    const wantWizard = modeParam === 'wizard';
    const wantUninstall = modeParam === 'uninstall' || Boolean(ov.launch && ov.launch.uninstall);
    if (wantUninstall) {
      state.uninstallRequested = true;
      state.allowDashboardUninstalled = true;
      enterDashboard({ force: true });
      setTimeout(() => {
        const danger = $('dashDanger');
        if (danger) danger.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (!state.installing) openUninstallModal();
      }, 350);
    } else if (ov.installed && !wantWizard) enterDashboard();
    else enterWizard(ov.installed ? 3 : state.furthest >= 2 && ov.wizard && ov.wizard.verifiedAt ? 2 : 0);
    // Пульс сервера: сервер мастера сам завершится через несколько минут после закрытия окна
    setInterval(() => {
      api('/api/ping').catch(() => {});
    }, 15000);
    state.pollTimer = setInterval(pollOverview, 2200);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
