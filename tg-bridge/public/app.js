/* OpenCode Bridge — мобильное PWA (Telegram Mini App + Safari) */
(function () {
  'use strict';

  // =========================================================================
  // Утилиты
  // =========================================================================
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isTouch = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || 'ontouchstart' in window;
  const isStandalone = (window.navigator.standalone === true) || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

  // Telegram Mini App: initData доступен в hash (tgWebAppData) сразу, без загрузки внешнего SDK.
  // telegram-web-app.js (telegram.org) часто заблокирован в РФ, поэтому он грузится асинхронно и необязателен.
  function extractHashInitData() {
    try {
      const raw = String(window.location.hash || '').replace(/^#/, '');
      if (!raw) return '';
      const params = new URLSearchParams(raw);
      return params.get('tgWebAppData') || '';
    } catch (e) { return ''; }
  }
  const hashInitData = extractHashInitData();
  const likelyTelegram = Boolean(hashInitData) || /Telegram/i.test(navigator.userAgent || '') || typeof window.TelegramWebviewProxy !== 'undefined';
  let tg = (window.Telegram && window.Telegram.WebApp) ? window.Telegram.WebApp : null;
  let initData = (tg && tg.initData) ? tg.initData : hashInitData;
  let tgSdkRequested = false;
  function ensureTelegramSdk() {
    if (tg || tgSdkRequested || !likelyTelegram) return;
    tgSdkRequested = true;
    const s = document.createElement('script');
    s.src = 'https://telegram.org/js/telegram-web-app.js';
    s.async = true;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const sdk = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
      if (!sdk) return;
      tg = sdk;
      if (sdk.initData) initData = sdk.initData;
      try {
        sdk.ready(); sdk.expand();
        if (sdk.setHeaderColor) sdk.setHeaderColor('#0A0A0B');
        if (sdk.setBackgroundColor) sdk.setBackgroundColor('#0A0A0B');
        if (sdk.disableVerticalSwipes) sdk.disableVerticalSwipes();
      } catch (e) {}
    };
    s.onload = finish;
    s.onerror = finish;
    setTimeout(finish, 3500);
    document.head.appendChild(s);
  }

  function humanSize(n) {
    n = Number(n);
    if (!isFinite(n) || n < 0) return '?';
    if (n < 1024) return Math.round(n) + ' Б';
    const units = ['КБ', 'МБ', 'ГБ', 'ТБ'];
    let v = n, i = -1;
    do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
    return v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2) + ' ' + units[i];
  }
  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmtTime(ms) {
    if (!ms) return '';
    const d = new Date(Number(ms));
    if (isNaN(d.getTime())) return '';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtShort(ms) {
    if (!ms) return '';
    const d = new Date(Number(ms));
    if (isNaN(d.getTime())) return '';
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return 'сегодня ' + fmtTime(ms);
    return pad2(d.getDate()) + '.' + pad2(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + fmtTime(ms);
  }
  function relTime(ms) {
    const t = Number(ms);
    if (!t) return '';
    const diff = Math.max(0, Date.now() - t);
    const min = Math.floor(diff / 60000);
    if (min < 1) return 'только что';
    if (min < 60) return min + ' мин назад';
    const h = Math.floor(min / 60);
    if (h < 24) return h + ' ч назад';
    const d = Math.floor(h / 24);
    if (d < 30) return d + ' дн назад';
    const dt = new Date(t);
    return pad2(dt.getDate()) + '.' + pad2(dt.getMonth() + 1) + '.' + dt.getFullYear();
  }
  function basename(p) {
    const s = String(p || '').replace(/[\\/]+$/, '');
    const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return i >= 0 ? s.slice(i + 1) : s;
  }
  function dirname(p) {
    const s = String(p || '').replace(/[\\/]+$/, '');
    const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    if (i < 0) return '';
    if (i === 0) return '/';
    if (/^[A-Za-z]:[\\/]?$/.test(s.slice(0, i + 1))) return s.slice(0, i + 1);
    return s.slice(0, i);
  }
  function joinPath(dir, name) {
    const d = String(dir || '');
    if (!d) return name;
    if (d.endsWith('\\') || d.endsWith('/')) return d + name;
    const sep = (d.includes('\\') || /^[A-Za-z]:/.test(d)) ? '\\' : '/';
    return d + sep + name;
  }
  function samePathLoose(a, b) {
    if (!a || !b) return false;
    const norm = (p) => String(p).replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
    return norm(a) === norm(b);
  }
  function extOf(name) {
    const s = String(name || '').toLowerCase();
    const i = s.lastIndexOf('.');
    return i > 0 ? s.slice(i + 1) : '';
  }
  // Минималистичные монохромные SVG-иконки (наследуют currentColor)
  const SVG_PATHS = {
    image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-4.5-4.5L7 20"/>',
    archive: '<path d="M4 7.5L12 3l8 4.5v9L12 21l-8-4.5z"/><path d="M4 7.5L12 12l8-4.5M12 12v9"/>',
    audio: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
    video: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.5l4.5 2.5-4.5 2.5z"/>',
    pdf: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M8.5 13h7M8.5 16.5h5"/>',
    doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 15.5h6M9 9h2"/>',
    sheet: '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M3.5 9.5h17M3.5 14.5h17M9.5 4v16"/>',
    code: '<path d="M8.5 8L4.5 12l4 4M15.5 8l4 4-4 4M13.5 5.5l-3 13"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
    folder: '<path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.2l2 2H18a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5z"/>',
    drive: '<rect x="3.5" y="6" width="17" height="12" rx="2.5"/><path d="M3.5 13.5h17"/><circle cx="7.5" cy="15.5" r="0.6" fill="currentColor"/><path d="M12 9.5h4.5"/>',
    read: '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v13a2 2 0 0 0-2-1.5H5.5A1.5 1.5 0 0 1 4 16z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v13a2 2 0 0 1 2-1.5h4.5A1.5 1.5 0 0 0 20 16z"/>',
    edit: '<path d="M4 20l4.2-1 10.3-10.3a2 2 0 0 0 0-2.8l-.4-.4a2 2 0 0 0-2.8 0L5 15.8z"/><path d="M13 7l4 4"/>',
    write: '<path d="M6 3h8l4 4v6M6 3v18h7"/><path d="M14 3v4h4M17 15v6M14 18h6"/>',
    bash: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 9.5l3 2.5-3 2.5M12.5 15H17"/>',
    grep: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
    web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    task: '<path d="M12 3l8 4.5-8 4.5-8-4.5z"/><path d="M4 12l8 4.5 8-4.5M4 16.5L12 21l8-4.5"/>',
    todo: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8.5 12.2l2.5 2.5 4.5-5"/>',
    tool: '<path d="M14.5 6.5a4 4 0 0 0-5.2 5.2L4 17l3 3 5.3-5.3a4 4 0 0 0 5.2-5.2l-2.6 2.6-2.4-.6-.6-2.4z"/>',
    spark: '<path d="M11 3.5l1.7 4.8 4.8 1.7-4.8 1.7L11 16.5l-1.7-4.8L4.5 10l4.8-1.7z"/><path d="M18.5 15l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7z"/>',
    lock: '<rect x="4.5" y="10" width="15" height="10.5" rx="2.5"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/>',
    home: '<path d="M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z"/><path d="M9.5 20.5v-6h5v6"/>',
    desktop: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8.5 20h7M12 16.5V20"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.2M12 18.3v2.2M3.5 12h2.2M18.3 12h2.2M6 6l1.6 1.6M16.4 16.4L18 18M18 6l-1.6 1.6M7.6 16.4L6 18"/>',
    trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5"/>',
    download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>',
    upload: '<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 19.5h14"/>',
    folderOpen: '<path d="M3.5 8V6.5A2 2 0 0 1 5.5 4.5h3.2l2 2H17a2 2 0 0 1 2 2V10"/><path d="M3.5 10h17l-1.8 8.2a1.8 1.8 0 0 1-1.8 1.3H6.1a1.8 1.8 0 0 1-1.8-1.3z"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    box: '<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>',
    save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
    bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
    shield: '<path d="M12 3.5l7 2.8v5.4c0 4.2-2.8 7.3-7 8.8-4.2-1.5-7-4.6-7-8.8V6.3z"/><path d="M9 12l2.2 2.2L15.2 10"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2 1-1.2 1.8"/><circle cx="12" cy="16.8" r="0.6" fill="currentColor"/>',
    alert: '<path d="M12 4l8.5 15h-17z"/><path d="M12 10v4.5"/><circle cx="12" cy="16.8" r="0.6" fill="currentColor"/>',
    pin: '<path d="M20 11.5l-7.8 7.8a4.6 4.6 0 0 1-6.5-6.5l8-8a3 3 0 0 1 4.3 4.3l-8 8a1.4 1.4 0 0 1-2-2l7.2-7.2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4.5V9h-4.5"/>',
    smartphone: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M10.5 18h3"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z"/>',
    folderPlus: '<path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h3.2l2 2H18a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5z"/><path d="M12 10.5v5M9.5 13h5"/>',
    arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  };
  function svgIcon(name, cls) {
    const body = SVG_PATHS[name] || SVG_PATHS.file;
    return '<svg class="ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }
  // Иконки закладок приходят с сервера именами (home/desktop/folder/settings); старые эмодзи тоже поддерживаем
  const BOOKMARK_ICON_ALIASES = { '🏠': 'home', '🖥️': 'desktop', '🖥': 'desktop', '📁': 'folder', '⚙️': 'settings', '⚙': 'settings' };
  function bookmarkIcon(icon) {
    const name = SVG_PATHS[icon] ? icon : (BOOKMARK_ICON_ALIASES[icon] || 'folder');
    return svgIcon(name);
  }
  function fileIcon(name) {
    const e = extOf(name);
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'heic'].includes(e)) return svgIcon('image');
    if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz'].includes(e)) return svgIcon('archive');
    if (['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'].includes(e)) return svgIcon('audio');
    if (['mp4', 'mkv', 'mov', 'avi', 'webm'].includes(e)) return svgIcon('video');
    if (['pdf'].includes(e)) return svgIcon('pdf');
    if (['doc', 'docx', 'rtf', 'odt'].includes(e)) return svgIcon('doc');
    if (['xls', 'xlsx', 'csv', 'ods'].includes(e)) return svgIcon('sheet');
    if (['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'json', 'md', 'html', 'css', 'sh', 'ps1', 'bat', 'cmd', 'yml', 'yaml', 'xml', 'sql', 'c', 'cpp', 'h', 'hpp', 'java', 'go', 'rs', 'php', 'ini', 'toml', 'env'].includes(e)) return svgIcon('code');
    return svgIcon('file');
  }
  function prettyProvider(id) {
    const map = { 'opencode-go': 'OpenCode Go', opencode: 'OpenCode', anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', openrouter: 'OpenRouter' };
    return map[id] || id;
  }
  // Короткое имя модели для узкого селекта в композере: убираем только длинный числовой суффикс версии
  function modelDisplayName(name, id) {
    let s = String(name || id || '').trim();
    s = s.replace(/\s+\d{3,4}$/, '');
    return s || String(id || '');
  }
  function debounce(fn, ms) { let t = null; return function () { const args = arguments; clearTimeout(t); t = setTimeout(() => fn.apply(null, args), ms); }; }

  // =========================================================================
  // Тактильная отдача (Telegram WebApp Haptics + безопасный fallback для Safari)
  // =========================================================================
  function getTelegramHaptics() {
    try {
      const sdk = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
      if (sdk && sdk.HapticFeedback) return sdk.HapticFeedback;
    } catch (e) {}
    return null;
  }
  function vibrateFallback(pattern) {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        const ok = navigator.vibrate(pattern);
        return Boolean(ok);
      }
    } catch (e) {}
    return false;
  }
  /** Лёгкий тактильный отклик: переключение вкладок, открытие файлов, нажатия кнопок. */
  function hapticImpact(style) {
    const s = style || 'light';
    try {
      const h = getTelegramHaptics();
      if (h && typeof h.impactOccurred === 'function') { h.impactOccurred(s); return; }
    } catch (e) {}
    // Safari / обычный браузер: navigator.vibrate отсутствует на iOS — тихий no-op
    vibrateFallback(s === 'heavy' || s === 'medium' ? 14 : 8);
  }
  /** Уведомительный отклик: сохранение файла, разрешение права OpenCode. */
  function hapticNotify(type) {
    const t = type || 'success';
    try {
      const h = getTelegramHaptics();
      if (h && typeof h.notificationOccurred === 'function') { h.notificationOccurred(t); return; }
    } catch (e) {}
    vibrateFallback(t === 'error' ? [18, 40, 18] : (t === 'warning' ? [12, 30, 12] : [10, 30, 14]));
  }
  function hapticSelection() {
    try {
      const h = getTelegramHaptics();
      if (h && typeof h.selectionChanged === 'function') { h.selectionChanged(); return; }
    } catch (e) {}
  }

  // =========================================================================
  // Состояние
  // =========================================================================
  const state = {
    authed: false,
    mode: 'opencode',
    status: null,
    notifications: {
      permissions: false,
      taskCompleted: true,
      userInputRequired: true,
      errors: true,
      onlyWhenWebAppClosed: false,
    },
    notificationsLoaded: false,
    notificationsSaving: new Set(),
    opencode: {
      projects: [],
      providers: [],
      agents: [],
      defaultAgent: 'build',
      selectedAgent: null,
      models: [],
      defaultModel: null,
      modelSelection: null,
      variantSelection: '',
      modelPushPending: 0,
      sessions: [],
      sessionsDirectory: null,
      nextCursor: null,
      sessionsLoading: false,
      session: null,
      messages: [],
      messagesKey: '',
      running: false,
      sending: false,
      live: null,
      reconcileTimer: null,
      streamAbort: null,
      streamConnected: false,
      streamSessionID: null,
      streamReconnectTimer: null,
      streamReconnectAttempts: 0,
      permissions: [],
      permissionsKey: '',
      replying: new Set(),
      refreshInFlight: null,
      lastRefreshAt: 0,
      forms: [],
      formsKey: '',
      formDrafts: {},
      formSubmitting: new Set(),
      sessionDiffs: [],
      systemNotice: null,
      // Скролл: явный флаг прилипания к низу + кнопка «Вниз»
      isPinnedToBottom: true,
      lastScrollTop: null,
      lastPinTop: null,
      lastScrollHeight: null,
      idleProbes: 0,
      // Очередь сообщений на время активной генерации
      promptQueue: [],
      queuePaused: false,
      queueTimer: null,
      queueSeq: 0,
      // Вложения композера (загрузка на мост и отправка в OpenCode)
      composerAttachments: [],
      attachSeq: 0,
    },
    files: {
      loaded: false,
      loading: false,
      initPromise: null,
      reqSeq: 0,
      isWindows: true,
      homeDir: '',
      bookmarks: [],
      drives: null,
      path: null,
      parent: null,
      entries: [],
      filter: '',
      upload: { active: false, queue: 0, index: 0, current: '', pct: 0 },
      editor: {
        open: false, path: null, name: '', binary: false, dirty: false, saving: false,
        cm: null, savedContent: '', imageUrl: null, entry: null, size: 0,
      },
    },
  };
  const openMap = new Map();
  const openPartIds = new Set();
  function openState(key, def) { return openMap.has(key) ? openMap.get(key) : def; }
  // Состояние open для частей сообщений (размышления, tool): храним в Set по part.id,
  // чтобы инкрементальные обновления никогда не схлопывали раскрытые блоки.
  function partOpenAttr(partId, def) {
    let isOpen;
    if (openMap.has(partId)) isOpen = Boolean(openMap.get(partId));
    else if (openPartIds.has(partId)) isOpen = true;
    else isOpen = Boolean(def);
    if (isOpen) openPartIds.add(partId);
    return isOpen ? ' open' : '';
  }

  // =========================================================================
  // Авторизация и API
  // =========================================================================
  function authHeaders(extra) {
    const h = Object.assign({}, extra || {});
    if (initData) h['X-Telegram-Init-Data'] = initData;
    return h;
  }

  async function api(path, opts) {
    opts = opts || {};
    const headers = authHeaders(opts.headers || {});
    const init = { method: opts.method || 'GET', headers: headers, credentials: 'same-origin' };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    const timeoutMs = opts.timeoutMs || 20000;
    const ctrl = new AbortController();
    init.signal = ctrl.signal;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let resp;
    let text;
    try {
      resp = await fetch(path, init);
      if (resp.status === 401) {
        if (!opts.noAuth) showLogin();
        const err = new Error('Требуется авторизация'); err.status = 401; throw err;
      }
      text = await resp.text();
    } catch (e) {
      if (e && e.status === 401) throw e;
      const err = new Error(ctrl.signal.aborted ? 'Сервер не отвечает (таймаут)' : 'Сеть недоступна: ' + e.message);
      err.network = true; throw err;
    } finally { clearTimeout(timer); }
    let data = null;
    try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { ok: false, error: text.slice(0, 300) }; }
    if (!resp.ok || (data && data.ok === false)) {
      const err = new Error((data && data.error) || ('HTTP ' + resp.status));
      err.status = resp.status; throw err;
    }
    return data;
  }

  function showLogin(message) {
    state.authed = false;
    $('appShell').classList.add('hidden');
    $('loginScreen').classList.remove('hidden');
    $('loginError').textContent = message || '';
    setTimeout(() => { try { $('loginKeyInput').focus(); } catch (e) {} }, 120);
  }

  async function submitLogin() {
    const input = $('loginKeyInput');
    const key = input.value.trim();
    const errEl = $('loginError');
    const btn = $('loginBtn');
    if (!key) { errEl.textContent = 'Введите ключ доступа'; return; }
    errEl.textContent = '';
    btn.disabled = true; btn.textContent = 'Проверка…';
    try {
      const resp = await fetch('/api/status?key=' + encodeURIComponent(key), { headers: { 'X-Access-Key': key } });
      if (!resp.ok) throw new Error(resp.status === 401 ? 'Неверный ключ доступа' : 'Ошибка сервера: HTTP ' + resp.status);
      // Сохраняем ключ в HttpOnly-cookie через штатный редирект сервера
      window.location.href = '/?key=' + encodeURIComponent(key);
    } catch (e) {
      errEl.textContent = e.message || 'Не удалось войти';
      btn.disabled = false; btn.textContent = 'Войти';
    }
  }

  // =========================================================================
  // Тосты и модальные окна
  // =========================================================================
  let toastTimer = null;
  function toast(message, kind) {
    const el = $('toast');
    el.textContent = String(message == null ? '' : message);
    el.className = 'show' + (kind ? ' ' + kind : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = ''; }, kind === 'err' ? 4200 : 2600);
  }

  async function copyTextToClipboard(text) {
    const value = String(text == null ? '' : text);
    if (!value) return false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch (e) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, value.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  let modalResolve = null;
  function openModal(html, setup) {
    return new Promise((resolve) => {
      modalResolve = resolve;
      const sheet = $('modalSheet');
      sheet.innerHTML = html;
      $('modalRoot').classList.remove('hidden');
      if (setup) setup(sheet);
    });
  }
  function closeModal(value) {
    $('modalRoot').classList.add('hidden');
    const sheet = $('modalSheet');
    delete sheet.dataset.cardSeq;
    sheet.innerHTML = '';
    const r = modalResolve;
    modalResolve = null;
    if (r) r(value);
  }

  function showPrompt(opts) {
    const title = esc(opts.title || '');
    const label = opts.label ? '<label class="label" for="modalInput">' + esc(opts.label) + '</label>' : '';
    const text = opts.text ? '<div class="modal-text">' + esc(opts.text) + '</div>' : '';
    const value = esc(opts.value == null ? '' : opts.value);
    const placeholder = esc(opts.placeholder || '');
    const confirmLabel = esc(opts.confirmLabel || 'OK');
    const html =
      '<div class="modal-title">' + title + '</div>' + text + label +
      '<input id="modalInput" class="input" type="' + esc(opts.inputType || 'text') + '" value="' + value + '" placeholder="' + placeholder + '" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">' +
      '<div id="modalError" class="modal-error"></div>' +
      '<div class="modal-actions"><button class="btn primary" id="modalOk" type="button">' + confirmLabel + '</button><button class="btn" id="modalCancel" type="button">Отмена</button></div>';
    return openModal(html, (sheet) => {
      const input = sheet.querySelector('#modalInput');
      const okBtn = sheet.querySelector('#modalOk');
      const cancelBtn = sheet.querySelector('#modalCancel');
      const errEl = sheet.querySelector('#modalError');
      const submit = () => {
        const v = input.value.trim();
        if (!v) { errEl.textContent = 'Введите значение'; input.focus(); return; }
        if (opts.validate) {
          const msg = opts.validate(v);
          if (msg) { errEl.textContent = msg; return; }
        }
        closeModal(v);
      };
      okBtn.addEventListener('click', submit);
      cancelBtn.addEventListener('click', () => closeModal(null));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
      setTimeout(() => {
        try {
          input.focus();
          if (opts.selectAll && input.value) { const dot = input.value.lastIndexOf('.'); if (dot > 0) input.setSelectionRange(0, dot); else input.select(); }
        } catch (e) {}
      }, 80);
    });
  }

  function showConfirm(opts) {
    const html =
      '<div class="modal-title">' + esc(opts.title || 'Подтвердите действие') + '</div>' +
      (opts.text ? '<div class="modal-text">' + esc(opts.text) + '</div>' : '') +
      '<div class="modal-actions">' +
      '<button class="btn ' + (opts.danger ? 'danger' : 'primary') + '" id="modalOk" type="button">' + esc(opts.confirmLabel || 'Подтвердить') + '</button>' +
      '<button class="btn" id="modalCancel" type="button">' + esc(opts.cancelLabel || 'Отмена') + '</button></div>';
    return openModal(html, (sheet) => {
      sheet.querySelector('#modalOk').addEventListener('click', () => closeModal(true));
      sheet.querySelector('#modalCancel').addEventListener('click', () => closeModal(false));
    }).then((v) => v === true);
  }

  function showActionSheet(opts) {
    let items = '';
    (opts.actions || []).forEach((a, i) => {
      items += '<button class="sheet-item' + (a.danger ? ' danger' : '') + '" type="button" data-action="' + i + '"' + (a.disabled ? ' disabled' : '') + '><span class="s-ico">' + (a.iconHtml || esc(a.icon || '•')) + '</span><span>' + esc(a.label) + '</span></button>';
    });
    const html =
      '<div class="modal-title">' + esc(opts.title || '') + '</div>' +
      (opts.subtitle ? '<div class="sheet-sub">' + esc(opts.subtitle) + '</div>' : '') +
      items + '<div class="modal-actions"><button class="btn" id="modalCancel" type="button">Отмена</button></div>';
    return openModal(html, (sheet) => {
      sheet.querySelectorAll('[data-action]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const a = opts.actions[Number(btn.getAttribute('data-action'))];
          closeModal(null);
          // Вызываем синхронно, чтобы сохранить user activation (важно для input[type=file] на iOS)
          if (a && a.onClick) a.onClick();
        });
      });
      sheet.querySelector('#modalCancel').addEventListener('click', () => closeModal(null));
    });
  }

  // =========================================================================
  // Подсветка кода и Markdown
  // =========================================================================
  const HLJS_MAP = {
    ts: 'typescript', typescript: 'typescript', tsx: 'typescript', jsx: 'javascript', js: 'javascript', javascript: 'javascript',
    mjs: 'javascript', cjs: 'javascript', py: 'python', python: 'python', sh: 'bash', shell: 'bash', zsh: 'bash', bash: 'bash',
    ps1: 'powershell', powershell: 'powershell', bat: 'dos', cmd: 'dos', batch: 'dos', json: 'json', jsonc: 'json', html: 'xml',
    xml: 'xml', svg: 'xml', css: 'css', scss: 'css', less: 'css', md: 'markdown', markdown: 'markdown', sql: 'sql', yaml: 'yaml',
    yml: 'yaml', c: 'c', h: 'c', cpp: 'cpp', 'c++': 'cpp', hpp: 'cpp', cs: 'csharp', csharp: 'csharp', java: 'java', go: 'go',
    golang: 'go', rust: 'rust', rs: 'rust', ini: 'ini', toml: 'ini', conf: 'ini', env: 'ini', properties: 'ini',
    dockerfile: 'dockerfile', docker: 'dockerfile', diff: 'diff', patch: 'diff', txt: 'plaintext', text: 'plaintext', plaintext: 'plaintext',
  };
  function mapCodeLang(lang) { const l = String(lang || '').toLowerCase().trim(); return HLJS_MAP[l] || l; }
  function codeBlockHtml(code, lang) {
    const label = String(lang || '').trim() || 'text';
    let highlighted;
    if (window.OCHljs) {
      if (lang && /^[a-z0-9+#_.-]+$/i.test(label)) highlighted = window.OCHljs.highlight(code, mapCodeLang(label));
      else if (!lang && code.length > 0 && code.length < 4000) highlighted = window.OCHljs.highlightAuto(code);
      else highlighted = esc(code);
    } else highlighted = esc(code);
    return '<div class="code-block"><div class="code-head"><span class="code-lang">' + esc(label) + '</span><button class="copy-btn" type="button">Копировать</button></div><pre><code class="hljs">' + highlighted + '</code></pre></div>';
  }

  function inlineMd(raw) {
    let s = String(raw == null ? '' : raw);
    const tokens = [];
    s = s.replace(/`([^`\n]+)`/g, (m, code) => {
      tokens.push('<code class="inline">' + esc(code) + '</code>');
      return '\u0001' + (tokens.length - 1) + '\u0001';
    });
    s = esc(s);
    // Ссылки [текст](url) — только безопасные схемы
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
      const u = url.replace(/&amp;/g, '&');
      if (!/^(https?:|mailto:)/i.test(u)) return m;
      return '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    });
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/(^|\s)_([^_\n]+)_(?=\s|[.,!?;:)]|$)/g, '$1<em>$2</em>');
    s = s.replace(/\u0001(\d+)\u0001/g, (m, i) => tokens[Number(i)] || '');
    return s;
  }

  function renderMarkdownText(text) {
    const lines = String(text || '').split('\n');
    let out = '';
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m;
      if ((m = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/))) {
        const lvl = Math.min(6, m[1].length);
        out += '<h' + lvl + '>' + inlineMd(m[2]) + '</h' + lvl + '>';
        i++; continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out += '<hr>'; i++; continue; }
      if (/^\s*>/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { buf.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        out += '<blockquote>' + renderMarkdownText(buf.join('\n')) + '</blockquote>';
        continue;
      }
      if (/^\s*[-*+]\s+/.test(line)) {
        let items = '';
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items += '<li>' + inlineMd(lines[i].replace(/^\s*[-*+]\s+/, '')) + '</li>';
          i++;
        }
        out += '<ul>' + items + '</ul>';
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        let items = '';
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          items += '<li>' + inlineMd(lines[i].replace(/^\s*\d+[.)]\s+/, '')) + '</li>';
          i++;
        }
        out += '<ol>' + items + '</ol>';
        continue;
      }
      const para = [line];
      i++;
      while (i < lines.length && lines[i].trim() &&
        !/^(#{1,6})\s+/.test(lines[i]) && !/^\s*>/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i]) &&
        !/^\s*([-*_])(\s*\1){2,}\s*$/.test(lines[i])) {
        para.push(lines[i]); i++;
      }
      out += '<p>' + inlineMd(para.join('\n')).replace(/\n/g, '<br>') + '</p>';
    }
    return out;
  }

  function renderMarkdown(src) {
    const lines = String(src == null ? '' : src).replace(/\r\n/g, '\n').split('\n');
    let html = '';
    let textBuf = [];
    let code = null;
    const flushText = () => {
      if (textBuf.length) {
        html += renderMarkdownText(textBuf.join('\n'));
        textBuf = [];
      }
    };
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (code) {
        if (/^\s*```\s*$/.test(line)) {
          html += codeBlockHtml(code.lines.join('\n'), code.lang);
          code = null;
        } else code.lines.push(line);
      } else if (/^\s*```/.test(line)) {
        flushText();
        const info = line.replace(/^\s*```/, '').trim();
        code = { lang: info.split(/\s+/)[0] || '', lines: [] };
      } else textBuf.push(line);
    }
    if (code) { flushText(); html += codeBlockHtml(code.lines.join('\n'), code.lang); }
    flushText();
    return html;
  }

  // =========================================================================
  // Диффы и инструменты
  // =========================================================================
  function diffStatusLabel(s) { return s === 'added' ? 'добавлен' : s === 'deleted' ? 'удалён' : 'изменён'; }

  function renderDiffBlock(d, key, defaultOpen) {
    const patch = String((d && d.patch) || '');
    const lines = patch.split('\n');
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    let body = '';
    for (const raw of lines) {
      let cls = 'd-ctx';
      if (raw.startsWith('@@')) cls = 'd-hunk';
      else if (raw.startsWith('+++') || raw.startsWith('---') || raw.startsWith('Index:') || raw.startsWith('===') || raw.startsWith('diff ') || raw.startsWith('\\')) cls = 'd-meta';
      else if (raw.startsWith('+')) cls = 'd-add';
      else if (raw.startsWith('-')) cls = 'd-del';
      body += '<span class="diff-line ' + cls + '">' + (esc(raw) || ' ') + '</span>';
    }
    const open = openState(key, Boolean(defaultOpen)) ? ' open' : '';
    const status = (d && d.status) || 'modified';
    const add = d && d.additions != null ? '<span class="diff-add">+' + esc(d.additions) + '</span>' : '';
    const del = d && d.deletions != null ? '<span class="diff-del">−' + esc(d.deletions) + '</span>' : '';
    return '<details class="diff-file" data-key="' + esc(key) + '"' + open + '>' +
      '<summary><span class="diff-name">' + esc((d && d.file) || 'файл') + '</span>' +
      '<span class="diff-status ' + esc(status) + '">' + diffStatusLabel(status) + '</span>' +
      '<span class="diff-stats">' + add + del + '</span></summary>' +
      '<div class="diff-body">' + (body || '<span class="diff-line d-meta">(пустой патч)</span>') + '</div></details>';
  }

  function toolIcon(name) {
    const n = String(name || '').toLowerCase();
    if (n === 'read') return svgIcon('read');
    if (n === 'edit' || n === 'multiedit' || n === 'patch' || n === 'apply_patch') return svgIcon('edit');
    if (n === 'write') return svgIcon('write');
    if (n === 'bash' || n === 'shell') return svgIcon('bash');
    if (n === 'grep' || n === 'glob' || n === 'list' || n === 'find') return svgIcon('grep');
    if (n === 'webfetch' || n === 'websearch' || n === 'web_search') return svgIcon('web');
    if (n === 'task' || n === 'agent') return svgIcon('task');
    if (n === 'todowrite' || n === 'todoread') return svgIcon('todo');
    return svgIcon('tool');
  }

  function safePrettyJson(text) {
    const s = String(text == null ? '' : text).trim();
    if (!s || s === '{}' || s === 'null') return '';
    try {
      return JSON.stringify(JSON.parse(s), null, 2);
    } catch (e) {
      return s;
    }
  }

  function toolBadgeHtml(tool, live) {
    const status = tool.status || 'unknown';
    if (status === 'completed') return '<span class="status-badge ok">готово</span>';
    if (status === 'error' || status === 'failed') return '<span class="status-badge err">ошибка</span>';
    return '<span class="status-badge run"><span class="spinner"></span>' + (live ? 'выполняется' : esc(status)) + '</span>';
  }

  function parseToolInput(tool) {
    if (!tool) return null;
    if (tool.input && typeof tool.input === 'object') return tool.input;
    if (typeof tool.input === 'string' && tool.input.trim()) {
      try { return JSON.parse(tool.input); } catch (e) { return { raw: tool.input }; }
    }
    if (typeof tool.inputText === 'string' && tool.inputText.trim()) {
      try { return JSON.parse(tool.inputText); } catch (e) { return { raw: tool.inputText }; }
    }
    return null;
  }
  function toolHint(tool) {
    const input = parseToolInput(tool);
    if (!input || typeof input !== 'object') return '';
    const raw = input.filePath || input.path || input.file || input.pattern || input.query || input.command || input.cmd || input.url || input.description || input.raw || '';
    let text = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    if (/[\\/]/.test(text) && !/^[a-z]+:\/\//i.test(text)) text = basename(text);
    return text.length > 40 ? text.slice(0, 39) + '…' : text;
  }
  function toolSummaryInnerHtml(tool, live) {
    const files = Array.isArray(tool.files) ? tool.files : [];
    const stats = files.length ? '<span class="tool-stats"> · ' + files.length + ' ' + (files.length === 1 ? 'файл' : 'файлов') + '</span>' : '';
    const hint = toolHint(tool);
    return '<span>' + toolIcon(tool.name) + '</span>' +
      '<span class="part-summary-text"><span class="tool-name">' + esc(tool.name || 'tool') + '</span>' + (hint ? '<span class="tool-hint">' + esc(hint) + '</span>' : '') + stats + '</span>' +
      toolBadgeHtml(tool, live);
  }

  function toolBodyInnerHtml(tool, key) {
    const files = Array.isArray(tool.files) ? tool.files : [];
    let body = '';
    let inputText = '';
    if (tool.input != null) {
      const raw = typeof tool.input === 'string' ? tool.input : JSON.stringify(tool.input);
      inputText = safePrettyJson(raw);
    } else if (tool.inputText) {
      inputText = String(tool.inputText).trim();
    }
    if (inputText) {
      body += '<div class="tool-section-title">Вход</div><pre class="tool-pre">' + esc(inputText.length > 5000 ? inputText.slice(0, 5000) + '\n…' : inputText) + '</pre>';
    }
    if (tool.error) {
      body += '<div class="tool-section-title">Ошибка</div><pre class="tool-pre tool-error">' + esc(tool.error) + '</pre>';
    }
    if (tool.output) {
      const out = String(tool.output);
      body += '<div class="tool-section-title">Результат</div><pre class="tool-pre tool-output">' + esc(out.length > 4000 ? out.slice(0, 4000) + '\n… (сокращено)' : out) + '</pre>';
    }
    files.forEach((d, i) => {
      body += renderDiffBlock(d, key + ':diff:' + i, true);
    });
    return body || '<div class="muted small">Нет данных</div>';
  }

  function renderToolHtml(tool, key, opts) {
    const status = tool.status || 'unknown';
    const files = Array.isArray(tool.files) ? tool.files : [];
    const live = Boolean(opts && opts.live);
    // В live-сообщении инструмент раскрыт по умолчанию всегда: быстрый инструмент может
    // завершиться (status=completed) ещё до первого рендера и иначе схлопнулся бы.
    const defaultOpen = live || files.length > 0 || status === 'error' || status === 'failed' || status === 'running' || status === 'streaming';
    const open = partOpenAttr(key, defaultOpen);
    return '<details class="part tool" data-part-id="' + esc(key) + '" data-key="' + esc(key) + '" data-status="' + esc(status) + '"' + open + '>' +
      '<summary>' + toolSummaryInnerHtml(tool, live) + '</summary>' +
      '<div class="part-body">' + toolBodyInnerHtml(tool, key) + '</div></details>';
  }

  function reasoningSummaryHtml(p, live) {
    const count = p.text ? ' · ' + p.text.length + ' симв.' : '';
    if (!live) return 'Размышления' + count;
    if (p.done) return 'Размышления' + count;
    return '<span class="spinner"></span><span>Размышления…</span>' + count;
  }

  function reasoningPartHtml(p, partId, live) {
    const open = partOpenAttr(partId, live ? !p.done : false);
    return '<details class="part thinking" data-part-id="' + esc(partId) + '" data-key="' + esc(partId) + '"' + open + '>' +
      '<summary>' + svgIcon('spark') + '<span class="part-summary-text">' + reasoningSummaryHtml(p, live) + '</span></summary>' +
      '<div class="part-body"><div class="thinking-body">' + esc(p.text || '') + '</div></div></details>';
  }

  // =========================================================================
  // Рендер сообщений OpenCode
  // =========================================================================
  function tokenSummary(t) {
    if (!t || typeof t !== 'object') return null;
    const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
    const cache = t.cache && typeof t.cache === 'object' ? t.cache : {};
    const input = num(t.input);
    const output = num(t.output);
    const reasoning = num(t.reasoning);
    const cacheRead = num(cache.read !== undefined ? cache.read : t.cacheRead);
    const cacheWrite = num(cache.write !== undefined ? cache.write : t.cacheWrite);
    return { input, output, reasoning, cacheRead, cacheWrite, total: input + output + reasoning + cacheRead + cacheWrite };
  }
  function assistantPlainText(m) {
    if (!m) return '';
    const parts = Array.isArray(m.parts) ? m.parts : [];
    const texts = parts.filter((p) => p && p.type === 'text' && p.text).map((p) => p.text);
    if (texts.length) return texts.join('\n\n').trim();
    return String(m.text || '').trim();
  }
  function reasoningLabelFor(m) {
    const op = state.opencode;
    const model = (m && m.model) || null;
    if (!model) return '';
    const found = (op.models || []).find((x) => x && x.providerID === model.providerID && x.id === (model.id || model.modelID));
    const hasVariants = Boolean(found && Array.isArray(found.variants) && found.variants.length);
    let variant = model.variant ? String(model.variant) : '';
    const sesModel = op.session && op.session.model;
    if (!variant && sesModel && sesModel.providerID === model.providerID && sesModel.id === model.id) variant = String(sesModel.variant || '');
    if (!variant) return '';
    if (variant === 'default') return hasVariants ? 'авто' : '';
    return variant;
  }
  function tokensPerSecond(m) {
    const tok = tokenSummary(m && m.tokens);
    const tm = m && m.timing;
    if (!tok || !tok.output || !tm) return null;
    const created = Number(tm.created) || 0;
    const firstToken = Number(tm.firstToken) || 0;
    const completed = Number(tm.completed) || 0;
    if (!created || !completed || completed <= created) return null;
    // Скорость генерации считаем от первого токена (без TTFT), если он есть и интервал заметный
    let start = created;
    if (firstToken > created && firstToken < completed && completed - firstToken >= 50) start = firstToken;
    return tok.output / ((completed - start) / 1000);
  }
  function formatSpeed(tps) {
    if (!Number.isFinite(tps) || tps <= 0) return '';
    if (tps >= 100) return Math.round(tps) + ' tok/s';
    return (Math.round(tps * 10) / 10).toFixed(1).replace(/\.0$/, '') + ' tok/s';
  }
  function tokenTitle(m) {
    const t = tokenSummary(m && m.tokens);
    if (!t) return '';
    const parts = ['input: ' + t.input, 'output: ' + t.output, 'reasoning: ' + t.reasoning, 'cache: ' + t.cacheRead + '/' + t.cacheWrite];
    if (m && m.cost != null && Number.isFinite(Number(m.cost))) parts.push('cost: $' + Number(m.cost).toFixed(4));
    return parts.join(' · ');
  }
  function assistantFootHtml(m, opts) {
    if (!m) return '';
    const live = Boolean(opts && opts.live);
    const speed = formatSpeed(tokensPerSecond(m));
    const reasoning = reasoningLabelFor(m);
    const text = assistantPlainText(m);
    const bits = [];
    if (reasoning) bits.push('<span class="msg-meta-item">Размышления: ' + esc(reasoning) + '</span>');
    if (speed) bits.push('<span class="msg-meta-item" title="' + esc(tokenTitle(m)) + '">' + esc(speed) + '</span>');
    if (!bits.length && !text) return '';
    let html = '<div class="msg-foot' + (bits.length ? '' : ' no-meta') + '">';
    if (bits.length) html += '<span class="msg-meta">' + bits.join('<span class="meta-dot">·</span>') + '</span>';
    if (text) {
      const attr = live ? 'data-copy-live="1"' : 'data-copy-msg="' + esc(m.id || '') + '"';
      html += '<button class="msg-copy" type="button" ' + attr + ' aria-label="Копировать ответ" title="Копировать ответ">' + svgIcon('copy') + '<span class="msg-copy-label">Копировать</span></button>';
    }
    return html + '</div>';
  }
  function assistantHeadHtml(model, agent, time, isLive) {
    const parts = [];
    if (agent) parts.push('<span class="agent-name">' + esc(agent) + '</span>');
    if (model && model.id) {
      const full = (model.providerID ? model.providerID + '/' : '') + model.id;
      parts.push('<span class="model-name" title="' + esc(full) + '">' + esc(model.id) + '</span>');
    }
    const t = time || (isLive ? 'сейчас' : '');
    if (t) parts.push('<span class="msg-time-inline">' + esc(t) + '</span>');
    return '<div class="msg-head">' + parts.join('<span class="meta-dot">·</span>') + '</div>';
  }

  // ---- Инкрементальный рендер сообщений (дифф по message.id / part.id) ----
  function makeEl(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = String(html || '').trim();
    return tpl.content.firstElementChild;
  }

  function markRowEnter(el) {
    if (!el || !el.classList) return;
    el.classList.add('msg-enter');
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.classList.remove('msg-enter');
      el.removeEventListener('animationend', onEnd);
    };
    const onEnd = (e) => { if (e && e.target !== el) return; finish(); };
    el.addEventListener('animationend', onEnd);
    setTimeout(finish, 700);
  }

  function historyPartDescs(m) {
    const parts = Array.isArray(m.parts) ? m.parts : [];
    const out = [];
    parts.forEach((p, idx) => {
      if (!p) return;
      if (p.type === 'text') {
        out.push({ type: 'text', partId: 'text:' + m.id + ':' + (p.id || idx), text: p.text || '', live: false });
      } else if (p.type === 'reasoning') {
        out.push({ type: 'reasoning', partId: 'think:' + m.id + ':' + (p.id || idx), text: p.text || '', done: true, live: false });
      } else if (p.type === 'tool') {
        out.push({ type: 'tool', partId: 'tool:' + (p.id || (m.id + ':' + idx)), tool: p, live: false });
      }
    });
    return out;
  }

  function liveDescriptors(live) {
    const parts = Array.isArray(live.parts) ? live.parts : [];
    const out = [];
    parts.forEach((p, idx) => {
      if (!p) return;
      if (p.type === 'text') {
        out.push({ type: 'text', partId: 'ltext:' + p.key, text: p.text || '', live: true });
      } else if (p.type === 'reasoning') {
        out.push({ type: 'reasoning', partId: 'lthink:' + p.key, text: p.text || '', done: Boolean(p.done), live: true });
      } else if (p.type === 'tool') {
        // Используем реальный part.id инструмента — он же приходит в истории,
        // поэтому раскрытый блок не схлопывается при переходе live → история.
        out.push({ type: 'tool', partId: 'tool:' + (p.id || ('live:' + idx)), tool: p, live: true });
      }
    });
    return out;
  }

  function createPartElement(desc) {
    if (desc.type === 'text') {
      const el = document.createElement('div');
      el.className = 'md';
      el.setAttribute('data-part-id', desc.partId);
      el.__rawText = String(desc.text || '');
      el.innerHTML = renderMarkdown(desc.text || '');
      return el;
    }
    if (desc.type === 'reasoning') {
      const el = makeEl(reasoningPartHtml(desc, desc.partId, desc.live));
      el.__summaryHtml = reasoningSummaryHtml(desc, desc.live);
      el.__thinkText = String(desc.text || '');
      return el;
    }
    if (desc.type === 'tool') {
      const el = makeEl(renderToolHtml(desc.tool, desc.partId, { live: desc.live }));
      el.__summaryHtml = toolSummaryInnerHtml(desc.tool, desc.live);
      el.__bodyHtml = toolBodyInnerHtml(desc.tool, desc.partId);
      return el;
    }
    return document.createElement('div');
  }

  function updatePartElement(el, desc) {
    if (!el) return createPartElement(desc);
    if (desc.type === 'text') {
      if (el.getAttribute('data-part-id') !== desc.partId) el.setAttribute('data-part-id', desc.partId);
      const text = String(desc.text || '');
      if (el.__rawText !== text) {
        el.__rawText = text;
        el.innerHTML = renderMarkdown(text);
      }
      return el;
    }
    if (desc.type === 'reasoning') {
      const summaryHtml = reasoningSummaryHtml(desc, desc.live);
      const summaryText = el.querySelector('.part-summary-text');
      if (summaryText && el.__summaryHtml !== summaryHtml) {
        summaryText.innerHTML = summaryHtml;
        el.__summaryHtml = summaryHtml;
      }
      const text = String(desc.text || '');
      const body = el.querySelector('.thinking-body');
      if (body && el.__thinkText !== text) {
        body.textContent = text;
        el.__thinkText = text;
      }
      return el;
    }
    if (desc.type === 'tool') {
      const status = desc.tool.status || 'unknown';
      if (el.getAttribute('data-status') !== status) el.setAttribute('data-status', status);
      const summaryHtml = toolSummaryInnerHtml(desc.tool, desc.live);
      const summary = el.querySelector('summary');
      if (summary && el.__summaryHtml !== summaryHtml) {
        summary.innerHTML = summaryHtml;
        el.__summaryHtml = summaryHtml;
      }
      const bodyHtml = toolBodyInnerHtml(desc.tool, desc.partId);
      const body = el.querySelector('.part-body');
      if (body && el.__bodyHtml !== bodyHtml) {
        body.innerHTML = bodyHtml;
        el.__bodyHtml = bodyHtml;
      }
      return el;
    }
    return el;
  }

  function reconcileParts(container, descs) {
    if (!container) return;
    const wanted = new Set(descs.map((d) => d.partId));
    const existing = new Map();
    for (const child of Array.from(container.children)) {
      const pid = child.getAttribute('data-part-id');
      if (pid && wanted.has(pid) && !existing.has(pid)) existing.set(pid, child);
      else child.remove();
    }
    const desiredEls = [];
    for (const d of descs) {
      let el = existing.get(d.partId) || null;
      el = el ? updatePartElement(el, d) : createPartElement(d);
      desiredEls.push(el);
    }
    for (let i = 0; i < desiredEls.length; i++) {
      if (container.children[i] !== desiredEls[i]) container.insertBefore(desiredEls[i], container.children[i] || null);
    }
    while (container.children.length > desiredEls.length) container.lastElementChild.remove();
  }

  function messageRowSpec(m, idx) {
    if (!m) return null;
    if (m.type === 'user') return { key: 'u:' + (m.id || ('i' + idx)), type: 'user', id: m.id, m };
    if (m.type === 'assistant') {
      const parts = Array.isArray(m.parts) ? m.parts : [];
      if (!parts.some((p) => p && (p.type === 'text' || p.type === 'reasoning' || p.type === 'tool'))) return null;
      // Сообщение, которое сейчас зеркалится в live-карточке, не дублируем в истории
      const live = state.opencode.live;
      if (live && live.assistantIds && m.id && live.assistantIds.has(m.id)) return null;
      return { key: 'a:' + (m.id || ('i' + idx)), type: 'assistant', id: m.id, m };
    }
    if (m.type === 'idle') {
      if (m.outcome === 'failed' || m.outcome === 'interrupted') return { key: 'i:' + (m.id || ('i' + idx)), type: 'idle', id: m.id, m };
      return null;
    }
    if ((m.type === 'system' || m.type === 'synthetic') && m.text) {
      return { key: 's:' + (m.id || ('i' + idx)), type: 'system', id: m.id, m };
    }
    return null;
  }

  function normalizeMsgAttachments(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const a of list) {
      if (!a) continue;
      const name = String(a.name || 'файл');
      if (!name) continue;
      out.push({ name, size: Number(a.size) || 0, mime: String(a.mime || 'application/octet-stream') });
    }
    return out;
  }

  function messageAttachmentsHtml(list) {
    const arr = normalizeMsgAttachments(list);
    if (!arr.length) return '';
    return arr.map((a) => {
      const title = a.name + (a.size ? ' · ' + humanSize(a.size) : '');
      return '<span class="msg-file" title="' + esc(title) + '">' + fileIcon(a.name) + '<span class="msg-file-name">' + esc(a.name) + '</span></span>';
    }).join('');
  }

  function updateUserRowAttachments(row, m) {
    const filesEl = row.querySelector('.msg-files');
    if (!filesEl) return;
    const atts = normalizeMsgAttachments(m.attachments);
    const sig = JSON.stringify(atts);
    if (row.__filesSig === sig) return;
    row.__filesSig = sig;
    if (!atts.length) {
      filesEl.innerHTML = '';
      filesEl.classList.add('hidden');
      return;
    }
    filesEl.innerHTML = messageAttachmentsHtml(atts);
    filesEl.classList.remove('hidden');
  }

  function createHistoryRow(spec) {
    const m = spec.m;
    const row = document.createElement('div');
    row.setAttribute('data-row-id', spec.key);
    row.setAttribute('data-row-type', spec.type);
    if (spec.type === 'user') {
      row.className = 'msg-row user';
      row.innerHTML = '<div class="msg user" data-msg-id="' + esc(m.id) + '"><div class="msg-text"></div><div class="msg-files hidden"></div><div class="msg-time"></div></div>';
      row.querySelector('.msg-text').textContent = m.text || '';
      row.querySelector('.msg-time').textContent = fmtTime(m.time);
      updateUserRowAttachments(row, m);
    } else if (spec.type === 'assistant') {
      row.className = 'msg-row';
      row.innerHTML = '<div class="msg assistant" data-msg-id="' + esc(m.id) + '"><div class="msg-head"></div><div class="msg-body"></div></div>';
      const headHtml = assistantHeadHtml(m.model, m.agent, fmtTime(m.time), false);
      row.querySelector('.msg-head').innerHTML = headHtml;
      row.__headSig = headHtml;
      reconcileParts(row.querySelector('.msg-body'), historyPartDescs(m));
      row.__footSig = '';
      updateHistoryRowFoot(row, m);
    } else {
      row.className = 'msg-row';
      const inner = document.createElement('div');
      inner.className = 'muted small';
      inner.style.cssText = spec.type === 'idle'
        ? 'width:100%;text-align:center;padding:2px 0'
        : 'width:100%;text-align:center;white-space:pre-wrap';
      if (spec.type === 'idle') inner.textContent = outcomeNoticeText(m.outcome);
      else inner.textContent = m.text || '';
      row.appendChild(inner);
    }
    markRowEnter(row);
    return row;
  }

  function updateHistoryRowFoot(row, m) {
    const msgEl = row.querySelector('.msg.assistant');
    if (!msgEl) return;
    const footHtml = assistantFootHtml(m);
    if (row.__footSig === footHtml) return;
    row.__footSig = footHtml;
    const old = msgEl.querySelector('.msg-foot');
    if (old) old.remove();
    if (!footHtml) return;
    const tpl = document.createElement('template');
    tpl.innerHTML = footHtml.trim();
    if (tpl.content.firstElementChild) msgEl.appendChild(tpl.content.firstElementChild);
  }

  function updateHistoryRow(row, spec) {
    const m = spec.m;
    if (spec.type === 'user') {
      const msgEl = row.querySelector('.msg.user');
      if (msgEl && m.id != null) msgEl.setAttribute('data-msg-id', m.id);
      const textEl = row.querySelector('.msg-text');
      if (textEl && textEl.textContent !== (m.text || '')) textEl.textContent = m.text || '';
      updateUserRowAttachments(row, m);
      const timeEl = row.querySelector('.msg-time');
      const timeTxt = fmtTime(m.time);
      if (timeEl && timeEl.textContent !== timeTxt) timeEl.textContent = timeTxt;
    } else if (spec.type === 'assistant') {
      const msgEl = row.querySelector('.msg.assistant');
      if (msgEl && m.id != null) msgEl.setAttribute('data-msg-id', m.id);
      const headHtml = assistantHeadHtml(m.model, m.agent, fmtTime(m.time), false);
      if (row.__headSig !== headHtml) {
        const headEl = row.querySelector('.msg-head');
        if (headEl) headEl.innerHTML = headHtml;
        row.__headSig = headHtml;
      }
      reconcileParts(row.querySelector('.msg-body'), historyPartDescs(m));
      updateHistoryRowFoot(row, m);
    } else {
      const inner = row.firstElementChild;
      const text = spec.type === 'idle' ? outcomeNoticeText(m.outcome) : (m.text || '');
      if (inner && inner.textContent !== text) inner.textContent = text;
    }
  }
  function outcomeNoticeText(outcome) {
    return outcome === 'failed' ? 'Выполнение завершилось с ошибкой' : 'Выполнение прервано';
  }

  function renderMessages() {
    const op = state.opencode;
    const list = $('msgList');
    if (!list) return;
    const existing = new Map();
    for (const child of Array.from(list.children)) {
      const key = child.getAttribute && child.getAttribute('data-row-id');
      if (key && !existing.has(key)) existing.set(key, child);
      else child.remove();
    }
    const desired = [];
    const messages = Array.isArray(op.messages) ? op.messages : [];
    for (let idx = 0; idx < messages.length; idx++) {
      const spec = messageRowSpec(messages[idx], idx);
      if (!spec) continue;
      let row = existing.get(spec.key) || null;
      if (row) existing.delete(spec.key);
      if (!row) row = createHistoryRow(spec);
      else updateHistoryRow(row, spec);
      desired.push(row);
    }
    let noticeEl = existing.get('__notice') || null;
    if (noticeEl) existing.delete('__notice');
    if (op.systemNotice) {
      if (!noticeEl) {
        noticeEl = document.createElement('div');
        noticeEl.setAttribute('data-row-id', '__notice');
      }
      noticeEl.className = 'banner ' + (op.systemNotice.type === 'error' ? 'err' : '');
      noticeEl.style.margin = '0';
      const noticeText = op.systemNotice.text || '';
      if (noticeEl.textContent !== noticeText) noticeEl.textContent = noticeText;
      desired.push(noticeEl);
    } else if (noticeEl) {
      noticeEl.remove();
      noticeEl = null;
    }
    for (const el of existing.values()) el.remove();
    for (let i = 0; i < desired.length; i++) {
      if (list.children[i] !== desired[i]) list.insertBefore(desired[i], list.children[i] || null);
    }
    while (list.children.length > desired.length) list.lastElementChild.remove();
    updateEmptyState();
    if (op.isPinnedToBottom) schedulePinToBottom();
  }

  let liveDom = null;
  function ensureLiveDom() {
    const liveEl = $('liveMessage');
    if (!liveEl) return null;
    if (liveDom && liveDom.root && liveDom.root.isConnected && liveDom.host === liveEl) return liveDom;
    liveDom = null;
    const root = document.createElement('div');
    root.className = 'msg-row';
    root.setAttribute('data-row-id', 'live');
    root.innerHTML = '<div class="msg assistant live" data-msg-id="live"><div class="msg-head"></div><div class="msg-body"><div class="live-parts"></div></div></div>';
    markRowEnter(root);
    liveEl.innerHTML = '';
    liveEl.appendChild(root);
    liveDom = {
      host: liveEl,
      root: root,
      msg: root.querySelector('.msg.assistant'),
      head: root.querySelector('.msg-head'),
      body: root.querySelector('.msg-body'),
      parts: root.querySelector('.live-parts'),
      headSig: '',
      footSig: '',
      foot: null,
      waiting: null,
      waitingText: '',
      notice: null,
    };
    return liveDom;
  }

  function renderLiveNow() {
    const op = state.opencode;
    const liveEl = $('liveMessage');
    if (!liveEl) return;
    const live = op.live;
    if (!live || (!live.parts.length && !op.running && !live.finished)) {
      if (liveEl.innerHTML !== '') liveEl.innerHTML = '';
      liveDom = null;
      updateEmptyState();
      return;
    }
    const dom = ensureLiveDom();
    if (!dom) return;
    const headModel = live.model || (op.session && op.session.model);
    const agent = live.agent || (op.session && op.session.agent ? op.session.agent : (op.selectedAgent || op.defaultAgent));
    const headHtml = assistantHeadHtml(headModel, agent, '', true);
    if (dom.headSig !== headHtml) {
      dom.head.innerHTML = headHtml;
      dom.headSig = headHtml;
    }
    const descs = liveDescriptors(live);
    reconcileParts(dom.parts, descs);

    // Статус ожидания: показываем только когда модель реально ждёт (не во время стрима).
    // При наличии частей это компактная строка внизу live-карточки, а не отдельный блок.
    let waitText = '';
    if (op.running && !live.finished && (!live.streaming || Date.now() - (op.lastEventAt || 0) > 8000)) {
      const activeTool = [...live.parts].reverse().find((p) => p && p.type === 'tool' && (p.status === 'running' || p.status === 'streaming'));
      if (activeTool) waitText = 'Выполняется ' + (activeTool.name || 'инструмент') + '…';
      else waitText = 'Ожидание ответа модели…';
    }
    if (waitText) {
      if (!dom.waiting) {
        dom.waiting = makeEl('<div class="live-waiting"><span class="pulse-dot"></span><span class="live-waiting-text"></span></div>');
        dom.waitingText = '';
      }
      const compact = descs.length > 0;
      dom.waiting.classList.toggle('compact', compact);
      if (dom.waitingText !== waitText) {
        dom.waitingText = waitText;
        const textEl = dom.waiting.querySelector('.live-waiting-text');
        if (textEl) textEl.textContent = waitText;
      }
      if (dom.waiting.parentNode !== dom.body) dom.body.appendChild(dom.waiting);
    } else if (dom.waiting) {
      dom.waiting.remove();
      dom.waiting = null;
      dom.waitingText = '';
    }

    // Футер live-карточки: уровень размышлений, tok/s (после шага), копирование ответа
    const liveTokens = live.lastStep && live.lastStep.tokens ? live.lastStep.tokens : null;
    const liveTiming = live.lastStep ? { created: live.lastStep.startedAt, firstToken: live.lastStep.firstToken || null, completed: live.lastStep.completedAt } : null;
    const textParts = live.parts.filter((p) => p && p.type === 'text' && p.text).map((p) => ({ type: 'text', text: p.text }));
    const footHtml = assistantFootHtml({ id: 'live', model: headModel, tokens: liveTokens, timing: liveTiming, cost: live.lastStep ? live.lastStep.cost : null, parts: textParts }, { live: true });
    if (dom.footSig !== footHtml) {
      dom.footSig = footHtml;
      if (!footHtml) {
        if (dom.foot) { dom.foot.remove(); dom.foot = null; }
      } else {
        if (!dom.foot || !dom.foot.isConnected) {
          const tpl = document.createElement('template');
          tpl.innerHTML = footHtml.trim();
          dom.foot = tpl.content.firstElementChild;
          if (dom.msg) dom.msg.appendChild(dom.foot);
        } else {
          dom.foot.outerHTML = footHtml;
          dom.foot = dom.msg ? dom.msg.querySelector('.msg-foot') : null;
        }
      }
    }

    const errText = live.finished && live.outcome === 'failed' && live.errorText ? live.errorText : '';
    if (errText) {
      if (!dom.notice) {
        dom.notice = document.createElement('div');
        dom.notice.className = 'banner err';
        dom.notice.style.margin = '6px 0 0';
      }
      const next = errText;
      if (dom.notice.textContent !== next) dom.notice.textContent = next;
      if (dom.notice.parentNode !== dom.body) dom.body.appendChild(dom.notice);
    } else if (dom.notice) {
      dom.notice.remove();
      dom.notice = null;
    }
    updateEmptyState();
    if (op.isPinnedToBottom) schedulePinToBottom();
  }

  let liveRenderTimer = null;
  function scheduleLiveRender() {
    if (liveRenderTimer) return;
    liveRenderTimer = setTimeout(() => { liveRenderTimer = null; renderLiveNow(); }, 70);
  }

  function updateEmptyState() {
    const op = state.opencode;
    const hasLive = op.live && (op.live.parts.length > 0 || op.running || op.live.finished);
    const empty = op.messages.length === 0 && !hasLive && !op.systemNotice;
    $('messages').classList.toggle('hidden', empty);
    $('ocEmpty').classList.toggle('hidden', !empty);
  }

  // ---- Скролл: прилипание к низу как в OpenCode Desktop ----
  // Пока лента «приклеена» к низу, рост контента удерживает scrollTop в самом низу через
  // rAF-цикл + ResizeObserver/MutationObserver. Любое движение вверх (колесо, свайп, клавиши,
  // скроллбар — даже на 1px и очень медленно) сразу отпускает прилипание и отменяет rAF-цикл.
  // Повторное прилипание — только при осознанном движении вниз до самого низа, кнопкой «Вниз»
  // или отправкой сообщения. Вложенные прокручиваемые блоки (код/вывод инструментов) скроллятся
  // сами и не отпускают прилипание чата.
  const PIN_EPS = 2;      // px: считаем «внизу»
  const REPIN_EPS = 8;    // px: насколько близко к низу нужно докрутить вниз, чтобы снова прилипнуть
  let pinLoopRaf = 0;
  let pinLoopUntil = 0;
  let scrollbarDrag = false;
  function distFromBottom(el) {
    return el ? el.scrollHeight - el.scrollTop - el.clientHeight : 0;
  }
  function updateScrollDownUi() {
    const btn = $('scrollDownBtn');
    if (!btn) return;
    const show = !state.opencode.isPinnedToBottom;
    btn.classList.toggle('visible', show);
    btn.setAttribute('aria-hidden', show ? 'false' : 'true');
    btn.tabIndex = show ? 0 : -1;
  }
  function cancelPinLoop() {
    if (pinLoopRaf) {
      try { cancelAnimationFrame(pinLoopRaf); } catch {}
      pinLoopRaf = 0;
    }
    pinLoopUntil = 0;
  }
  function setPinnedToBottom(value) {
    const op = state.opencode;
    const next = Boolean(value);
    if (op.isPinnedToBottom === next) { updateScrollDownUi(); return; }
    op.isPinnedToBottom = next;
    const el = $('messages');
    if (next) {
      if (el) {
        op.lastPinTop = el.scrollTop;
        op.lastScrollTop = el.scrollTop;
        op.lastScrollHeight = el.scrollHeight;
      }
      schedulePinToBottom();
    } else {
      cancelPinLoop();
    }
    updateScrollDownUi();
  }
  function scrollToBottomNow() {
    const el = $('messages');
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const op = state.opencode;
    op.lastPinTop = el.scrollTop;
    op.lastScrollTop = el.scrollTop;
    op.lastScrollHeight = el.scrollHeight;
  }
  function pinTick() {
    pinLoopRaf = 0;
    const el = $('messages');
    const op = state.opencode;
    if (!el || !op.isPinnedToBottom || scrollbarDrag) return;
    if (distFromBottom(el) > 0.5) {
      el.scrollTop = el.scrollHeight;
    }
    op.lastPinTop = el.scrollTop;
    op.lastScrollTop = el.scrollTop;
    op.lastScrollHeight = el.scrollHeight;
    if (op.isPinnedToBottom && !scrollbarDrag && Date.now() < pinLoopUntil) pinLoopRaf = requestAnimationFrame(pinTick);
  }
  function schedulePinToBottom() {
    if (!state.opencode.isPinnedToBottom || scrollbarDrag) return;
    pinLoopUntil = Math.max(pinLoopUntil, Date.now() + 700);
    if (!pinLoopRaf) pinLoopRaf = requestAnimationFrame(pinTick);
  }
  function scrollToBottom(force) {
    const op = state.opencode;
    if (force) setPinnedToBottom(true);
    if (!op.isPinnedToBottom) return;
    scrollToBottomNow();
    schedulePinToBottom();
  }
  /** Ближайший вложенный вертикально прокручиваемый блок внутри ленты (код, вывод инструментов). */
  function findInnerScroller(target, boundary) {
    let node = target && target.nodeType === 1 ? target : (target && target.parentElement);
    while (node && node !== boundary) {
      let cs = null;
      try { cs = getComputedStyle(node); } catch {}
      if (cs && /(auto|scroll)/.test(cs.overflowY) && node.scrollHeight > node.clientHeight + 1) return node;
      node = node.parentElement;
    }
    return null;
  }

  // =========================================================================
  // OpenCode: загрузка данных
  // =========================================================================
  function setBanner(text, type) {
    const el = $('ocBanner');
    if (!text) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    el.className = 'banner' + (type === 'err' ? ' err' : '');
    el.innerHTML = '<span>' + esc(text) + '</span><button class="btn small" type="button" id="bannerRetry">Повторить</button>';
    const btn = $('bannerRetry');
    if (btn) btn.addEventListener('click', () => { hideBanner(); initOpenCode().catch(() => {}); });
  }
  function hideBanner() { setBanner(''); }

  function updateHeader() {
    const op = state.opencode;
    const ses = op.session;
    $('ocHeaderTitle').textContent = ses ? (ses.title || 'Без названия') : 'OpenCode';
    const bits = [];
    if (state.status && state.status.opencode && !state.status.opencode.connected) bits.push('OpenCode недоступен');
    else {
      if (ses && ses.directory) bits.push(basename(ses.directory) || ses.directory);
      else if (state.status && state.status.activeProjectDir) bits.push(basename(state.status.activeProjectDir));
      if (ses) {
        const ag = ses.agent || op.selectedAgent || op.defaultAgent;
        if (ag) bits.push(ag);
        if (ses.model && ses.model.id) bits.push(ses.model.id + (ses.model.variant ? ' (' + ses.model.variant + ')' : ''));
      }
    }
    $('ocHeaderSub').textContent = bits.join(' · ') || 'Выберите проект и сессию в меню ☰';
    updateRunUi();
  }

  function updateRunUi() {
    const op = state.opencode;
    const dot = $('ocStreamDot');
    dot.style.color = '';
    if (op.running) {
      dot.className = 'chip run';
      dot.innerHTML = '<span class="pulse-dot"></span>выполняется';
      dot.title = 'OpenCode выполняет запрос';
    } else if (op.streamConnected) {
      dot.className = 'chip live';
      dot.innerHTML = '<span class="pulse-dot"></span>live';
      dot.title = 'SSE-поток подключён';
    } else {
      dot.className = 'chip';
      dot.textContent = op.session ? '○ offline' : '●';
      dot.title = op.session ? 'SSE-поток не подключён' : 'Нет активной сессии';
    }
    $('btnStop').classList.toggle('hidden', !op.running);
    $('btnSend').disabled = op.sending;
    updateComposerUi();
  }

  function renderAllOpenCode() {
    updateHeader();
    renderAgentToggle();
    renderModelSelects();
    renderForms();
    renderPermissions();
    renderDiffPanel();
    renderMessages();
    renderLiveNow();
    renderProjectSelect();
    renderSessionsList();
    renderPromptQueue();
  }

  async function loadProjects() {
    const op = state.opencode;
    try {
      const res = await api('/api/projects');
      op.projects = res.projects || [];
      if (res.activeProjectDir) state.status.activeProjectDir = res.activeProjectDir;
      renderProjectSelect();
    } catch (e) {
      if (e.status !== 401) { /* баннер покажем в init */ }
      throw e;
    }
  }

  async function loadAgentsModels(directory) {
    const op = state.opencode;
    const q = directory ? ('?directory=' + encodeURIComponent(directory)) : '';
    try {
      const [ag, md] = await Promise.all([api('/api/agents' + q), api('/api/models' + q)]);
      op.agents = ag.agents || [];
      op.defaultAgent = ag.defaultAgent || 'build';
      op.models = md.models || [];
      op.defaultModel = md.defaultModel || null;
      if (!op.agents.length) op.agents = [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }];
      if (!op.models.length && op.defaultModel) op.models = [op.defaultModel];
      // Проверяем, что выбранная модель ещё существует
      ensureModelSelection();
      hideBanner();
    } catch (e) {
      if (e.status === 401) return;
      op.agents = op.agents.length ? op.agents : [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }];
      setBanner('OpenCode недоступен: ' + e.message, 'err');
    }
    renderAgentToggle();
    renderModelSelects();
    updateHeader();
  }

  function ensureModelSelection() {
    const op = state.opencode;
    const ses = op.session;
    if (ses && ses.model && ses.model.providerID && ses.model.id) {
      op.modelSelection = { providerID: ses.model.providerID, id: ses.model.id };
      if (ses.model.variant !== undefined) op.variantSelection = ses.model.variant || '';
      return;
    }
    if (op.session) {
      // сессия без явной модели → показываем модель по умолчанию
      if (op.defaultModel) op.modelSelection = { providerID: op.defaultModel.providerID, id: op.defaultModel.id };
      return;
    }
    const exists = op.modelSelection && op.models.some((m) => m.providerID === op.modelSelection.providerID && m.id === op.modelSelection.id);
    if (!exists) {
      const d = op.defaultModel || op.models[0] || null;
      op.modelSelection = d ? { providerID: d.providerID, id: d.id } : null;
      op.variantSelection = '';
    }
  }

  function applySessionConfigToUi() {
    const op = state.opencode;
    const ses = op.session;
    if (!op.selectedAgent) op.selectedAgent = op.defaultAgent || 'build';
    if (ses) {
      if (ses.agent) op.selectedAgent = ses.agent;
      if (ses.model && ses.model.providerID && ses.model.id) {
        op.modelSelection = { providerID: ses.model.providerID, id: ses.model.id };
        op.variantSelection = ses.model.variant || '';
      } else {
        op.variantSelection = '';
        if (op.defaultModel) op.modelSelection = { providerID: op.defaultModel.providerID, id: op.defaultModel.id };
      }
    } else {
      op.variantSelection = '';
      ensureModelSelection();
    }
    renderAgentToggle();
    renderModelSelects();
    updateHeader();
  }

  function renderAgentToggle() {
    const op = state.opencode;
    const host = $('agentToggle');
    const list = op.agents && op.agents.length ? op.agents : [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }];
    const active = (op.session && op.session.agent) || op.selectedAgent || op.defaultAgent || 'build';
    host.innerHTML = list.map((a) => '<button class="seg-btn' + (a.id === active ? ' active' : '') + '" type="button" data-agent="' + esc(a.id) + '" title="' + esc(a.description || a.name) + '">' + esc(a.name) + '</button>').join('');
  }

  async function onAgentToggleClick(e) {
    const btn = e.target.closest('[data-agent]');
    if (!btn) return;
    const op = state.opencode;
    const id = btn.getAttribute('data-agent');
    const prev = op.session ? op.session.agent : op.selectedAgent;
    if ((op.session && op.session.agent === id) || (!op.session && op.selectedAgent === id)) return;
    op.selectedAgent = id;
    if (op.session) op.session.agent = id;
    renderAgentToggle();
    updateHeader();
    if (op.session) {
      try {
        await api('/api/sessions/agent', { method: 'POST', body: { sessionID: op.session.id, agent: id } });
        toast('Агент: ' + id + (id === 'plan' ? ' (планирование без изменений)' : ''), 'ok');
      } catch (err) {
        if (op.session) op.session.agent = prev;
        op.selectedAgent = prev || op.selectedAgent;
        renderAgentToggle();
        updateHeader();
        toast('Не удалось переключить агента: ' + err.message, 'err');
      }
    } else {
      toast('Агент для новой сессии: ' + id);
    }
  }

  function currentModelObj() {
    const op = state.opencode;
    const sel = op.modelSelection;
    if (!sel) return null;
    return op.models.find((m) => m.providerID === sel.providerID && m.id === sel.id) || null;
  }
  function currentModelRef() {
    const op = state.opencode;
    const sel = op.modelSelection;
    if (!sel) return null;
    const ref = { providerID: sel.providerID, id: sel.id };
    const obj = currentModelObj();
    if (op.variantSelection && (!obj || !obj.variants || obj.variants.includes(op.variantSelection))) ref.variant = op.variantSelection;
    return ref;
  }

  function renderModelSelects() {
    const op = state.opencode;
    const selEl = $('modelSelect');
    const varEl = $('variantSelect');
    const varField = $('variantField') || varEl;
    if (!op.models.length) {
      selEl.innerHTML = '<option value="">Модель недоступна</option>';
      selEl.title = '';
      varField.classList.add('hidden');
      return;
    }
    const cur = op.modelSelection;
    const groups = new Map();
    for (const m of op.models) {
      if (!groups.has(m.providerID)) groups.set(m.providerID, []);
      groups.get(m.providerID).push(m);
    }
    let html = '';
    for (const [prov, list] of groups) {
      html += '<optgroup label="' + esc(prettyProvider(prov)) + '">';
      for (const m of list) {
        const val = JSON.stringify([m.providerID, m.id]);
        const selected = cur && cur.providerID === m.providerID && cur.id === m.id ? ' selected' : '';
        html += '<option value="' + esc(val) + '"' + selected + '>' + esc(modelDisplayName(m.name || m.id, m.id)) + '</option>';
      }
      html += '</optgroup>';
    }
    selEl.innerHTML = html;
    const curObj = cur ? op.models.find((m) => m.providerID === cur.providerID && m.id === cur.id) : null;
    selEl.title = curObj ? (curObj.name || curObj.id) : '';
    // Варианты модели (уровень размышлений)
    const obj = currentModelObj();
    const variants = (obj && obj.variants) || [];
    if (variants.length) {
      varField.classList.remove('hidden');
      varEl.classList.remove('hidden');
      let vh = '<option value="">авто</option>';
      for (const v of variants) vh += '<option value="' + esc(v) + '"' + (op.variantSelection === v ? ' selected' : '') + '>' + esc(v) + '</option>';
      varEl.innerHTML = vh;
      if (op.variantSelection && variants.includes(op.variantSelection)) varEl.value = op.variantSelection;
      else if (!variants.includes(varEl.value)) varEl.value = '';
      varEl.title = 'Уровень размышлений: ' + (op.variantSelection || 'авто');
    } else {
      varField.classList.add('hidden');
      varEl.innerHTML = '';
    }
  }

  async function pushSessionModel(ref) {
    const op = state.opencode;
    if (!op.session) return false;
    const sid = op.session.id;
    op.modelPushPending = (op.modelPushPending || 0) + 1;
    // Сериализуем запросы смены модели/варианта, чтобы они не обгоняли друг друга
    op.modelPushChain = (op.modelPushChain || Promise.resolve()).catch(() => {}).then(async () => {
      try {
        await api('/api/sessions/model', { method: 'POST', body: { sessionID: sid, model: ref } });
        return true;
      } catch (err) {
        if (err.status !== 401) toast('Не удалось сменить модель: ' + err.message, 'err');
        return false;
      }
    });
    const ok = await op.modelPushChain;
    op.modelPushPending = Math.max(0, (op.modelPushPending || 1) - 1);
    if (!ok && op.session && op.session.id === sid) {
      // Смена не удалась — возвращаем переключатели к фактической модели сессии на бэкенде
      try {
        const res = await api('/api/sessions/' + encodeURIComponent(sid));
        const s = res.session || res;
        if (op.session && op.session.id === sid && s && s.model) {
          op.session.model = s.model;
          op.modelSelection = { providerID: s.model.providerID, id: s.model.id };
          op.variantSelection = s.model.variant || '';
          renderModelSelects();
          updateHeader();
        }
      } catch (e) {}
    }
    return ok;
  }

  async function onModelSelectChange() {
    const op = state.opencode;
    let parsed;
    try { parsed = JSON.parse($('modelSelect').value); } catch (e) { return; }
    if (!Array.isArray(parsed) || parsed.length !== 2) return;
    op.modelSelection = { providerID: parsed[0], id: parsed[1] };
    op.variantSelection = '';
    if (op.session) op.session.model = { providerID: parsed[0], id: parsed[1] };
    renderModelSelects();
    updateHeader();
    const ref = currentModelRef();
    if (ref && op.session) await pushSessionModel(ref);
    if (ref && op.session) toast('Модель: ' + op.session.model.id, 'ok');
    else if (ref) toast('Модель для новой сессии: ' + ref.id);
    if (ref && op.session) op.session.model = ref;
    updateHeader();
  }

  async function onVariantChange() {
    const op = state.opencode;
    op.variantSelection = $('variantSelect').value || '';
    if (op.session) {
      const cur = op.modelSelection;
      if (!cur) return;
      const ref = currentModelRef();
      op.session.model = Object.assign({ providerID: cur.providerID, id: cur.id }, ref && ref.variant ? { variant: ref.variant } : {});
      updateHeader();
      if (ref) await pushSessionModel(ref);
    }
  }

  // ---- Проекты и сессии (drawer) ----
  function renderProjectSelect() {
    const op = state.opencode;
    const sel = $('projectSelect');
    const active = (op.session && op.session.directory) || state.status.activeProjectDir || '';
    let html = '';
    if (!active) html += '<option value="">— выберите рабочую папку —</option>';
    let found = false;
    for (const p of op.projects) {
      const isActive = active && samePathLoose(active, p.canonical);
      if (isActive) found = true;
      html += '<option value="' + esc(p.canonical) + '"' + (isActive ? ' selected' : '') + '>' + esc(p.canonical) + '</option>';
    }
    if (active && !found) html += '<option value="' + esc(active) + '" selected>' + esc(active) + '</option>';
    sel.innerHTML = html || '<option value="">— нет проектов —</option>';
  }

  function renderSessionsList() {
    const op = state.opencode;
    const host = $('sessionsList');
    if (op.sessionsLoading && !op.sessions.length) {
      host.innerHTML = '<div class="drawer-empty"><span class="spinner"></span> Загрузка сессий…</div>';
      return;
    }
    if (!op.sessionsDirectory) {
      host.innerHTML = '<div class="drawer-empty">Выберите рабочую папку проекта, чтобы увидеть сессии.</div>';
      $('btnMoreSessions').classList.add('hidden');
      return;
    }
    if (!op.sessions.length) {
      host.innerHTML = '<div class="drawer-empty">В этом проекте пока нет сессий.<br>Нажмите «＋ Новая сессия».</div>';
      $('btnMoreSessions').classList.add('hidden');
      return;
    }
    host.innerHTML = op.sessions.map((s) => {
      const active = op.session && op.session.id === s.id;
      const dot = active
        ? '<span class="session-dot active" title="Активная"></span>'
        : (s.running ? '<span class="session-dot running" title="Выполняется"></span>' : '<span class="session-dot" title="Ожидает"></span>');
      return '<button class="session-item' + (active ? ' active' : '') + '" type="button" data-session="' + esc(s.id) + '">' +
        '<span class="session-badge">' + dot + '</span>' +
        '<span class="session-main"><span class="session-title">' + esc(s.title || 'Без названия') + '</span>' +
        '<span class="session-sub">' + esc(relTime(s.updated)) + ' · ' + esc(s.id.slice(0, 12)) + '…</span></span></button>';
    }).join('');
    $('btnMoreSessions').classList.toggle('hidden', !op.nextCursor);
  }

  async function loadSessions(opts) {
    opts = opts || {};
    const op = state.opencode;
    const dir = (op.session && op.session.directory) || state.status.activeProjectDir || '';
    if (!dir) {
      op.sessions = [];
      op.sessionsDirectory = null;
      op.nextCursor = null;
      renderSessionsList();
      return;
    }
    if (opts.append) {
      if (!op.nextCursor || op.sessionsLoading) return;
    } else {
      op.sessions = [];
      op.nextCursor = null;
    }
    op.sessionsLoading = true;
    if (!opts.append) renderSessionsList();
    try {
      let url = '/api/sessions?limit=30&directory=' + encodeURIComponent(dir);
      if (opts.append && op.nextCursor) url += '&cursor=' + encodeURIComponent(op.nextCursor);
      const res = await api(url);
      op.sessionsDirectory = res.directory || dir;
      const items = res.sessions || [];
      if (opts.append) {
        const seen = new Set(op.sessions.map((s) => s.id));
        op.sessions = op.sessions.concat(items.filter((s) => !seen.has(s.id)));
      } else op.sessions = items;
      op.nextCursor = res.nextCursor || null;
    } catch (e) {
      if (e.status !== 401) toast('Не удалось загрузить сессии: ' + e.message, 'err');
    } finally {
      op.sessionsLoading = false;
      renderSessionsList();
    }
  }
  const refreshSessionsQuiet = debounce(() => { loadSessions().catch(() => {}); }, 400);

  async function refreshSessionQuiet() {
    const op = state.opencode;
    if (!op.session) return;
    try {
      const res = await api('/api/sessions/' + encodeURIComponent(op.session.id));
      const s = res.session || res;
      if (!op.session || op.session.id !== s.id) return;
      op.session.title = s.title || op.session.title;
      op.session.agent = s.agent || op.session.agent;
      if (s.model) op.session.model = s.model;
      updateHeader();
      renderSessionsList();
    } catch (e) {}
  }

  // ---- Карточка данных о сессии ----
  const CONTEXT_WARN_PERCENT = 80;
  const CONTEXT_DANGER_PERCENT = 92;
  let sessionInfoSeq = 0;

  function fmtTokens(n) {
    const v = Number(n);
    if (!isFinite(v) || v < 0) return '—';
    return String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  }
  function fmtPercent(p) {
    const v = Number(p);
    if (!isFinite(v)) return '—';
    const rounded = v >= 10 ? Math.round(v) : Math.round(v * 10) / 10;
    return String(rounded).replace('.', ',') + '%';
  }
  function fmtCost(c) {
    if (c === null || c === undefined) return '—';
    const v = Number(c);
    if (!isFinite(v)) return '—';
    if (v === 0) return '$0.00';
    if (v < 0.01) return '$' + v.toFixed(4);
    if (v < 1) return '$' + v.toFixed(3);
    return '$' + v.toFixed(2);
  }
  function agentLabel(id) {
    const op = state.opencode;
    const found = (op.agents || []).find((a) => a.id === id);
    if (found && found.name) return found.name;
    if (!id) return '—';
    return id.charAt(0).toUpperCase() + id.slice(1);
  }
  function activeProjectDirForUi() {
    const op = state.opencode;
    return (op.session && op.session.directory) || (state.status && state.status.activeProjectDir) || ($('projectSelect') && $('projectSelect').value) || '';
  }
  function sessionInfoLoadingHtml() {
    return '<div class="si-card" data-si-state="loading">' +
      '<div class="si-head"><div class="si-kicker">Сессия OpenCode</div><div class="modal-title si-title">Загрузка данных…</div></div>' +
      '<div class="si-loading"><span class="spinner"></span><span>Получаю данные сессии и модели…</span></div>' +
      '<div class="si-actions"><button class="btn" id="siCloseBtn" type="button">Закрыть</button></div></div>';
  }
  function buildLocalSessionInfo() {
    const op = state.opencode;
    const modelObj = currentModelObj();
    const sel = op.modelSelection;
    const agent = op.selectedAgent || op.defaultAgent || 'build';
    const dir = activeProjectDirForUi();
    const modelId = sel ? sel.id : (modelObj ? modelObj.id : null);
    const providerID = sel ? sel.providerID : (modelObj ? modelObj.providerID : null);
    const modelName = modelObj ? (modelObj.name || modelObj.id) : modelId;
    const ctxLimit = modelObj && modelObj.context ? Number(modelObj.context) : null;
    return {
      ok: true,
      local: true,
      session: null,
      sessionStub: { title: 'Нет активной сессии', directory: dir || null, agent, model: sel ? { providerID: sel.providerID, id: sel.id, variant: op.variantSelection || undefined } : null },
      model: { providerID, id: modelId, name: modelName, variant: op.variantSelection || null, reasoningEffort: op.variantSelection || null, contextLimit: ctxLimit },
      usage: { contextTokens: null, contextLimit: ctxLimit, contextPercent: null, contextRemaining: null, lastTurn: null, totals: null, cost: null },
    };
  }
  function renderSessionInfoHtml(info) {
    const isLocal = Boolean(info && info.local);
    const ses = (info && info.session) || (info && info.sessionStub) || {};
    const model = (info && info.model) || {};
    const usage = (info && info.usage) || {};
    const totals = usage.totals || null;
    const sessionId = ses.id || null;
    const title = isLocal ? 'Нет активной сессии' : (ses.title || 'Без названия');
    const directory = ses.directory || activeProjectDirForUi() || '';
    const agent = ses.agent || null;
    const agLabel = agentLabel(agent);
    const agClass = String(agent || '').toLowerCase() === 'plan' ? ' plan' : ' build';
    const providerID = model.providerID || (ses.model && ses.model.providerID) || '';
    const modelId = model.id || (ses.model && ses.model.id) || '';
    const modelName = model.name || modelId || '—';
    const providerName = providerID ? prettyProvider(providerID) : '';
    const variant = model.variant || (ses.model && ses.model.variant) || '';
    const effort = model.reasoningEffort || variant || '';
    const ctxLimit = Number(usage.contextLimit) || 0;
    const ctxTokens = usage.contextTokens === null || usage.contextTokens === undefined ? null : Number(usage.contextTokens);
    const pct = usage.contextPercent === null || usage.contextPercent === undefined ? null : Number(usage.contextPercent);
    const hasCtx = Boolean(ctxLimit) && ctxTokens !== null && isFinite(pct);
    const ctxClass = hasCtx && pct >= CONTEXT_DANGER_PERCENT ? ' danger' : (hasCtx && pct >= CONTEXT_WARN_PERCENT ? ' warn' : '');
    const nearLimit = hasCtx && pct >= CONTEXT_WARN_PERCENT;
    const barWidth = hasCtx ? Math.max(0, Math.min(100, pct)) : 0;
    const hasTotals = Boolean(totals) && !isLocal;
    const totalTokens = hasTotals ? (totals.total != null ? totals.total : (totals.input || 0) + (totals.output || 0) + (totals.reasoning || 0) + (totals.cacheRead || 0) + (totals.cacheWrite || 0)) : null;
    const tokenVal = (v) => (hasTotals ? fmtTokens(v) : '—');
    const folderPath = directory ? '<div class="si-dir">' + svgIcon('folder') + '<span class="si-dir-path" id="siDirPath">' + esc(directory) + '</span></div>' : '';

    let html = '<div class="si-card" id="siCard" data-si-state="ready">';
    html += '<div class="si-head">' +
      '<div class="si-kicker">' + (isLocal ? 'OpenCode · проект' : 'Сессия OpenCode') + '</div>' +
      '<div class="si-title-row"><div class="modal-title si-title" id="siTitle">' + esc(title) + '</div></div>' +
      (sessionId
        ? '<div class="si-id-row"><span class="si-id" id="siSessionId">' + esc(sessionId) + '</span><button class="si-copy" id="siCopyIdBtn" type="button" data-copy="' + esc(sessionId) + '">Копировать</button></div>'
        : '') +
      '</div>';
    html += folderPath;
    if (isLocal) {
      html += '<div class="si-empty-note">Активная сессия не выбрана. Ниже — текущий проект, агент и модель, которые будут использованы для новой сессии.</div>';
    }

    // Модель, провайдер, агент и уровень рассуждений
    html += '<div class="si-section" id="siModelSection">' +
      '<div class="si-section-head"><span class="si-label">Модель и режим</span></div>' +
      '<div class="si-grid">' +
        '<div class="si-field wide"><span class="k">Активная модель</span><span class="v" id="siModelName">' + esc(modelName) +
          (providerName || modelId ? '<span class="sub">' + esc([providerName, modelId].filter(Boolean).join(' · ')) + '</span>' : '') + '</span></div>' +
        '<div class="si-field"><span class="k">Провайдер</span><span class="v mono" id="siProvider">' + esc(providerName || providerID || '—') + '</span></div>' +
        '<div class="si-field"><span class="k">Режим агента</span><span class="v"><span class="si-badge' + agClass + '" id="siAgentBadge">' + esc(agLabel) + '</span></span></div>' +
        '<div class="si-field"><span class="k">Уровень рассуждений</span><span class="v mono" id="siReasoning">' + esc(effort || 'авто') + '</span></div>' +
        '<div class="si-field"><span class="k">Вариант</span><span class="v mono" id="siVariant">' + esc(variant || 'авто') + '</span></div>' +
      '</div>' +
    '</div>';

    // Использование контекстного окна модели
    if (hasCtx) {
      html += '<div class="si-section si-context' + ctxClass + '" id="siContextSection">' +
        '<div class="si-section-head"><span class="si-label">Использование контекста</span><span class="si-pct" id="siContextPct">' + fmtPercent(pct) + '</span></div>' +
        '<div class="si-progress" id="siContextProgress" role="progressbar" aria-label="Заполнение контекста" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(pct) + '"><div class="si-progress-bar" id="siContextBar" style="width:' + barWidth.toFixed(1) + '%"></div></div>' +
        '<div class="si-ctx-nums"><span><b id="siContextUsed">' + fmtTokens(ctxTokens) + '</b> / <span id="siContextLimit">' + fmtTokens(ctxLimit) + '</span> токенов</span><span id="siContextFree">свободно ' + fmtTokens(usage.contextRemaining) + '</span></div>' +
        '<div class="si-ctx-hint">Занято в текущем контексте (последний запрос: input + output + reasoning + cache).</div>' +
      '</div>';
    } else {
      html += '<div class="si-section si-context" id="siContextSection">' +
        '<div class="si-section-head"><span class="si-label">Использование контекста</span><span class="si-pct" id="siContextPct">—</span></div>' +
        '<div class="si-ctx-nums"><span><b>—</b> / ' + (ctxLimit ? fmtTokens(ctxLimit) : '—') + ' токенов</span><span>нет данных</span></div>' +
        '<div class="si-ctx-hint">' + (isLocal ? 'Контекст появится после первого сообщения в сессии.' : 'Лимит контекстного окна для активной модели неизвестен.') + '</div>' +
      '</div>';
    }

    // Разбивка токенов сессии и стоимость
    html += '<div class="si-section" id="siTokensSection">' +
      '<div class="si-section-head"><span class="si-label">Токены сессии</span><span class="si-ctx-hint" style="margin:0" id="siTokensTotal">' + (hasTotals ? 'всего ' + fmtTokens(totalTokens) : 'нет данных') + '</span></div>' +
      '<div class="si-tokens">' +
        '<div class="si-token"><span class="k">Input</span><span class="v" id="siTokInput">' + tokenVal(totals && totals.input) + '</span></div>' +
        '<div class="si-token"><span class="k">Output</span><span class="v" id="siTokOutput">' + tokenVal(totals && totals.output) + '</span></div>' +
        '<div class="si-token"><span class="k">Cache read</span><span class="v" id="siTokCacheRead">' + tokenVal(totals && totals.cacheRead) + '</span></div>' +
        '<div class="si-token"><span class="k">Cache write</span><span class="v" id="siTokCacheWrite">' + tokenVal(totals && totals.cacheWrite) + '</span></div>' +
        '<div class="si-token"><span class="k">Reasoning</span><span class="v" id="siTokReasoning">' + tokenVal(totals && totals.reasoning) + '</span></div>' +
        '<div class="si-token cost"><span class="k">Стоимость</span><span class="v" id="siCost">' + fmtCost(usage.cost) + '</span></div>' +
      '</div>' +
    '</div>';

    // Предупреждение о заполненном контексте + быстрый переход на /new
    if (nearLimit) {
      html += '<div class="si-warn" id="siContextWarn">' +
        '<div class="si-warn-text"><b>Контекст заполнен на ' + fmtPercent(pct) + '.</b> Пора начать новую сессию, чтобы модель не теряла детали.</div>' +
        '<button class="btn primary block" id="siNewSessionBtn" type="button">＋ Новая сессия <span class="new-hint">/new</span></button>' +
      '</div>';
    }

    // Действия
    html += '<div class="si-actions">';
    if (directory) {
      html += '<button class="btn" id="siOpenFolderBtn" type="button">' + svgIcon('folder') + ' Открыть папку проекта</button>';
    }
    if (!sessionId) {
      html += '<button class="btn primary" id="siNewSessionBtn" type="button">＋ Новая сессия <span class="new-hint">/new</span></button>';
    }
    html += '<button class="btn" id="siCloseBtn" type="button">Закрыть</button>' +
      '</div>';
    html += '</div>';
    return html;
  }

  async function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('copy failed');
  }

  function bindSessionInfoSheet(sheet, seq) {
    if (!sheet) return;
    const closeBtn = sheet.querySelector('#siCloseBtn');
    if (closeBtn) closeBtn.addEventListener('click', () => closeModal(null));
    const copyBtn = sheet.querySelector('#siCopyIdBtn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        const value = copyBtn.getAttribute('data-copy') || '';
        if (!value) return;
        try {
          await copyToClipboard(value);
          copyBtn.textContent = 'Скопировано';
          copyBtn.classList.add('copied');
          hapticNotify('success');
          setTimeout(() => { if (copyBtn.isConnected) { copyBtn.textContent = 'Копировать'; copyBtn.classList.remove('copied'); } }, 1500);
        } catch (e) {
          toast('Не удалось скопировать ID', 'err');
        }
      });
    }
    const folderBtn = sheet.querySelector('#siOpenFolderBtn');
    if (folderBtn) {
      folderBtn.addEventListener('click', () => {
        closeModal(null);
        openProjectFolder().catch(() => {});
      });
    }
    const newBtn = sheet.querySelector('#siNewSessionBtn');
    if (newBtn) {
      newBtn.addEventListener('click', async () => {
        if (newBtn.disabled) return;
        newBtn.disabled = true;
        closeModal(null);
        await createNewSession();
      });
    }
  }

  function renderSessionInfoSheet(sheet, info, seq) {
    if (!sheet || sheet.dataset.cardSeq !== String(seq)) return;
    sheet.innerHTML = renderSessionInfoHtml(info);
    bindSessionInfoSheet(sheet, seq);
  }

  async function openSessionInfoCard() {
    const op = state.opencode;
    const sessionID = op.session ? op.session.id : null;
    const seq = ++sessionInfoSeq;
    const sheet = $('modalSheet');
    openModal(sessionInfoLoadingHtml(), (s) => {
      s.dataset.cardSeq = String(seq);
      bindSessionInfoSheet(s, seq);
    });
    let info = null;
    let err = null;
    if (sessionID) {
      try {
        const res = await api('/api/sessions/' + encodeURIComponent(sessionID) + '/info');
        info = res;
        if (op.session && op.session.id === sessionID) {
          const s = res.session || {};
          if (s.title) op.session.title = s.title;
          if (s.agent) op.session.agent = s.agent;
          if (s.directory) op.session.directory = s.directory;
          if (s.model) op.session.model = s.model;
          if (s.agent) op.selectedAgent = s.agent;
          applySessionConfigToUi();
        }
      } catch (e) {
        err = e;
      }
    } else {
      info = buildLocalSessionInfo();
    }
    if (sheet.dataset.cardSeq !== String(seq)) return;
    if (err) {
      const msg = err.status === 401 ? 'Требуется авторизация' : (err.message || 'Не удалось получить данные сессии');
      const title = (op.session && op.session.title) || 'Данные сессии';
      sheet.innerHTML = '<div class="si-card" data-si-state="error">' +
        '<div class="si-head"><div class="si-kicker">Сессия OpenCode</div><div class="modal-title si-title">' + esc(title) + '</div></div>' +
        '<div class="si-error">Не удалось загрузить данные сессии: ' + esc(msg) + '</div>' +
        '<div class="si-actions"><button class="btn primary" id="siRetryBtn" type="button">Повторить</button><button class="btn" id="siCloseBtn" type="button">Закрыть</button></div></div>';
      bindSessionInfoSheet(sheet, seq);
      const retry = sheet.querySelector('#siRetryBtn');
      if (retry) retry.addEventListener('click', () => { if (sheet.dataset.cardSeq === String(seq)) openSessionInfoCard().catch(() => {}); });
      return;
    }
    renderSessionInfoSheet(sheet, info, seq);
  }

  /** Открывает корневую папку активного проекта во вкладке «Файлы ПК». */
  async function openProjectFolder() {
    const dir = activeProjectDirForUi();
    if (!dir) {
      hapticNotify('warning');
      toast('Нет активного проекта: выберите проект или сессию', 'err');
      return false;
    }
    closeDrawer();
    if (state.files && state.files.editor && state.files.editor.open) {
      try { closeEditorNow(); } catch (e) {}
    }
    switchMode('files', { silent: true });
    hapticImpact('light');
    try {
      // Дожидаемся фоновой инициализации файлового модуля, чтобы её результат не перебил переход
      await initFiles();
      await fsList(dir);
      if (state.files.path && samePathLoose(state.files.path, dir)) {
        toast('Папка проекта: ' + (basename(state.files.path) || state.files.path));
        return true;
      }
    } catch (e) {
      toast('Не удалось открыть папку проекта: ' + e.message, 'err');
    }
    return false;
  }

  // ---- Сообщения ----
  async function refreshMessages(opts) {
    opts = opts || {};
    const op = state.opencode;
    const sid = op.session && op.session.id;
    if (!sid) {
      op.messages = []; op.messagesKey = ''; renderMessages(); updateEmptyState();
      return { running: false };
    }
    // Не запускаем параллельные/повторные silent-загрузки (например, attachSession + bridge.connected).
    if (!opts.force && opts.silent) {
      if (op.refreshInFlight) return op.refreshInFlight;
      if (Date.now() - (op.lastRefreshAt || 0) < 1200) return { running: op.running };
    }
    const task = (async () => {
      try {
        const res = await api('/api/messages?sessionID=' + encodeURIComponent(sid) + '&limit=60&compact=1');
        if (!op.session || op.session.id !== sid) return { running: false };
        const list = res.messages || [];
        const key = JSON.stringify(list);
        const changed = Boolean(opts.force) || key !== op.messagesKey;
        if (changed) {
          op.messagesKey = key;
          op.messages = list;
        }
        const wasRunning = op.running;
        if (res.running) op.running = true;
        else if (!op.live) op.running = false;
        // Если ход уже идёт (reload / реконнект / возврат к сессии), поднимаем live-карточку из
        // незавершённого сообщения истории — тогда нет пустого «Ожидания ответа модели…» и дублей блоков.
        let hydrated = false;
        if (res.running) hydrated = hydrateLiveFromMessages();
        if (wasRunning !== op.running) updateRunUi();
        if (changed || hydrated) {
          renderMessages();
          if (hydrated) scheduleLiveRender();
        }
        if (!op.running && !op.live && op.promptQueue.length && !op.queuePaused) scheduleQueuePump(60);
        op.lastRefreshAt = Date.now();
        return res;
      } catch (e) {
        if (e.status !== 401 && !opts.silent) toast('Не удалось загрузить сообщения: ' + e.message, 'err');
        return { running: op.running };
      } finally {
        if (op.refreshInFlight === task) op.refreshInFlight = null;
      }
    })();
    op.refreshInFlight = task;
    return task;
  }

  // Сторож состояния хода: SSE может потерять событие завершения (например, при мягком
  // перезапуске моста прямо во время ответа). Периодически сверяемся с OpenCode и
  // принудительно завершаем зависший live-ход, чтобы не было «вечного ожидания».
  async function probeTurnState() {
    const op = state.opencode;
    const sid = op.session && op.session.id;
    if (!sid || (!op.running && !op.live)) { op.idleProbes = 0; return; }
    // Пока висит запрос разрешения/формы, ход может выглядеть idle — не трогаем его.
    if (op.permissions.length || op.forms.length || op.replying.size || op.formSubmitting.size) {
      op.idleProbes = 0;
      return;
    }
    let res;
    try {
      res = await api('/api/turn-state?sessionID=' + encodeURIComponent(sid), { timeoutMs: 10000 });
    } catch (e) {
      return;
    }
    if (!op.session || op.session.id !== sid) return;
    if (res.running === null) return; // сервер не ответил по статусу — состояние не трогаем
    if (res.running) {
      op.idleProbes = 0;
      if (!op.running) { op.running = true; updateRunUi(); }
      // Залипший флаг стрима (потерян step.ended) не должен прятать плашку ожидания
      if (op.live && op.live.streaming && Date.now() - (op.lastEventAt || 0) > 30000) op.live.streaming = false;
      if (op.live) scheduleLiveRender();
      if (!op.live || !op.live.parts.length) {
        ensureLive();
        scheduleLiveRender();
        // Пробуем восстановить уже полученные части из истории (после reload/реконнекта)
        const now = Date.now();
        if (now - (op.lastHydrateRefreshAt || 0) > 2500) {
          op.lastHydrateRefreshAt = now;
          refreshMessages({ force: true, silent: true }).catch(() => {});
        }
      }
      return;
    }
    op.idleProbes = (op.idleProbes || 0) + 1;
    // Два подряд подтверждения простоя, чтобы не среагировать на короткий переходный момент.
    if (op.idleProbes < 2) return;
    op.idleProbes = 0;
    if (op.live) {
      if (!op.live.finished) finishTurn('succeeded', null);
      else { clearTimeout(op.reconcileTimer); reconcileAfterTurn(op.live).catch(() => {}); }
    } else if (op.running) {
      op.running = false;
      updateRunUi();
      refreshMessages({ force: true, silent: true }).catch(() => {});
      if (op.promptQueue.length && !op.queuePaused) scheduleQueuePump(60);
    }
  }

  // ---- Формы OpenCode (вопросы агента: question tool и др.) ----
  function formFieldVisible(field, answers) {
    if (!field || field.hidden) return false;
    const when = Array.isArray(field.when) ? field.when : [];
    for (const cond of when) {
      if (!cond || typeof cond !== 'object') continue;
      const cur = answers ? answers[cond.key] : undefined;
      const a = JSON.stringify(cur === undefined ? null : cur);
      const b = JSON.stringify(cond.value === undefined ? null : cond.value);
      const eq = a === b;
      if (cond.op === 'neq' ? eq : !eq) return false;
    }
    return true;
  }
  function formIsQuestion(form) {
    return Boolean(form && form.metadata && form.metadata.kind === 'question');
  }
  function formFieldOptions(field) {
    const list = Array.isArray(field && field.options) ? field.options : [];
    return list.map((o) => {
      if (typeof o === 'string') return { value: o, label: o, description: '' };
      if (!o || typeof o !== 'object') return null;
      const value = o.value !== undefined && o.value !== null ? String(o.value) : String(o.label !== undefined ? o.label : (o.title !== undefined ? o.title : (o.text || '')));
      const label = String(o.label !== undefined ? o.label : (o.title !== undefined ? o.title : value));
      return { value, label, description: String(o.description || '') };
    }).filter(Boolean);
  }
  function ensureFormDraft(form) {
    const op = state.opencode;
    let d = op.formDrafts[form.id];
    if (!d) {
      const answers = {};
      for (const f of (Array.isArray(form.fields) ? form.fields : [])) {
        if (!f || f.key == null) continue;
        if (f.default !== undefined && f.default !== null) answers[f.key] = Array.isArray(f.default) ? [...f.default] : f.default;
        else if (f.type === 'boolean') answers[f.key] = false;
        else if (f.type === 'multiselect') answers[f.key] = [];
      }
      d = op.formDrafts[form.id] = { answers, custom: {} };
    }
    if (!d.answers) d.answers = {};
    if (!d.custom) d.custom = {};
    return d;
  }
  function formFieldRequired(form, field) {
    if (!field) return false;
    if (field.required === true) return true;
    return formIsQuestion(form) && field.type !== 'boolean' && field.type !== 'external';
  }
  function formIsAnswered(form, field, draft) {
    const val = draft && draft.answers ? draft.answers[field.key] : undefined;
    if (field.type === 'boolean') return typeof val === 'boolean';
    if (field.type === 'external') return true;
    if (field.type === 'multiselect' || Array.isArray(val)) {
      if (Array.isArray(val) && val.some((v) => String(v).trim() !== '')) return true;
      const custom = draft && draft.custom ? String(draft.custom[field.key] || '').trim() : '';
      return Boolean(custom);
    }
    if (typeof val === 'number') return Number.isFinite(val);
    return val !== undefined && val !== null && String(val).trim() !== '';
  }
  function formFieldHtml(form, field, draft) {
    const key = String(field.key);
    const keyAttr = esc(key);
    const formID = esc(form.id);
    const options = formFieldOptions(field);
    const type = String(field.type || 'string');
    const current = draft.answers[key];
    const title = field.title ? '<div class="form-field-title">' + esc(String(field.title)) + '</div>' : '';
    const desc = field.description ? '<div class="form-field-desc">' + esc(String(field.description)) + '</div>' : '';
    let body = '';
    if (type === 'string' && options.length) {
      const selected = current === undefined || current === null ? '' : String(current);
      body += '<div class="form-options" role="radiogroup" data-form-field-group="' + keyAttr + '">' +
        options.map((o) => {
          const on = selected === o.value;
          return '<button type="button" class="form-option' + (on ? ' selected' : '') + '" data-form-option="1" data-form-id="' + formID + '" data-field="' + keyAttr + '" data-value="' + esc(o.value) + '" data-multi="0" role="radio" aria-checked="' + (on ? 'true' : 'false') + '">' +
            '<span class="form-option-mark" aria-hidden="true"></span>' +
            '<span class="form-option-body"><span class="form-option-label">' + esc(o.label) + '</span>' +
            (o.description ? '<span class="form-option-desc">' + esc(o.description) + '</span>' : '') +
            '</span></button>';
        }).join('') + '</div>';
      if (field.custom) {
        const optVals = options.map((o) => o.value);
        const customVal = selected && !optVals.includes(selected) ? selected : '';
        body += '<input class="form-input form-custom-input" type="text" data-form-custom="1" data-form-id="' + formID + '" data-field="' + keyAttr + '" value="' + esc(customVal) + '" placeholder="' + esc(field.placeholder || 'Свой ответ…') + '" autocomplete="off">';
      }
    } else if (type === 'string') {
      const val = current === undefined || current === null ? '' : String(current);
      body += '<textarea class="form-input" rows="2" data-form-text="1" data-form-id="' + formID + '" data-field="' + keyAttr + '" placeholder="' + esc(field.placeholder || (formIsQuestion(form) ? 'Введите ответ…' : 'Значение')) + '">' + esc(val) + '</textarea>';
    } else if (type === 'multiselect') {
      const selected = Array.isArray(current) ? current.map(String) : [];
      body += '<div class="form-options" role="group" data-form-field-group="' + keyAttr + '">' +
        options.map((o) => {
          const on = selected.includes(o.value);
          return '<button type="button" class="form-option' + (on ? ' selected' : '') + '" data-form-option="1" data-form-id="' + formID + '" data-field="' + keyAttr + '" data-value="' + esc(o.value) + '" data-multi="1" role="checkbox" aria-checked="' + (on ? 'true' : 'false') + '">' +
            '<span class="form-option-mark" aria-hidden="true"></span>' +
            '<span class="form-option-body"><span class="form-option-label">' + esc(o.label) + '</span>' +
            (o.description ? '<span class="form-option-desc">' + esc(o.description) + '</span>' : '') +
            '</span></button>';
        }).join('') + '</div>';
      if (field.custom) {
        const customVal = draft.custom && draft.custom[key] ? String(draft.custom[key]) : '';
        body += '<input class="form-input form-custom-input" type="text" data-form-custom="1" data-form-id="' + formID + '" data-field="' + keyAttr + '" value="' + esc(customVal) + '" placeholder="' + esc(field.placeholder || 'Свой вариант…') + '" autocomplete="off">';
      }
    } else if (type === 'number' || type === 'integer') {
      const val = current === undefined || current === null ? '' : String(current);
      body += '<input class="form-input" type="number" inputmode="decimal" step="' + (type === 'integer' ? '1' : 'any') + '" data-form-number="1" data-form-id="' + formID + '" data-field="' + keyAttr + '" value="' + esc(val) + '"' +
        (field.minimum !== undefined && field.minimum !== null ? ' min="' + esc(String(field.minimum)) + '"' : '') +
        (field.maximum !== undefined && field.maximum !== null ? ' max="' + esc(String(field.maximum)) + '"' : '') + '>';
    } else if (type === 'boolean') {
      const checked = current === true;
      body += '<label class="form-check"><input type="checkbox" data-form-bool="1" data-form-id="' + formID + '" data-field="' + keyAttr + '"' + (checked ? ' checked' : '') + '><span>Да</span></label>';
    } else if (type === 'external') {
      body += '<a class="btn small form-external" href="' + esc(String(field.url || '#')) + '" target="_blank" rel="noopener">Открыть</a>';
    } else {
      const val = current === undefined || current === null ? '' : String(current);
      body += '<input class="form-input" type="text" data-form-text="1" data-form-id="' + formID + '" data-field="' + keyAttr + '" value="' + esc(val) + '" autocomplete="off">';
    }
    return '<div class="form-field" data-form-field="' + keyAttr + '" data-type="' + esc(type) + '">' + title + desc + body + '</div>';
  }
  function buildFormAnswer(form, draft) {
    const answer = {};
    const fields = (Array.isArray(form.fields) ? form.fields : []).filter((f) => f && f.key != null && formFieldVisible(f, draft.answers));
    for (const field of fields) {
      const type = String(field.type || 'string');
      if (type === 'external') continue;
      const req = formFieldRequired(form, field);
      const answered = formIsAnswered(form, field, draft);
      if (req && !answered) return null;
      if (!answered && type !== 'boolean') continue;
      let val = draft.answers[field.key];
      if (type === 'multiselect') {
        const arr = Array.isArray(val) ? val.map(String).filter((v) => v.trim() !== '') : [];
        const custom = draft.custom ? String(draft.custom[field.key] || '').trim() : '';
        if (custom && !arr.includes(custom)) arr.push(custom);
        if (!arr.length) continue;
        val = arr;
      } else if (type === 'number' || type === 'integer') {
        const n = Number(val);
        if (!Number.isFinite(n)) { if (req) return null; continue; }
        val = type === 'integer' ? Math.trunc(n) : n;
      } else if (type === 'boolean') {
        val = Boolean(val);
      } else {
        val = String(val == null ? '' : val);
        if (!val.trim() && !req) continue;
      }
      answer[String(field.key)] = val;
    }
    return answer;
  }
  function formCardHtml(form) {
    const draft = ensureFormDraft(form);
    const fields = (Array.isArray(form.fields) ? form.fields : []).filter((f) => f && f.key != null && formFieldVisible(f, draft.answers));
    const title = formIsQuestion(form) ? 'Вопрос от OpenCode' : (form.title || 'Форма OpenCode');
    const sub = formIsQuestion(form) && form.title && form.title !== 'Questions' ? '<div class="form-field-desc">' + esc(form.title) + '</div>' : '';
    return '<div class="form-card" data-form-card="' + esc(form.id) + '">' +
      '<div class="form-head">' + svgIcon('help') + ' ' + esc(title) + '</div>' + sub +
      (fields.length ? fields.map((f) => formFieldHtml(form, f, draft)).join('') : '<div class="form-field-desc">Нет полей для ответа.</div>') +
      '<div class="form-actions">' +
      '<button type="button" class="perm-btn primary" data-form-submit="' + esc(form.id) + '">Ответить</button>' +
      '<button type="button" class="perm-btn reject" data-form-cancel="' + esc(form.id) + '">Пропустить</button>' +
      '</div></div>';
  }
  function updateFormCardState(formID) {
    const op = state.opencode;
    const form = op.forms.find((f) => f.id === formID);
    if (!form) return;
    const card = Array.from(document.querySelectorAll('.form-card')).find((el) => el.getAttribute('data-form-card') === formID);
    if (!card) return;
    const busy = op.formSubmitting.has(formID);
    const draft = ensureFormDraft(form);
    const submit = card.querySelector('[data-form-submit]');
    if (submit) {
      const complete = Boolean(buildFormAnswer(form, draft));
      submit.disabled = busy || !complete;
      submit.textContent = busy ? 'Отправка…' : 'Ответить';
    }
    const cancel = card.querySelector('[data-form-cancel]');
    if (cancel) cancel.disabled = busy;
  }
  function renderForms() {
    const op = state.opencode;
    const host = $('formHost');
    if (!host) return;
    const list = Array.isArray(op.forms) ? op.forms : [];
    if (!list.length) {
      if (host.innerHTML !== '') host.innerHTML = '';
      host.__sig = '';
      host.classList.add('hidden');
      return;
    }
    host.classList.remove('hidden');
    const sig = JSON.stringify(list);
    if (host.__sig !== sig) {
      host.__sig = sig;
      host.innerHTML = list.map((f) => formCardHtml(f)).join('');
    }
    for (const f of list) updateFormCardState(f.id);
  }
  async function loadForms() {
    const op = state.opencode;
    const sid = op.session && op.session.id;
    if (!sid) { op.forms = []; op.formsKey = ''; renderForms(); return; }
    try {
      const res = await api('/api/forms?sessionID=' + encodeURIComponent(sid));
      if (!op.session || op.session.id !== sid) return;
      const forms = Array.isArray(res.forms) ? res.forms : [];
      const key = JSON.stringify(forms);
      if (key !== op.formsKey) {
        op.formsKey = key;
        op.forms = forms;
        const ids = new Set(forms.map((f) => f.id));
        for (const id of Object.keys(op.formDrafts)) if (!ids.has(id)) delete op.formDrafts[id];
        renderForms();
      }
    } catch (e) { /* тихо: SSE всё равно пришлёт form.created */ }
  }
  async function submitForm(formID) {
    const op = state.opencode;
    const form = op.forms.find((f) => f.id === formID);
    if (!form || !op.session || op.formSubmitting.has(formID)) return;
    const draft = ensureFormDraft(form);
    const answer = buildFormAnswer(form, draft);
    if (!answer) { toast('Выберите вариант или введите ответ', 'err'); updateFormCardState(formID); return; }
    const sid = op.session.id;
    op.formSubmitting.add(formID);
    updateFormCardState(formID);
    try {
      await api('/api/forms/reply', { method: 'POST', body: { sessionID: sid, formID: formID, answer: answer } });
      op.forms = op.forms.filter((f) => f.id !== formID);
      delete op.formDrafts[formID];
      op.formSubmitting.delete(formID);
      op.formsKey = '';
      hapticNotify('success');
      renderForms();
      toast('Ответ отправлен');
      if (op.session && op.session.id === sid) loadForms();
    } catch (err) {
      op.formSubmitting.delete(formID);
      updateFormCardState(formID);
      toast('Не удалось ответить: ' + err.message, 'err');
      loadForms();
    }
  }
  async function cancelForm(formID) {
    const op = state.opencode;
    const form = op.forms.find((f) => f.id === formID);
    if (!form || !op.session || op.formSubmitting.has(formID)) return;
    const sid = op.session.id;
    op.formSubmitting.add(formID);
    updateFormCardState(formID);
    try {
      await api('/api/forms/cancel', { method: 'POST', body: { sessionID: sid, formID: formID, message: 'The user dismissed this question' } });
      op.forms = op.forms.filter((f) => f.id !== formID);
      delete op.formDrafts[formID];
      op.formSubmitting.delete(formID);
      op.formsKey = '';
      hapticImpact('light');
      renderForms();
      toast('Вопрос пропущен');
      if (op.session && op.session.id === sid) loadForms();
    } catch (err) {
      op.formSubmitting.delete(formID);
      updateFormCardState(formID);
      toast('Не удалось пропустить: ' + err.message, 'err');
      loadForms();
    }
  }
  function onFormHostClick(e) {
    const submitBtn = e.target.closest('[data-form-submit]');
    if (submitBtn) { submitForm(submitBtn.getAttribute('data-form-submit')); return; }
    const cancelBtn = e.target.closest('[data-form-cancel]');
    if (cancelBtn) { cancelForm(cancelBtn.getAttribute('data-form-cancel')); return; }
    const optBtn = e.target.closest('[data-form-option]');
    if (!optBtn) return;
    const op = state.opencode;
    const formID = optBtn.getAttribute('data-form-id');
    const key = optBtn.getAttribute('data-field');
    const value = optBtn.getAttribute('data-value') || '';
    const multi = optBtn.getAttribute('data-multi') === '1';
    const form = op.forms.find((f) => f.id === formID);
    if (!form || !key) return;
    const field = (Array.isArray(form.fields) ? form.fields : []).find((f) => f && String(f.key) === key);
    if (!field) return;
    const draft = ensureFormDraft(form);
    if (multi) {
      const optVals = formFieldOptions(field).map((o) => o.value);
      const current = (Array.isArray(draft.answers[key]) ? draft.answers[key].map(String) : []).filter((v) => optVals.includes(v));
      const idx = current.indexOf(value);
      if (idx >= 0) current.splice(idx, 1); else current.push(value);
      const custom = draft.custom ? String(draft.custom[key] || '').trim() : '';
      draft.answers[key] = custom && !current.includes(custom) ? current.concat(custom) : current;
      const fieldEl = optBtn.closest('.form-field');
      if (fieldEl) {
        fieldEl.querySelectorAll('[data-form-option]').forEach((b) => {
          const on = current.includes(b.getAttribute('data-value') || '');
          b.classList.toggle('selected', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
      }
    } else {
      draft.answers[key] = value;
      if (draft.custom) delete draft.custom[key];
      const fieldEl = optBtn.closest('.form-field');
      if (fieldEl) {
        fieldEl.querySelectorAll('[data-form-option]').forEach((b) => {
          const on = b === optBtn;
          b.classList.toggle('selected', on);
          b.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        const customInput = fieldEl.querySelector('[data-form-custom]');
        if (customInput && customInput.value) customInput.value = '';
      }
    }
    hapticSelection();
    updateFormCardState(formID);
  }
  function onFormHostInput(e) {
    const t = e.target;
    if (!t || typeof t.getAttribute !== 'function') return;
    const formID = t.getAttribute('data-form-id');
    const key = t.getAttribute('data-field');
    if (!formID || !key) return;
    const op = state.opencode;
    const form = op.forms.find((f) => f.id === formID);
    if (!form) return;
    const field = (Array.isArray(form.fields) ? form.fields : []).find((f) => f && String(f.key) === key);
    if (!field) return;
    const draft = ensureFormDraft(form);
    if (t.hasAttribute('data-form-custom')) {
      if (String(field.type) === 'multiselect') {
        draft.custom[key] = t.value;
        const fieldEl = t.closest('.form-field');
        const selected = fieldEl ? Array.from(fieldEl.querySelectorAll('.form-option.selected')).map((b) => b.getAttribute('data-value') || '') : [];
        const custom = t.value.trim();
        draft.answers[key] = custom && !selected.includes(custom) ? selected.concat(custom) : selected;
      } else {
        const v = t.value;
        if (String(v).trim() === '') delete draft.answers[key];
        else { draft.answers[key] = v; if (draft.custom) delete draft.custom[key]; }
        const fieldEl = t.closest('.form-field');
        if (fieldEl) fieldEl.querySelectorAll('[data-form-option]').forEach((b) => { b.classList.remove('selected'); b.setAttribute('aria-checked', 'false'); });
      }
    } else if (t.hasAttribute('data-form-text')) {
      const v = t.value;
      if (String(v).trim() === '') delete draft.answers[key]; else draft.answers[key] = v;
    } else if (t.hasAttribute('data-form-number')) {
      const v = t.value;
      if (String(v).trim() === '') delete draft.answers[key];
      else { const n = Number(v); if (Number.isFinite(n)) draft.answers[key] = n; else delete draft.answers[key]; }
    } else if (t.hasAttribute('data-form-bool')) {
      draft.answers[key] = Boolean(t.checked);
    } else return;
    updateFormCardState(formID);
  }

  // ---- Разрешения ----
  function renderPermissions() {
    const op = state.opencode;
    const host = $('permHost');
    const list = op.permissions || [];
    if (!list.length) { host.innerHTML = ''; return; }
    host.innerHTML = list.map((p) => {
      const busy = op.replying.has(p.id);
      const res = (p.resources || []).map((r) => '<span class="perm-res">' + esc(r) + '</span>').join('');
      const save = Array.isArray(p.save) && p.save.length ? '<div class="perm-row"><span class="k">Запомнить правило:</span> ' + esc(p.save.join(', ')) + '</div>' : '';
      const msg = p.message ? '<div class="perm-row">' + esc(p.message) + '</div>' : '';
      return '<div class="perm-card" data-perm="' + esc(p.id) + '">' +
        '<div class="perm-head">' + svgIcon('lock') + ' Требуется разрешение OpenCode</div>' +
        '<div class="perm-row"><span class="k">Действие:</span> <b>' + esc(p.action || '—') + '</b></div>' + res + save + msg +
        '<div class="perm-actions">' +
        '<button class="perm-btn allow-once" type="button" data-decision="once" data-perm-id="' + esc(p.id) + '"' + (busy ? ' disabled' : '') + '>Allow Once</button>' +
        '<button class="perm-btn allow-always" type="button" data-decision="always" data-perm-id="' + esc(p.id) + '"' + (busy ? ' disabled' : '') + '>Allow Always</button>' +
        '<button class="perm-btn reject" type="button" data-decision="reject" data-perm-id="' + esc(p.id) + '"' + (busy ? ' disabled' : '') + '>Reject</button>' +
        '</div></div>';
    }).join('');
  }

  async function loadPermissions() {
    const op = state.opencode;
    const sid = op.session && op.session.id;
    if (!sid) { op.permissions = []; renderPermissions(); return; }
    try {
      const res = await api('/api/permissions?sessionID=' + encodeURIComponent(sid));
      if (!op.session || op.session.id !== sid) return;
      const key = JSON.stringify(res.permissions || []);
      if (key !== op.permissionsKey) {
        op.permissionsKey = key;
        op.permissions = res.permissions || [];
        renderPermissions();
      }
    } catch (e) { /* тихо: SSE всё равно пришлёт permission.asked */ }
  }

  async function onPermissionClick(e) {
    const btn = e.target.closest('[data-decision]');
    if (!btn) return;
    const op = state.opencode;
    const requestID = btn.getAttribute('data-perm-id');
    const decision = btn.getAttribute('data-decision');
    if (!op.session || !requestID || !decision || op.replying.has(requestID)) return;
    op.replying.add(requestID);
    renderPermissions();
    const labels = { once: 'Разрешено один раз', always: 'Разрешено всегда', reject: 'Отклонено' };
    try {
      await api('/api/permissions/reply', { method: 'POST', body: { sessionID: op.session.id, requestID: requestID, decision: decision } });
      op.permissions = op.permissions.filter((p) => p.id !== requestID);
      op.permissionsKey = JSON.stringify(op.permissions);
      hapticNotify('success');
      toast(labels[decision] || 'Готово', decision === 'reject' ? undefined : 'ok');
    } catch (err) {
      toast('Ошибка: ' + err.message, 'err');
      await loadPermissions();
    } finally {
      op.replying.delete(requestID);
      renderPermissions();
    }
  }

  // ---- Диффы сессии ----
  async function loadSessionDiffs() {
    const op = state.opencode;
    const sid = op.session && op.session.id;
    if (!sid) { op.sessionDiffs = []; renderDiffPanel(); return; }
    try {
      const res = await api('/api/sessions/' + encodeURIComponent(sid) + '/diff');
      if (!op.session || op.session.id !== sid) return;
      op.sessionDiffs = res.diffs || [];
    } catch (e) { op.sessionDiffs = []; }
    renderDiffPanel();
  }

  function renderDiffPanel() {
    const op = state.opencode;
    const host = $('diffPanel');
    const diffs = op.sessionDiffs || [];
    if (!diffs.length) { host.classList.add('hidden'); host.innerHTML = ''; return; }
    host.classList.remove('hidden');
    const open = openState('session-diff-panel', false) ? ' open' : '';
    host.innerHTML = '<details data-key="session-diff-panel"' + open + ' style="display:flex;flex-direction:column;min-height:0">' +
      '<summary>' + svgIcon('edit') + ' Изменения в файлах · ' + diffs.length + '</summary>' +
      '<div class="diff-panel-body">' + diffs.map((d, i) => renderDiffBlock(d, 'sessiondiff:' + i, true)).join('') + '</div></details>';
  }

  // =========================================================================
  // OpenCode: SSE-поток
  // =========================================================================
  function disconnectEvents() {
    const op = state.opencode;
    clearTimeout(op.streamReconnectTimer);
    op.streamReconnectTimer = null;
    if (op.streamAbort) { try { op.streamAbort.abort(); } catch (e) {} }
    op.streamAbort = null;
    op.streamConnected = false;
    op.streamSessionID = null;
    updateRunUi();
  }

  async function connectEvents(sessionID) {
    const op = state.opencode;
    disconnectEvents();
    const ctrl = new AbortController();
    op.streamAbort = ctrl;
    op.streamSessionID = sessionID;
    let resp;
    try {
      resp = await fetch('/api/events?sessionID=' + encodeURIComponent(sessionID), {
        headers: authHeaders({ Accept: 'text/event-stream' }),
        signal: ctrl.signal, cache: 'no-store', credentials: 'same-origin',
      });
    } catch (e) { scheduleReconnect(sessionID, ctrl); return; }
    if (op.streamAbort !== ctrl) return;
    if (!resp.ok || !resp.body) { scheduleReconnect(sessionID, ctrl); return; }
    op.streamConnected = true;
    op.streamReconnectAttempts = 0;
    updateRunUi();
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    // Сервер шлёт ': ping' каждые 15 с. Если тишина дольше 45 с — соединение мёртвое (туннель/сон телефона): переподключаемся
    let lastDataAt = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - lastDataAt > 45000 && op.streamAbort === ctrl) ctrl.abort();
    }, 5000);
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        lastDataAt = Date.now();
        if (op.streamAbort !== ctrl) return;
        buf += dec.decode(chunk.value, { stream: true }).replace(/\r\n/g, '\n');
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLines = [];
          for (const line of frame.split('\n')) {
            if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
          }
          if (!dataLines.length) continue;
          let ev;
          try { ev = JSON.parse(dataLines.join('\n')); } catch (e) { continue; }
          if (op.streamAbort !== ctrl) return;
          op.lastEventAt = Date.now();
          handleStreamEvent(ev, sessionID);
        }
      }
    } catch (e) { /* abort или обрыв */ } finally { clearInterval(watchdog); }
    if (op.streamAbort === ctrl) scheduleReconnect(sessionID, ctrl);
  }

  function scheduleReconnect(sessionID, ctrl) {
    const op = state.opencode;
    if (op.streamAbort !== ctrl && op.streamAbort) return;
    op.streamConnected = false;
    if (op.streamSessionID === sessionID) op.streamSessionID = null;
    updateRunUi();
    clearTimeout(op.streamReconnectTimer);
    const attempt = Math.min(5, op.streamReconnectAttempts || 0);
    op.streamReconnectAttempts = attempt + 1;
    // Быстрый реконнект после мягкого перезапуска моста: 350 → 700 → 1200 → 2000 → 3000 мс
    const delay = [350, 700, 1200, 2000, 3000][attempt];
    op.streamReconnectTimer = setTimeout(() => {
      if (!op.session || op.session.id !== sessionID) return;
      connectEvents(sessionID);
    }, delay);
  }

  function newLive(startedAt) {
    return {
      parts: [], running: true, startedAt: startedAt || Date.now(), finished: false, outcome: null, errorText: null,
      toolMap: new Map(), names: new Map(), assistantIds: new Set(),
      model: null, agent: null, streaming: false, stepActive: false, stepStartedAt: 0, currentStepId: null,
      lastStep: null, usage: null,
    };
  }
  function ensureLive() {
    const op = state.opencode;
    if (!op.live) op.live = newLive();
    const live = op.live;
    if (!live.toolMap) live.toolMap = new Map();
    if (!live.names) live.names = new Map();
    if (!live.assistantIds) live.assistantIds = new Set();
    return live;
  }
  function markAssistant(live, id) {
    if (live && live.assistantIds && id) live.assistantIds.add(id);
  }
  function findLiveTool(live, id) {
    if (!live.toolMap) live.toolMap = new Map();
    let t = live.toolMap.get(id);
    if (!t) {
      t = { type: 'tool', id: id, name: live.names && live.names.get(id) || 'tool', status: 'streaming', input: null, inputText: '', output: '', error: null, files: [] };
      live.toolMap.set(id, t);
      live.parts.push(t);
    }
    return t;
  }
  function findLiveText(live, msgId, ordinal) {
    const key = String(msgId || '') + ':' + String(ordinal || 0);
    let p = live.parts.find((x) => x.type === 'text' && x.key === key);
    if (!p) { p = { type: 'text', key: key, text: '' }; live.parts.push(p); }
    return p;
  }
  function findLiveReason(live, msgId, ordinal) {
    const key = String(msgId || '') + ':' + String(ordinal || 0);
    let p = live.parts.find((x) => x.type === 'reasoning' && x.key === key);
    if (!p) { p = { type: 'reasoning', key: key, text: '', done: false }; live.parts.push(p); }
    return p;
  }
  /**
   * Восстанавливает live-карточку из незавершённого сообщения ассистента в истории.
   * Нужно после reload/реконнекта/возврата к сессии: SSE-события «volatile» и уже прошедшие
   * дельты не придут повторно, а история OpenCode уже содержит текущие reasoning/tool/text части.
   * Возвращает true, если состояние истории/live изменилось и нужен ре-рендер.
   */
  function hydrateLiveFromMessages() {
    const op = state.opencode;
    if (!op.running) return false;
    const list = Array.isArray(op.messages) ? op.messages : [];
    let lastA = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (!m) continue;
      if (m.type === 'assistant') { lastA = m; break; }
      if (m.type === 'user') break;
    }
    if (!lastA) return false;
    const live = ensureLive();
    let changed = false;
    if (lastA.id && !live.assistantIds.has(lastA.id)) {
      live.assistantIds.add(lastA.id);
      changed = true;
    }
    if (lastA.model) live.model = lastA.model;
    if (lastA.agent) live.agent = lastA.agent;
    const parts = Array.isArray(lastA.parts) ? lastA.parts : [];
    if (!parts.length || live.parts.length) return changed;
    const created = (lastA.timing && lastA.timing.created) || lastA.time || 0;
    if (created && (!live.startedAt || created < live.startedAt)) live.startedAt = created;
    let reasonOrd = 0;
    let textOrd = 0;
    for (const p of parts) {
      if (!p || !p.type) continue;
      if (p.type === 'reasoning') {
        const ordinal = Number.isInteger(p.ordinal) ? p.ordinal : reasonOrd;
        reasonOrd = Math.max(reasonOrd, ordinal + 1);
        const item = findLiveReason(live, lastA.id, ordinal);
        item.text = String(p.text || '');
        item.done = true;
      } else if (p.type === 'text') {
        const ordinal = Number.isInteger(p.ordinal) ? p.ordinal : textOrd;
        textOrd = Math.max(textOrd, ordinal + 1);
        const item = findLiveText(live, lastA.id, ordinal);
        item.text = String(p.text || '');
      } else if (p.type === 'tool' && p.id) {
        live.names.set(p.id, p.name || 'tool');
        const t = findLiveTool(live, p.id);
        t.name = p.name || t.name;
        if (p.status) t.status = p.status;
        if (p.input !== undefined) t.input = p.input;
        if (p.output !== undefined) t.output = p.output || '';
        if (p.error !== undefined) t.error = p.error || null;
        if (Array.isArray(p.files)) t.files = p.files;
      }
    }
    live.streaming = false;
    return true;
  }
  function textFromContent(content) {
    if (!Array.isArray(content)) return '';
    const out = [];
    for (const c of content) {
      if (!c || typeof c !== 'object') continue;
      if (c.type === 'text' && typeof c.text === 'string') out.push(c.text);
      else if (c.type === 'file') out.push('[файл] ' + (c.name || c.uri || ''));
    }
    return out.join('\n');
  }
  function filesFromMetadata(meta) {
    if (!meta || typeof meta !== 'object' || !Array.isArray(meta.files)) return [];
    return meta.files.map((f) => ({
      file: String((f && (f.file || f.path)) || ''),
      patch: String((f && f.patch) || ''),
      status: String((f && f.status) || 'modified'),
      additions: Number(f && f.additions) || 0,
      deletions: Number(f && f.deletions) || 0,
    }));
  }
  function errorFromData(err) {
    if (!err) return 'неизвестная ошибка';
    if (typeof err === 'string') return err;
    return String(err.message || err.type || JSON.stringify(err));
  }

  const handleStreamEvent = (ev, expectedSession) => {
    const op = state.opencode;
    if (!ev || !ev.type) return;
    const d = ev.data || {};
    if (ev.type === 'bridge.connected') {
      op.streamConnected = true;
      op.streamReconnectAttempts = 0;
      updateRunUi();
      // После мягкого перезапуска моста могли пропуститься события хода — добираем актуальное состояние
      refreshMessages({ silent: true }).catch(() => {});
      refreshSessionQuiet().catch(() => {});
      loadForms();
      loadPermissions();
      setTimeout(() => { if (state.opencode.streamConnected) probeTurnState().catch(() => {}); }, 1500);
      return;
    }
    if (!op.session || op.session.id !== expectedSession) return;
    if (d.sessionID && d.sessionID !== op.session.id) return;
    // Любое событие активного шага/стрима означает, что ход выполняется (даже если событие
    // session.execution.started было потеряно из-за позднего подключения SSE после reload/реконнекта).
    if (/^session\.(step|text|reasoning|tool|usage)\./.test(ev.type)) {
      ensureLive();
      if (!op.live.finished && !op.running) {
        op.running = true;
        updateRunUi();
      }
    }
    switch (ev.type) {
      case 'session.execution.started': {
        op.running = true;
        op.systemNotice = null;
        const live = ensureLive();
        live.streaming = false;
        live.stepActive = false;
        updateRunUi();
        scheduleLiveRender();
        renderMessages();
        break;
      }
      case 'session.step.started': {
        const live = ensureLive();
        live.streaming = false;
        live.stepActive = true;
        live.stepStartedAt = Number(d.started) || Date.now();
        live.firstTokenAt = 0;
        live.currentStepId = d.assistantMessageID || null;
        if (d.model) live.model = d.model;
        if (d.agent) live.agent = d.agent;
        markAssistant(live, d.assistantMessageID);
        scheduleLiveRender();
        break;
      }
      case 'session.step.first-token': {
        const live = ensureLive();
        live.streaming = true;
        live.firstTokenAt = Date.now();
        markAssistant(live, d.assistantMessageID);
        scheduleLiveRender();
        break;
      }
      case 'session.step.ended': {
        const live = ensureLive();
        live.streaming = false;
        live.stepActive = false;
        markAssistant(live, d.assistantMessageID);
        live.lastStep = {
          id: d.assistantMessageID || null,
          tokens: tokenSummary(d.tokens),
          cost: d.cost ?? null,
          finish: d.finish || null,
          startedAt: live.stepStartedAt || live.startedAt || Date.now(),
          firstToken: live.firstTokenAt || null,
          completedAt: Date.now(),
        };
        scheduleLiveRender();
        break;
      }
      case 'session.usage.updated': {
        const live = ensureLive();
        live.usage = { tokens: tokenSummary(d.tokens), cost: d.cost ?? null };
        scheduleLiveRender();
        break;
      }
      case 'session.reasoning.started': {
        const live = ensureLive();
        live.streaming = true;
        markAssistant(live, d.assistantMessageID);
        findLiveReason(live, d.assistantMessageID, d.ordinal);
        scheduleLiveRender();
        break;
      }
      case 'session.reasoning.delta': {
        const live = ensureLive();
        live.streaming = true;
        markAssistant(live, d.assistantMessageID);
        const p = findLiveReason(live, d.assistantMessageID, d.ordinal);
        p.text += String(d.delta || '');
        scheduleLiveRender();
        break;
      }
      case 'session.reasoning.ended': {
        const live = ensureLive();
        live.streaming = false;
        const p = findLiveReason(live, d.assistantMessageID, d.ordinal);
        if (typeof d.text === 'string') p.text = d.text;
        p.done = true;
        scheduleLiveRender();
        break;
      }
      case 'session.text.started': {
        const live = ensureLive();
        live.streaming = true;
        markAssistant(live, d.assistantMessageID);
        findLiveText(live, d.assistantMessageID, d.ordinal);
        scheduleLiveRender();
        break;
      }
      case 'session.text.delta': {
        const live = ensureLive();
        live.streaming = true;
        markAssistant(live, d.assistantMessageID);
        const p = findLiveText(live, d.assistantMessageID, d.ordinal);
        p.text += String(d.delta || '');
        scheduleLiveRender();
        break;
      }
      case 'session.text.ended': {
        const live = ensureLive();
        live.streaming = false;
        const p = findLiveText(live, d.assistantMessageID, d.ordinal);
        if (typeof d.text === 'string') p.text = d.text;
        scheduleLiveRender();
        break;
      }
      case 'session.tool.input.started': {
        const live = ensureLive();
        live.streaming = true;
        markAssistant(live, d.assistantMessageID);
        if (d.id) {
          live.names.set(d.id, d.name || 'tool');
          const t = findLiveTool(live, d.id);
          t.name = d.name || t.name;
        }
        scheduleLiveRender();
        break;
      }
      case 'session.tool.input.delta': {
        const live = ensureLive();
        live.streaming = true;
        markAssistant(live, d.assistantMessageID);
        if (d.id) {
          const t = findLiveTool(live, d.id);
          t.inputText += String(d.delta || d.text || '');
        }
        scheduleLiveRender();
        break;
      }
      case 'session.tool.input.ended': {
        const live = ensureLive();
        live.streaming = false;
        markAssistant(live, d.assistantMessageID);
        if (d.id) {
          const t = findLiveTool(live, d.id);
          if (typeof d.text === 'string') t.inputText = d.text;
          try { t.input = JSON.parse(t.inputText); } catch (e) {}
        }
        scheduleLiveRender();
        break;
      }
      case 'session.tool.called': {
        const live = ensureLive();
        live.streaming = false;
        markAssistant(live, d.assistantMessageID);
        if (d.id) {
          const t = findLiveTool(live, d.id);
          if (d.input !== undefined) { t.input = d.input; try { t.inputText = JSON.stringify(d.input); } catch (e) {} }
          t.status = 'running';
        }
        scheduleLiveRender();
        break;
      }
      case 'session.tool.success': {
        const live = ensureLive();
        live.streaming = false;
        markAssistant(live, d.assistantMessageID);
        if (d.id) {
          const t = findLiveTool(live, d.id);
          t.status = 'completed';
          t.output = textFromContent(d.content);
          t.error = null;
          const files = filesFromMetadata(d.metadata);
          if (files.length) t.files = files;
        }
        scheduleLiveRender();
        break;
      }
      case 'session.tool.failed': {
        const live = ensureLive();
        live.streaming = false;
        markAssistant(live, d.assistantMessageID);
        if (d.id) {
          const t = findLiveTool(live, d.id);
          t.status = 'error';
          t.error = errorFromData(d.error);
          t.output = textFromContent(d.content);
          const files = filesFromMetadata(d.metadata);
          if (files.length) t.files = files;
        }
        scheduleLiveRender();
        break;
      }
      case 'session.execution.succeeded':
        finishTurn('succeeded', null);
        break;
      case 'session.execution.failed':
        finishTurn('failed', errorFromData(d.error));
        break;
      case 'session.execution.interrupted':
        finishTurn('interrupted', null);
        break;
      case 'session.idle': {
        if (op.running && !(op.live && op.live.finished)) finishTurn('succeeded', null);
        if (op.promptQueue.length && !op.queuePaused) scheduleQueuePump(80);
        break;
      }
      case 'permission.asked': {
        if (!d.id) break;
        if (!op.permissions.some((p) => p.id === d.id)) {
          op.permissions.push(d);
          op.permissionsKey = '';
          renderPermissions();
        }
        break;
      }
      case 'permission.replied': {
        if (!d.requestID) break;
        op.permissions = op.permissions.filter((p) => p.id !== d.requestID);
        op.permissionsKey = '';
        op.replying.delete(d.requestID);
        renderPermissions();
        break;
      }
      case 'form.created': {
        const form = d.form && typeof d.form === 'object' ? d.form : null;
        if (!form || !form.id) break;
        if (form.sessionID && form.sessionID !== op.session.id) break;
        const idx = op.forms.findIndex((f) => f.id === form.id);
        if (idx >= 0) op.forms[idx] = form;
        else op.forms.push(form);
        op.formsKey = '';
        renderForms();
        break;
      }
      case 'form.replied':
      case 'form.cancelled': {
        const fid = d.id || (d.form && d.form.id);
        if (!fid) break;
        const before = op.forms.length;
        op.forms = op.forms.filter((f) => f.id !== fid);
        delete op.formDrafts[fid];
        op.formSubmitting.delete(fid);
        op.formsKey = '';
        if (op.forms.length !== before) renderForms();
        break;
      }
      case 'session.agent.selected': {
        if (d.agent) {
          if (op.session) op.session.agent = d.agent;
          op.selectedAgent = d.agent;
          renderAgentToggle();
          updateHeader();
        }
        break;
      }
      case 'session.model.selected': {
        if (d.model) {
          // Пока локальный запрос смены модели/варианта в полёте, не перетираем выбор пользователя
          // устаревшими SSE-событиями (иначе быстрая серия переключений может «откатиться»).
          if (op.modelPushPending > 0) break;
          if (op.session) op.session.model = d.model;
          op.modelSelection = { providerID: d.model.providerID, id: d.model.id };
          op.variantSelection = d.model.variant || '';
          renderModelSelects();
          updateHeader();
        }
        break;
      }
      case 'session.renamed': {
        if (d.title && op.session) {
          op.session.title = d.title;
          updateHeader();
          refreshSessionsQuiet();
        }
        break;
      }
      case 'session.deleted': {
        op.systemNotice = { type: 'error', text: 'Сессия была удалена.' };
        op.session = null;
        state.status.activeSessionId = null;
        disconnectEvents();
        clearPromptQueue();
        op.messages = []; op.messagesKey = ''; op.live = null; op.running = false; op.permissions = []; op.sessionDiffs = [];
        renderAllOpenCode();
        refreshSessionsQuiet();
        break;
      }
      default:
        break;
    }
  };

  function finishTurn(outcome, errorText) {
    const op = state.opencode;
    op.running = false;
    const live = ensureLive();
    live.finished = true;
    live.running = false;
    live.streaming = false;
    live.stepActive = false;
    live.outcome = outcome;
    live.errorText = errorText || '';
    if (outcome === 'interrupted' && op.promptQueue.length) {
      op.queuePaused = true;
      renderPromptQueue();
    }
    scheduleLiveRender();
    updateRunUi();
    clearTimeout(op.reconcileTimer);
    op.reconcileTimer = setTimeout(() => { reconcileAfterTurn(live).catch(() => {}); }, 320);
  }

  async function reconcileAfterTurn(live) {
    const op = state.opencode;
    if (!op.session || op.live !== live) return;
    const res = await refreshMessages({ force: true, silent: true });
    if (op.live !== live || !op.session) return;
    const lastAssistant = [...op.messages].reverse().find((m) => m.type === 'assistant');
    const hasNew = lastAssistant && (Number(lastAssistant.time) || 0) >= live.startedAt - 1500;
    if (!hasNew && live.outcome === 'succeeded' && !live.retried) {
      live.retried = true;
      op.reconcileTimer = setTimeout(() => { reconcileAfterTurn(live).catch(() => {}); }, 850);
      return;
    }
    op.live = null;
    if (live.outcome === 'failed') op.systemNotice = { type: 'error', text: 'Ошибка выполнения OpenCode: ' + (live.errorText || 'неизвестная ошибка') };
    else if (live.outcome === 'interrupted') op.systemNotice = { type: 'info', text: 'Выполнение прервано.' };
    else op.systemNotice = null;
    renderMessages();
    renderLiveNow();
    loadPermissions();
    loadSessionDiffs();
    refreshSessionQuiet();
    refreshSessionsQuiet();
    if (op.promptQueue.length && !op.queuePaused) scheduleQueuePump(40);
  }

  // ---- Прикрепление сессии, выбор проекта, новая сессия ----
  function resetOpenCodeSessionState(opts) {
    opts = opts || {};
    const op = state.opencode;
    disconnectEvents();
    op.streamReconnectAttempts = 0;
    clearTimeout(op.reconcileTimer);
    op.session = null;
    op.messages = [];
    op.messagesKey = '';
    op.live = null;
    op.running = false;
    op.permissions = [];
    op.permissionsKey = '';
    op.replying.clear();
    op.forms = [];
    op.formsKey = '';
    op.formDrafts = {};
    op.formSubmitting.clear();
    op.refreshInFlight = null;
    op.lastRefreshAt = 0;
    op.sessionDiffs = [];
    op.systemNotice = null;
    if (!opts.preserveQueue) clearPromptQueue();
    else { clearTimeout(op.queueTimer); op.queueTimer = null; }
    op.isPinnedToBottom = true;
    op.lastScrollTop = null;
    op.lastPinTop = null;
    op.lastScrollHeight = null;
    scrollbarDrag = false;
    cancelPinLoop();
    op.lastHydrateRefreshAt = 0;
    op.idleProbes = 0;
    updateScrollDownUi();
    state.status.activeSessionId = null;
  }

  async function attachSession(sessionID, opts) {
    opts = opts || {};
    const op = state.opencode;
    let s;
    try {
      const res = await api('/api/sessions/' + encodeURIComponent(sessionID));
      s = res.session || res;
    } catch (e) {
      if (e.status === 404) {
        resetOpenCodeSessionState();
        renderAllOpenCode();
        toast('Сессия не найдена', 'err');
        refreshSessionsQuiet();
        return false;
      }
      if (e.status !== 401) toast('Не удалось открыть сессию: ' + e.message, 'err');
      return false;
    }
    resetOpenCodeSessionState({ preserveQueue: Boolean(opts.preserveQueue) });
    op.session = {
      id: s.id,
      title: s.title || 'Без названия',
      directory: (s.location && s.location.directory) || (s.directory) || null,
      agent: s.agent || null,
      model: s.model || null,
    };
    if (opts.preserveQueue) {
      for (const item of op.promptQueue) { if (!item.sessionID) item.sessionID = op.session.id; }
    }
    state.status.activeSessionId = op.session.id;
    if (op.session.directory) state.status.activeProjectDir = op.session.directory;
    if (op.session.agent) op.selectedAgent = op.session.agent;
    applySessionConfigToUi();
    renderAllOpenCode();
    // Подключаем SSE сразу после выбора сессии, чтобы не пропустить события нового хода
    connectEvents(op.session.id);
    const [msgRes] = await Promise.all([
      refreshMessages({ force: true, silent: true }),
      loadAgentsModels(op.session.directory),
    ]);
    if (!op.session || op.session.id !== sessionID) return true;
    if (msgRes && msgRes.running) op.running = true;
    if (op.running) {
      // Ход уже идёт (reload / возврат к сессии): поднимаем live из незавершённого сообщения истории
      hydrateLiveFromMessages();
      if (!op.live) ensureLive();
    }
    applySessionConfigToUi();
    renderAllOpenCode();
    updateHeader();
    loadForms();
    loadPermissions();
    loadSessionDiffs();
    loadSessions().catch(() => {});
    renderPromptQueue();
    if (op.promptQueue.length && !op.queuePaused && !op.running && !op.live) scheduleQueuePump(60);
    return true;
  }

  async function selectSession(sessionID) {
    closeDrawer();
    switchMode('opencode');
    try {
      await api('/api/sessions/select', { method: 'POST', body: { sessionID: sessionID } });
    } catch (e) {
      if (e.status !== 401) toast('Не удалось выбрать сессию: ' + e.message, 'err');
      return;
    }
    await attachSession(sessionID);
  }

  async function selectProject(directory) {
    const op = state.opencode;
    try {
      const res = await api('/api/projects/select', { method: 'POST', body: { directory: directory } });
      state.status.activeProjectDir = res.directory || directory;
      state.status.activeSessionId = null;
      resetOpenCodeSessionState();
      // При смене проекта без активной сессии берём модель по умолчанию нового проекта
      op.modelSelection = null;
      op.variantSelection = '';
      renderAllOpenCode();
      await loadAgentsModels(state.status.activeProjectDir);
      applySessionConfigToUi();
      renderAllOpenCode();
      await loadSessions();
      toast('Проект: ' + basename(directory), 'ok');
    } catch (e) {
      if (e.status !== 401) toast('Не удалось выбрать проект: ' + e.message, 'err');
      renderProjectSelect();
    }
  }

  async function createNewSession() {
    const op = state.opencode;
    const dir = state.status.activeProjectDir || null;
    try {
      const body = {};
      if (dir) body.directory = dir;
      if (op.selectedAgent) body.agent = op.selectedAgent;
      const m = currentModelRef();
      if (m) body.model = m;
      const res = await api('/api/sessions', { method: 'POST', body: body });
      closeDrawer();
      switchMode('opencode');
      toast('Новая сессия создана', 'ok');
      await attachSession(res.session.id);
    } catch (e) {
      if (e.status !== 401) toast('Не удалось создать сессию: ' + e.message, 'err');
    }
  }

  async function openPathPrompt() {
    const op = state.opencode;
    const dir = await showPrompt({
      title: 'Открыть рабочую папку',
      text: 'Введите полный путь к папке проекта на компьютере. Папка должна существовать.',
      label: 'Путь',
      value: state.status.activeProjectDir || '',
      placeholder: 'D:\\projects\\my-app',
      confirmLabel: 'Открыть',
    });
    if (!dir) return;
    await selectProject(dir);
    loadProjects().catch(() => {});
    loadSessions().catch(() => {});
  }

  /**
   * Выбор папки на ПК в модальном окне (использует тот же файловый API, что и модуль «Файлы ПК»):
   * навигация по каталогам, создание новой папки в выбранном каталоге, выбор текущей папки.
   */
  async function openFolderPicker(opts) {
    opts = opts || {};
    let bookmarks = [];
    let isWindows = state.files.isWindows;
    let homeDir = state.files.homeDir || '';
    try {
      const bm = await api('/api/fs/bookmarks');
      bookmarks = (bm.bookmarks || []).filter((b) => b && b.exists !== false);
      isWindows = Boolean(bm.isWindows);
      homeDir = bm.homeDir || '';
      state.files.bookmarks = bookmarks;
      state.files.isWindows = isWindows;
      state.files.homeDir = homeDir;
    } catch (e) {
      toast('Не удалось загрузить закладки: ' + e.message, 'err');
    }
    const start = opts.startPath || state.status.activeProjectDir || (state.opencode.session && state.opencode.session.directory) || homeDir || '';
    const html =
      '<div class="fp">' +
        '<div class="modal-title">' + esc(opts.title || 'Папка проекта') + '</div>' +
        '<div class="modal-text">' + esc(opts.text || 'Выберите папку или создайте новую внутри выбранного каталога.') + '</div>' +
        '<div class="fp-bookmarks" id="fpBookmarks"></div>' +
        '<div class="fp-nav"><button class="btn small" id="fpUp" type="button">' + svgIcon('arrowUp') + ' Наверх</button><div class="fp-path mono" id="fpPath"></div></div>' +
        '<div class="fp-list" id="fpList" role="list" aria-label="Содержимое папки"></div>' +
        '<div class="fp-new-row"><input class="input" id="fpNewName" type="text" placeholder="Имя новой папки" aria-label="Имя новой папки" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"><button class="btn" id="fpCreate" type="button">' + svgIcon('folderPlus') + ' Создать</button></div>' +
        '<div class="modal-error" id="fpError" role="status" aria-live="polite"></div>' +
        '<div class="fp-actions"><button class="btn primary block" id="fpChoose" type="button">' + svgIcon('check') + ' <span id="fpChooseLabel">Выбрать эту папку</span></button><button class="btn block" id="fpCancel" type="button">Отмена</button></div>' +
      '</div>';
    return openModal(html, (sheet) => {
      let cur = '';
      let parent = null;
      let entries = [];
      let loading = false;
      const pathEl = sheet.querySelector('#fpPath');
      const listEl = sheet.querySelector('#fpList');
      const upBtn = sheet.querySelector('#fpUp');
      const errEl = sheet.querySelector('#fpError');
      const nameInput = sheet.querySelector('#fpNewName');
      const createBtn = sheet.querySelector('#fpCreate');
      const chooseBtn = sheet.querySelector('#fpChoose');
      const chooseLabel = sheet.querySelector('#fpChooseLabel');
      const bmEl = sheet.querySelector('#fpBookmarks');
      const setError = (msg) => { errEl.textContent = msg || ''; };
      const renderBookmarks = () => {
        let bh = '';
        for (const b of bookmarks) {
          if (b.id === 'home' && !isWindows) continue;
          bh += '<button class="bookmark-chip" type="button" data-fp-path="' + esc(b.path) + '">' + bookmarkIcon(b.icon) + ' ' + esc(b.label) + '</button>';
        }
        bmEl.innerHTML = bh;
        bmEl.classList.toggle('hidden', !bh);
      };
      const renderList = () => {
        pathEl.textContent = cur || '—';
        pathEl.title = cur || '';
        upBtn.disabled = !parent;
        chooseBtn.disabled = !cur || loading;
        if (!cur) {
          listEl.innerHTML = '<div class="fp-empty">Выберите папку из закладок</div>';
          return;
        }
        if (loading) {
          listEl.innerHTML = '<div class="fp-empty"><span class="spinner"></span> Загрузка…</div>';
          return;
        }
        if (!entries.length) {
          listEl.innerHTML = '<div class="fp-empty">Папок внутри нет — создайте новую в поле ниже</div>';
          return;
        }
        listEl.innerHTML = entries.map((e) =>
          '<button class="fp-row" type="button" role="listitem" data-fp-dir="' + esc(e.path) + '">' + svgIcon('folder') + '<span class="fp-row-name">' + esc(e.name) + '</span><span class="fp-row-chevron">›</span></button>'
        ).join('');
      };
      const loadDir = async (dir) => {
        setError('');
        loading = true;
        renderList();
        try {
          const res = await api('/api/fs/list?path=' + encodeURIComponent(dir));
          cur = res.path || dir;
          parent = res.parent || null;
          entries = (res.entries || []).filter((e) => e && e.isDir);
        } catch (e) {
          loading = false;
          renderList();
          setError('Не удалось открыть папку: ' + e.message);
          return;
        }
        loading = false;
        renderList();
        chooseLabel.textContent = opts.confirmLabel || 'Выбрать эту папку';
        listEl.scrollTop = 0;
      };
      renderBookmarks();
      if (start) loadDir(start);
      else renderList();
      sheet.addEventListener('click', (e) => {
        const b = e.target.closest('[data-fp-path]');
        if (b) { loadDir(b.getAttribute('data-fp-path')); return; }
        const row = e.target.closest('[data-fp-dir]');
        if (row) loadDir(row.getAttribute('data-fp-dir'));
      });
      upBtn.addEventListener('click', () => { if (parent) loadDir(parent); });
      const doCreate = async () => {
        const name = nameInput.value.trim();
        if (!cur) { setError('Сначала выберите папку'); return; }
        if (!name) { setError('Введите имя новой папки'); nameInput.focus(); return; }
        const bad = validateNewName(name);
        if (bad) { setError(bad); nameInput.focus(); return; }
        setError('');
        createBtn.disabled = true;
        try {
          const res = await api('/api/fs/mkdir', { method: 'POST', body: { path: joinPath(cur, name) } });
          nameInput.value = '';
          toast('Папка создана: ' + basename(res.path), 'ok');
          hapticNotify('success');
          await loadDir(res.path);
        } catch (err) {
          setError('Не удалось создать папку: ' + err.message);
        } finally {
          createBtn.disabled = false;
        }
      };
      createBtn.addEventListener('click', () => { doCreate(); });
      nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doCreate(); } });
      chooseBtn.addEventListener('click', () => { if (cur && !loading) closeModal(cur); });
      sheet.querySelector('#fpCancel').addEventListener('click', () => closeModal(null));
    });
  }

  async function openNewProjectFolderFlow() {
    const dir = await openFolderPicker({
      title: 'Новая папка проекта',
      text: 'Выберите каталог, в котором создать папку проекта, или выберите существующую папку.',
      confirmLabel: 'Выбрать эту папку',
    });
    if (!dir) return;
    await selectProject(dir);
    loadProjects().catch(() => {});
  }

  // ---- Отправка промпта, редактор, вложения, очередь, остановка ----
  const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
  const MAX_ATTACHMENTS_COUNT = 10;
  let promptGrowRaf = 0;
  let promptMirrorEl = null;

  function getPromptMirror() {
    if (promptMirrorEl && promptMirrorEl.isConnected) return promptMirrorEl;
    let mirror = $('promptMirror');
    if (!mirror) {
      mirror = document.createElement('textarea');
      mirror.id = 'promptMirror';
      mirror.className = 'prompt-input prompt-mirror';
      mirror.rows = 1;
      mirror.readOnly = true;
      mirror.tabIndex = -1;
      mirror.setAttribute('aria-hidden', 'true');
      document.body.appendChild(mirror);
    }
    promptMirrorEl = mirror;
    return mirror;
  }

  // Измеряем естественную высоту текста в скрытом зеркале, не трогая видимый textarea:
  // так автоувеличение не сбрасывает scrollTop и выделение (важно для iOS WebView).
  function computePromptNaturalHeight(el) {
    const mirror = getPromptMirror();
    const rect = el.getBoundingClientRect();
    const width = Math.max(40, Math.round(rect.width));
    if (mirror.__width !== width) {
      mirror.style.width = width + 'px';
      mirror.__width = width;
    }
    mirror.value = el.value || '';
    const cs = getComputedStyle(el);
    const borderY = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    return mirror.scrollHeight + borderY;
  }

  function applyPromptHeight() {
    const el = $('promptInput');
    if (!el) return;
    if (!el.getClientRects().length) return;
    const natural = computePromptNaturalHeight(el);
    const cs = getComputedStyle(el);
    let maxH = parseFloat(cs.maxHeight);
    if (!isFinite(maxH) || maxH <= 0) maxH = 280;
    const target = Math.round(Math.max(44, Math.min(maxH, natural)));
    const scrollable = natural > maxH + 1;
    if (el.__lastPromptH !== target) {
      el.style.height = target + 'px';
      el.__lastPromptH = target;
    }
    if (el.classList.contains('scrollable') !== scrollable) el.classList.toggle('scrollable', scrollable);
  }

  function autoGrowPrompt() {
    if (promptGrowRaf) return;
    promptGrowRaf = requestAnimationFrame(() => {
      promptGrowRaf = 0;
      applyPromptHeight();
    });
  }

  function clearPromptInput() {
    const el = $('promptInput');
    if (!el) return;
    el.value = '';
    el.scrollTop = 0;
    autoGrowPrompt();
  }

  function getComposerAttachments() {
    const op = state.opencode;
    if (!Array.isArray(op.composerAttachments)) op.composerAttachments = [];
    return op.composerAttachments;
  }

  function renderComposerAttachments() {
    const host = $('promptAttachments');
    if (!host) return;
    const list = getComposerAttachments();
    if (!list.length) {
      host.classList.add('hidden');
      host.innerHTML = '';
      return;
    }
    host.classList.remove('hidden');
    let html = '';
    for (const a of list) {
      let meta;
      if (a.status === 'uploading') meta = 'загрузка…';
      else if (a.status === 'error') meta = 'ошибка' + (a.error ? ': ' + a.error : '');
      else meta = humanSize(a.size || 0);
      const cls = 'attach-chip' + (a.status === 'error' ? ' error' : '') + (a.status === 'uploading' ? ' uploading' : '');
      html += '<div class="' + cls + '" data-attach-id="' + esc(a.localId) + '">' +
        '<span class="attach-ico">' + (a.status === 'uploading' ? '<span class="spinner"></span>' : fileIcon(a.name)) + '</span>' +
        '<span class="attach-main"><span class="attach-name">' + esc(a.name) + '</span><span class="attach-meta">' + esc(meta) + '</span></span>' +
        '<button class="attach-remove" type="button" data-attach-remove="' + esc(a.localId) + '" aria-label="Убрать вложение" title="Убрать вложение">×</button>' +
        '</div>';
    }
    host.innerHTML = html;
  }

  function removeComposerAttachment(localId) {
    const list = getComposerAttachments();
    const idx = list.findIndex((x) => x.localId === localId);
    if (idx < 0) return false;
    const item = list[idx];
    if (item && item.xhr) { try { item.xhr.abort(); } catch (e) {} }
    list.splice(idx, 1);
    renderComposerAttachments();
    updateComposerUi();
    return true;
  }

  function clearComposerAttachments() {
    const list = getComposerAttachments();
    for (const item of list) {
      if (item && item.xhr) { try { item.xhr.abort(); } catch (e) {} }
    }
    state.opencode.composerAttachments = [];
    renderComposerAttachments();
    updateComposerUi();
  }

  function serializeComposerAttachments() {
    return getComposerAttachments()
      .filter((a) => a.status === 'ready' && a.serverId)
      .map((a) => ({ id: a.serverId, name: a.name, size: a.size || 0, mime: a.mime || 'application/octet-stream' }));
  }

  function hasUploadingAttachments() {
    return getComposerAttachments().some((a) => a.status === 'uploading');
  }

  function uploadComposerAttachment(item, file) {
    const xhr = new XMLHttpRequest();
    item.xhr = xhr;
    const url = '/api/attachments/upload?name=' + encodeURIComponent(file.name || item.name) +
      '&mime=' + encodeURIComponent(file.type || item.mime || 'application/octet-stream');
    xhr.open('POST', url);
    const headers = authHeaders();
    for (const k in headers) xhr.setRequestHeader(k, headers[k]);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch (e) {}
      item.xhr = null;
      const cur = getComposerAttachments().find((a) => a.localId === item.localId);
      if (!cur) return;
      if (xhr.status >= 200 && xhr.status < 300 && data && data.ok) {
        cur.serverId = data.id;
        cur.name = data.name || cur.name;
        cur.size = data.size || cur.size;
        cur.mime = data.mime || cur.mime;
        cur.status = 'ready';
        cur.error = '';
        renderComposerAttachments();
        updateComposerUi();
      } else {
        cur.status = 'error';
        cur.error = (data && data.error) || ('HTTP ' + xhr.status);
        renderComposerAttachments();
        updateComposerUi();
        toast('Не удалось загрузить «' + cur.name + '»: ' + cur.error, 'err');
      }
    };
    xhr.onerror = () => {
      item.xhr = null;
      const cur = getComposerAttachments().find((a) => a.localId === item.localId);
      if (cur && cur.status === 'uploading') {
        cur.status = 'error';
        cur.error = 'сетевая ошибка';
        renderComposerAttachments();
        updateComposerUi();
        toast('Не удалось загрузить «' + cur.name + '»', 'err');
      }
    };
    xhr.onabort = () => { item.xhr = null; };
    xhr.send(file);
  }

  function addComposerAttachments(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const list = getComposerAttachments();
    let added = 0;
    for (const file of files) {
      if (list.length >= MAX_ATTACHMENTS_COUNT) { toast('Максимум ' + MAX_ATTACHMENTS_COUNT + ' вложений', 'err'); break; }
      if ((file.size || 0) > MAX_ATTACHMENT_BYTES) { toast('Файл «' + file.name + '» больше 20 МБ', 'err'); continue; }
      const item = {
        localId: 'a_' + Date.now() + '_' + (++state.opencode.attachSeq),
        name: file.name || 'file',
        size: file.size || 0,
        mime: file.type || 'application/octet-stream',
        status: 'uploading',
        serverId: '',
        error: '',
        xhr: null,
      };
      list.push(item);
      added++;
      uploadComposerAttachment(item, file);
    }
    if (added) {
      renderComposerAttachments();
      updateComposerUi();
    }
  }

  function updateComposerUi() {
    const input = $('promptInput');
    const btn = $('btnSend');
    if (!input || !btn) return;
    const hasText = String(input.value || '').trim().length > 0;
    const atts = getComposerAttachments();
    const hasContent = hasText || atts.length > 0;
    const uploading = atts.some((a) => a.status === 'uploading');
    btn.classList.toggle('send-hidden', !hasContent);
    btn.setAttribute('aria-hidden', hasContent ? 'false' : 'true');
    btn.tabIndex = hasContent ? 0 : -1;
    btn.disabled = Boolean(state.opencode.sending || uploading);
    btn.setAttribute('aria-busy', uploading ? 'true' : 'false');
  }

  function renderPromptQueue() {
    const host = $('promptQueue');
    const op = state.opencode;
    if (!host) return;
    const queue = Array.isArray(op.promptQueue) ? op.promptQueue : [];
    if (!queue.length) {
      host.classList.add('hidden');
      host.classList.remove('paused');
      host.innerHTML = '';
      return;
    }
    host.classList.remove('hidden');
    host.classList.toggle('paused', Boolean(op.queuePaused));
    let html = '<div class="pq-head"><span class="pq-title">Очередь сообщений · <span class="pq-count">' + queue.length + '</span></span>';
    if (op.queuePaused) html += '<button class="pq-resume" id="queueResumeBtn" type="button">' + svgIcon('play') + ' Продолжить</button>';
    html += '</div><div class="pq-list">';
    queue.forEach((item, idx) => {
      const atts = Array.isArray(item.attachments) ? item.attachments : [];
      const label = item.text || (atts.length ? atts.map((a) => a.name).join(', ') : '');
      html += '<div class="pq-item" data-queue-id="' + esc(item.id) + '" data-queue-index="' + (idx + 1) + '">' +
        '<span class="pq-num">' + (idx + 1) + '</span>' +
        '<span class="pq-text">' + esc(label) + '</span>' +
        (atts.length ? '<span class="pq-attach" title="' + esc(atts.map((a) => a.name).join(', ')) + '">' + svgIcon('pin') + ' ' + atts.length + '</span>' : '') +
        '<button class="pq-cancel" type="button" data-queue-cancel="' + esc(item.id) + '" aria-label="Убрать из очереди" title="Убрать из очереди">×</button>' +
        '</div>';
    });
    html += '</div>';
    if (op.queuePaused) html += '<div class="pq-hint">Остановлено: подтвердите отправку следующего шага кнопкой «Продолжить».</div>';
    host.innerHTML = html;
  }

  function enqueuePrompt(text, attachments) {
    const op = state.opencode;
    const atts = (Array.isArray(attachments) ? attachments : []).map((a) => ({
      id: a.id,
      name: a.name,
      size: Number(a.size) || 0,
      mime: a.mime || 'application/octet-stream',
    }));
    const item = {
      id: 'q_' + Date.now() + '_' + (++op.queueSeq),
      text: String(text || '').trim(),
      attachments: atts,
      sessionID: op.session ? op.session.id : null,
    };
    op.promptQueue.push(item);
    renderPromptQueue();
    return item;
  }

  function removeQueueItem(id) {
    const op = state.opencode;
    const idx = op.promptQueue.findIndex((x) => x.id === id);
    if (idx < 0) return false;
    op.promptQueue.splice(idx, 1);
    if (!op.promptQueue.length) op.queuePaused = false;
    renderPromptQueue();
    return true;
  }

  function clearPromptQueue() {
    const op = state.opencode;
    clearTimeout(op.queueTimer);
    op.queueTimer = null;
    op.promptQueue = [];
    op.queuePaused = false;
    renderPromptQueue();
  }

  function isComposerBusy() {
    const op = state.opencode;
    return Boolean(op.sending || op.running || op.live || (op.promptQueue.length > 0 && !op.queuePaused));
  }

  function scheduleQueuePump(delay) {
    const op = state.opencode;
    clearTimeout(op.queueTimer);
    op.queueTimer = setTimeout(() => {
      op.queueTimer = null;
      pumpPromptQueue().catch(() => {});
    }, typeof delay === 'number' ? delay : 60);
  }

  function resumePromptQueue() {
    const op = state.opencode;
    if (!op.promptQueue.length) return;
    op.queuePaused = false;
    renderPromptQueue();
    scheduleQueuePump(30);
  }

  async function pumpPromptQueue() {
    const op = state.opencode;
    if (!op.session || !op.promptQueue.length || op.queuePaused) return;
    if (op.sending || op.running) return;
    if (op.live) {
      if (!op.live.finished) return;
      // Ждём reconcileAfterTurn(), который уберёт live и обновит историю
      scheduleQueuePump(160);
      return;
    }
    const item = op.promptQueue[0];
    if (!item) return;
    if (item.sessionID && op.session.id !== item.sessionID) {
      op.promptQueue.shift();
      renderPromptQueue();
      if (op.promptQueue.length) scheduleQueuePump(20);
      return;
    }
    op.promptQueue.shift();
    renderPromptQueue();
    const ok = await sendPromptText(item.text, {
      clearInput: false,
      fromQueue: true,
      attachments: Array.isArray(item.attachments) ? item.attachments : [],
    });
    if (!ok) {
      if (!op.promptQueue.some((x) => x.id === item.id)) op.promptQueue.unshift(item);
      op.queuePaused = true;
      renderPromptQueue();
    }
  }

  async function sendPromptText(text, opts) {
    opts = opts || {};
    const op = state.opencode;
    const input = $('promptInput');
    const attachments = Array.isArray(opts.attachments) ? opts.attachments : [];
    const plainText = String(text || '').trim();
    if ((!plainText && !attachments.length) || op.sending) return false;
    op.sending = true;
    updateRunUi();
    const wasSession = op.session ? op.session.id : null;
    const body = { text: plainText };
    if (attachments.length) {
      body.attachments = attachments.map((a) => ({
        id: a.id,
        name: a.name,
        mime: a.mime || 'application/octet-stream',
      }));
    }
    if (wasSession) body.sessionID = wasSession;
    else {
      if (op.selectedAgent) body.agent = op.selectedAgent;
      const m = currentModelRef();
      if (m) body.model = m;
    }
    let res;
    try {
      res = await api('/api/prompt', { method: 'POST', body: body });
    } catch (e) {
      op.sending = false;
      updateRunUi();
      if (e.status !== 401) toast('Не удалось отправить: ' + e.message, 'err');
      return false;
    }
    op.sending = false;
    if (opts.clearInput !== false) {
      clearPromptInput();
    }
    if (opts.clearAttachments) clearComposerAttachments();
    updateComposerUi();
    op.systemNotice = null;
    setPinnedToBottom(true);
    const sid = res.sessionID;
    const msgAttachments = attachments.map((a) => ({
      name: a.name,
      size: Number(a.size) || 0,
      mime: a.mime || 'application/octet-stream',
    }));
    const tempUser = {
      id: 'tmp_' + Date.now(),
      type: 'user',
      time: Date.now(),
      text: plainText,
      attachments: msgAttachments,
    };
    if (!wasSession || wasSession !== sid) {
      // Первый промпт создал новую сессию — подключаемся к ней
      op.messages = [tempUser];
      op.messagesKey = '';
      op.live = newLive();
      op.running = true;
      renderMessages();
      renderLiveNow();
      updateRunUi();
      scrollToBottom(true);
      await attachSession(sid, { preserveQueue: true });
      // Если к моменту подключения модель уже ответила и события завершения не застали — подстрахуемся
      if (op.session && op.session.id === sid && op.running && op.live && !op.live.parts.length) {
        setTimeout(async () => {
          if (op.session && op.session.id === sid && op.live && !op.live.parts.length) {
            const r = await refreshMessages({ silent: true });
            if (r && r.running === false && op.live && !op.live.parts.length) { op.running = false; op.live = null; renderAllOpenCode(); }
          }
        }, 2500);
      }
      refreshSessionsQuiet();
    } else {
      op.messages.push(tempUser);
      ensureLive();
      op.running = true;
      renderMessages();
      scheduleLiveRender();
      updateRunUi();
      scrollToBottom(true);
    }
    updateRunUi();
    return true;
  }

  async function sendPrompt() {
    const op = state.opencode;
    const input = $('promptInput');
    const text = String(input.value || '').trim();
    const list = getComposerAttachments();
    if (list.some((a) => a.status === 'uploading')) {
      toast('Дождитесь загрузки вложений');
      return;
    }
    const attachments = serializeComposerAttachments();
    if (!text && !attachments.length) {
      if (list.length) toast('Уберите файлы с ошибкой загрузки');
      return;
    }
    if (isComposerBusy()) {
      enqueuePrompt(text, attachments);
      clearPromptInput();
      clearComposerAttachments();
      updateComposerUi();
      setPinnedToBottom(true);
      schedulePinToBottom();
      toast('Сообщение добавлено в очередь');
      return;
    }
    // Ручная отправка в idle: если очередь пуста, снимаем паузу после остановки
    if (!op.promptQueue.length && op.queuePaused) {
      op.queuePaused = false;
      renderPromptQueue();
    }
    await sendPromptText(text, { clearInput: true, clearAttachments: true, attachments: attachments });
  }

  async function stopSession() {
    const op = state.opencode;
    if (!op.session) return;
    op.queuePaused = true;
    if (op.promptQueue.length) renderPromptQueue();
    try {
      const res = await api('/api/interrupt', { method: 'POST', body: { sessionID: op.session.id } });
      const suffix = op.promptQueue.length ? ' · очередь на паузе' : '';
      toast(res.interrupted ? 'Останавливаю выполнение…' + suffix : 'Сессия сейчас не выполняется');
    } catch (e) {
      if (e.status !== 401) toast('Ошибка: ' + e.message, 'err');
    }
  }

  // =========================================================================
  // Drawer
  // =========================================================================
  const NOTIFY_ITEMS = [
    { key: 'permissions', icon: 'shield', label: 'Разрешения', title: 'Запросы разрешений OpenCode' },
    { key: 'taskCompleted', icon: 'check', label: 'Задачи', title: 'Завершение задач' },
    { key: 'userInputRequired', icon: 'help', label: 'Вопросы', title: 'Вопросы и подтверждения' },
    { key: 'errors', icon: 'alert', label: 'Ошибки', title: 'Ошибки и туннель' },
    { key: 'onlyWhenWebAppClosed', icon: 'smartphone', label: 'Только без WebApp', title: 'Не отправлять уведомления, пока открыт WebApp' },
  ];

  function renderNotifications() {
    const host = $('notifyList');
    if (!host) return;
    const n = state.notifications || {};
    const saving = state.notificationsSaving;
    host.innerHTML = NOTIFY_ITEMS.map((item) => {
      const on = Boolean(n[item.key]);
      const busy = saving && saving.has(item.key);
      const hint = item.title || item.label;
      return '<button type="button" class="notify-toggle' + (on ? ' on' : '') + '" data-notify-key="' + esc(item.key) + '"' +
        ' role="switch" aria-checked="' + (on ? 'true' : 'false') + '" aria-label="' + esc(hint + (on ? ' — включено' : ' — выключено')) + '" title="' + esc(hint) + '"' + (busy ? ' disabled' : '') + '>' +
        '<span class="notify-ico">' + svgIcon(item.icon) + '</span>' +
        '<span class="notify-text">' + esc(item.label) + '</span>' +
        '<span class="notify-pill" aria-hidden="true"></span></button>';
    }).join('');
  }

  async function loadNotifications() {
    try {
      const res = await api('/api/settings');
      if (res && res.notifications) state.notifications = Object.assign({}, state.notifications, res.notifications);
      state.notificationsLoaded = true;
      const saved = $('notifySaved');
      if (saved) saved.textContent = '';
      renderNotifications();
    } catch (e) {
      if (e.status !== 401) {
        const saved = $('notifySaved');
        if (saved) saved.textContent = 'ошибка загрузки';
      }
    }
  }

  async function toggleNotification(key) {
    const item = NOTIFY_ITEMS.find((x) => x.key === key);
    if (!item || state.notificationsSaving.has(key)) return;
    const prev = Boolean(state.notifications[key]);
    const next = !prev;
    state.notifications[key] = next;
    state.notificationsSaving.add(key);
    renderNotifications();
    try {
      const res = await api('/api/settings', { method: 'POST', body: { notifications: { [key]: next } } });
      if (res && res.notifications) state.notifications = Object.assign({}, state.notifications, res.notifications);
      const saved = $('notifySaved');
      if (saved) saved.textContent = 'сохранено';
      hapticNotify('success');
      toast((item.title || item.label) + ': ' + (next ? 'включено' : 'выключено'));
    } catch (e) {
      state.notifications[key] = prev;
      if (e.status !== 401) toast('Не удалось сохранить уведомления: ' + e.message, 'err');
    } finally {
      state.notificationsSaving.delete(key);
      renderNotifications();
    }
  }

  function openDrawer() {
    const op = state.opencode;
    const drawer = $('drawer');
    drawer.classList.add('open');
    drawer.removeAttribute('inert');
    drawer.setAttribute('aria-hidden', 'false');
    $('drawerBackdrop').classList.add('open');
    $('drawerStatus').textContent = (state.status && state.status.opencode && state.status.opencode.connected)
      ? ('OpenCode v' + (state.status.opencode.version || '?') + ' · ' + (state.status.opencode.source || ''))
      : 'OpenCode недоступен';
    renderProjectSelect();
    renderSessionsList();
    renderNotifications();
    loadNotifications().catch(() => {});
    if (op.session && op.session.directory) state.status.activeProjectDir = op.session.directory;
    Promise.allSettled([loadProjects(), loadSessions()]).then(() => { renderProjectSelect(); renderSessionsList(); });
  }
  function closeDrawer() {
    const drawer = $('drawer');
    drawer.classList.remove('open');
    drawer.setAttribute('inert', '');
    drawer.setAttribute('aria-hidden', 'true');
    $('drawerBackdrop').classList.remove('open');
  }

  // =========================================================================
  // Файловый менеджер (независимый от OpenCode)
  // =========================================================================
  function setFilesBusy(b) {
    state.files.loading = b;
    renderFsList();
  }

  async function initFiles(force) {
    const f = state.files;
    if (f.loaded && !force) return;
    if (!force && f.initPromise) return f.initPromise;
    const run = (async () => {
      try {
        const bm = await api('/api/fs/bookmarks');
        f.bookmarks = bm.bookmarks || [];
        f.isWindows = Boolean(bm.isWindows);
        f.homeDir = bm.homeDir || '';
        renderBookmarks();
        if (f.isWindows) await loadDrives();
        else await fsList(f.homeDir || '');
        f.loaded = true;
      } catch (e) {
        if (e.status !== 401) { $('fsList').innerHTML = '<div class="fs-loading" style="color:var(--red)">Не удалось загрузить файлы: ' + esc(e.message) + '</div>'; }
      }
    })();
    if (!force) {
      f.initPromise = run;
      run.then(() => { if (f.initPromise === run) f.initPromise = null; });
    }
    return run;
  }

  function renderBookmarks() {
    const f = state.files;
    const host = $('fsBookmarks');
    let html = '';
    if (f.isWindows) {
      const active = Boolean(f.drives);
      html += '<button class="bookmark-chip' + (active ? ' active' : '') + '" type="button" data-bm-drives="1">' + svgIcon('drive') + ' Диски</button>';
    }
    for (const b of f.bookmarks) {
      if (b.id === 'home' && !f.isWindows) continue;
      if (b.exists === false) continue;
      const active = !f.drives && f.path && samePathLoose(f.path, b.path);
      html += '<button class="bookmark-chip' + (active ? ' active' : '') + '" type="button" data-bm-path="' + esc(b.path) + '">' + bookmarkIcon(b.icon) + ' ' + esc(b.label) + '</button>';
    }
    host.innerHTML = html;
  }

  function renderCrumbs() {
    const f = state.files;
    const host = $('fsCrumbs');
    if (f.drives) {
      host.innerHTML = '<span class="crumb last">' + svgIcon('drive') + ' Диски</span>';
      return;
    }
    if (!f.path) { host.innerHTML = ''; return; }
    const segs = splitPathSegments(f.path);
    let html = '';
    segs.forEach((seg, i) => {
      if (i > 0) html += '<span class="crumb-sep">›</span>';
      html += '<button class="crumb' + (i === segs.length - 1 ? ' last' : '') + '" type="button" data-crumb="' + esc(seg.path) + '">' + esc(seg.label) + '</button>';
    });
    host.innerHTML = html;
    requestAnimationFrame(() => { host.scrollLeft = host.scrollWidth; });
  }

  function splitPathSegments(s) {
    const str = String(s || '');
    const segs = [];
    if (/^[A-Za-z]:[\\/]/.test(str)) {
      const root = str.slice(0, 3);
      segs.push({ label: str.slice(0, 2), path: root });
      let cur = root;
      for (const part of str.slice(3).split(/[\\/]+/).filter(Boolean)) {
        cur = cur.replace(/[\\/]+$/, '') + '\\' + part;
        segs.push({ label: part, path: cur });
      }
    } else if (str.startsWith('\\\\')) {
      let cur = '\\\\';
      str.slice(2).split(/[\\/]+/).filter(Boolean).forEach((part, i) => {
        cur += (i === 0 ? part : '\\' + part);
        segs.push({ label: part, path: cur });
      });
    } else {
      segs.push({ label: '/', path: '/' });
      let cur = '';
      for (const part of str.split('/').filter(Boolean)) { cur += '/' + part; segs.push({ label: part, path: cur }); }
    }
    return segs;
  }

  function highlightMatch(name, filter) {
    if (!filter) return esc(name);
    const lower = String(name).toLowerCase();
    const idx = lower.indexOf(filter);
    if (idx < 0) return esc(name);
    return esc(name.slice(0, idx)) + '<span class="hl">' + esc(name.slice(idx, idx + filter.length)) + '</span>' + esc(name.slice(idx + filter.length));
  }

  function driveTypeLabel(t) {
    switch (t) { case 2: return 'съёмный'; case 3: return 'локальный'; case 4: return 'сетевой'; case 5: return 'CD/DVD'; case 6: return 'RAM-диск'; default: return ''; }
  }

  function updateFilesMeta() {
    const f = state.files;
    $('filesSub').textContent = f.drives ? 'Выбор диска' : (f.path || 'Независимый файловый менеджер');
    const canCreate = !f.drives && Boolean(f.path);
    $('filesAddBtn').style.opacity = canCreate ? '1' : '.6';
  }

  function renderFilesAll() {
    renderBookmarks();
    renderCrumbs();
    updateFilesMeta();
    renderFsList();
  }

  // Скелетон-заглушка списка файлов (плавная загрузка без «прыжков» интерфейса)
  function fsSkeletonHtml() {
    let html = '<div class="fs-skeleton" aria-busy="true" aria-label="Загрузка списка файлов"><span class="sr-only">Загрузка…</span>';
    for (let i = 0; i < 7; i++) {
      html += '<div class="fs-sk-row"><span class="sk sk-ico"></span><span class="fs-sk-main"><span class="sk sk-name"></span><span class="sk sk-meta"></span></span></div>';
    }
    return html + '</div>';
  }

  function renderFsList() {
    const f = state.files;
    const listEl = $('fsList');
    if (f.loading) {
      listEl.innerHTML = fsSkeletonHtml();
      $('fsCount').textContent = '';
      return;
    }
    if (f.drives) {
      const drives = f.drives;
      $('fsCount').textContent = drives.length + ' ' + plural(drives.length, 'диск', 'диска', 'дисков');
      listEl.innerHTML = drives.map((d) => {
        const extra = d.volume ? ' — ' + d.volume : '';
        const type = driveTypeLabel(d.driveType);
        const size = d.totalText ? ('свободно ' + d.freeText + ' из ' + d.totalText) : '';
        return '<div class="fs-row fs-drive" data-drive="' + esc(d.path) + '" role="button" tabindex="0"><span class="fs-ico">' + svgIcon('drive') + '</span><span class="fs-main"><span class="fs-name">' + esc(d.path + extra) + '</span><span class="fs-meta">' + esc([type, size].filter(Boolean).join(' · ')) + '</span></span></div>';
      }).join('') || '<div class="fs-loading">Диски не найдены</div>';
      listEl.querySelectorAll('[data-drive]').forEach((el) => {
        el.addEventListener('click', () => fsList(el.getAttribute('data-drive')));
      });
      return;
    }
    if (!f.loaded && !f.path) {
      listEl.innerHTML = fsSkeletonHtml();
      return;
    }
    const filter = f.filter.trim().toLowerCase();
    const all = f.entries || [];
    const entries = filter ? all.filter((e) => String(e.name).toLowerCase().includes(filter)) : all;
    $('fsCount').textContent = filter ? (entries.length + ' из ' + all.length) : (all.length + ' ' + plural(all.length, 'элемент', 'элемента', 'элементов'));
    if (!all.length) {
      listEl.innerHTML = '<div class="empty-state" style="padding:34px 14px"><div class="empty-icon">' + svgIcon('folder') + '</div><div class="empty-title" style="font-size:16px">Папка пуста</div><div class="empty-text">Нажмите <b>＋</b> справа вверху, чтобы создать файл, папку или загрузить файл с телефона.</div></div>';
      return;
    }
    if (!entries.length) {
      listEl.innerHTML = '<div class="empty-state" style="padding:34px 14px"><div class="empty-icon">' + svgIcon('grep') + '</div><div class="empty-text">Ничего не найдено по фильтру «' + esc(f.filter.trim()) + '»</div></div>';
      return;
    }
    listEl.innerHTML = entries.map((e) => {
      const idx = all.indexOf(e);
      const icon = e.isDir ? svgIcon('folder') : fileIcon(e.name);
      const meta = (e.isDir ? 'папка' : humanSize(e.size)) + (e.mtime ? ' · ' + fmtShort(e.mtime) : '') + (e.isSymlink ? ' · ссылка' : '');
      return '<div class="fs-row" data-idx="' + idx + '" role="button" tabindex="0"><span class="fs-ico' + (e.isDir ? ' dir' : '') + '">' + icon + '</span>' +
        '<span class="fs-main"><span class="fs-name">' + highlightMatch(e.name, filter) + '</span><span class="fs-meta">' + esc(meta) + '</span></span>' +
        '<button class="fs-more" type="button" data-more="' + idx + '" aria-label="Действия">⋯</button></div>';
    }).join('');
    listEl.querySelectorAll('.fs-row').forEach((row) => {
      row.addEventListener('click', (ev) => {
        if (ev.target.closest('[data-more]')) return;
        const e = all[Number(row.getAttribute('data-idx'))];
        if (!e) return;
        if (e.isDir) fsList(e.path); else openFile(e);
      });
    });
    listEl.querySelectorAll('[data-more]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const e = all[Number(btn.getAttribute('data-more'))];
        if (e) showEntryActions(e);
      });
    });
  }

  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  async function loadDrives() {
    const f = state.files;
    const reqId = ++f.reqSeq;
    setFilesBusy(true);
    try {
      const res = await api('/api/fs/drives');
      if (reqId !== f.reqSeq) return;
      f.drives = res.drives || [];
      f.path = null; f.parent = null; f.entries = []; f.filter = '';
      $('fsFilter').value = '';
    } catch (e) {
      if (reqId === f.reqSeq && e.status !== 401) toast('Не удалось получить диски: ' + e.message, 'err');
    } finally {
      if (reqId === f.reqSeq) {
        f.loading = false;
        renderFilesAll();
      }
    }
  }

  async function fsList(path) {
    const f = state.files;
    const reqId = ++f.reqSeq;
    setFilesBusy(true);
    try {
      const res = await api('/api/fs/list' + (path ? '?path=' + encodeURIComponent(path) : ''));
      if (reqId !== f.reqSeq) return;
      f.drives = null;
      f.path = res.path;
      f.parent = res.parent;
      f.entries = res.entries || [];
      f.filter = '';
      $('fsFilter').value = '';
      f.loaded = true;
    } catch (e) {
      if (reqId === f.reqSeq && e.status !== 401) toast('Не удалось открыть папку: ' + e.message, 'err');
    } finally {
      if (reqId === f.reqSeq) {
        f.loading = false;
        renderFilesAll();
        $('fsList').scrollTop = 0;
      }
    }
  }

  function fileExistsInCurrent(name) {
    const f = state.files;
    return (f.entries || []).some((e) => String(e.name).toLowerCase() === String(name).toLowerCase());
  }
  const validateNewName = (v) => {
    if (/[\\/:*?"<>|]/.test(v)) return 'Имя не должно содержать \\ / : * ? " < > |';
    if (v === '.' || v === '..') return 'Недопустимое имя';
    return '';
  };

  function showEntryActions(e) {
    const f = state.files;
    const actions = [];
    if (e.isDir) actions.push({ iconHtml: svgIcon('folderOpen'), label: 'Открыть', onClick: () => fsList(e.path) });
    else {
      actions.push({ iconHtml: svgIcon('edit'), label: 'Открыть / редактировать', onClick: () => openFile(e) });
      actions.push({ iconHtml: svgIcon('download'), label: 'Скачать на телефон', onClick: () => downloadEntry(e).catch((err) => toast('Ошибка скачивания: ' + err.message, 'err')) });
    }
    actions.push({ iconHtml: svgIcon('edit'), label: 'Переименовать', onClick: () => renameEntry(e) });
    actions.push({ iconHtml: svgIcon('copy'), label: 'Дублировать', onClick: () => duplicateEntry(e) });
    actions.push({ iconHtml: svgIcon('trash'), label: 'Удалить', danger: true, onClick: () => deleteEntry(e) });
    showActionSheet({ title: e.name, subtitle: (e.isDir ? 'папка' : humanSize(e.size)) + ' · ' + e.path, actions });
  }

  async function refreshCurrentFolder() {
    const f = state.files;
    if (f.path) await fsList(f.path);
    else if (f.drives) await loadDrives();
  }

  async function renameEntry(e) {
    const newName = await showPrompt({ title: 'Переименовать', label: 'Новое имя', value: e.name, confirmLabel: 'Переименовать', validate: validateNewName, selectAll: true });
    if (!newName || newName === e.name) return;
    try {
      const res = await api('/api/fs/rename', { method: 'POST', body: { path: e.path, newName: newName } });
      toast('Переименовано: ' + basename(res.path), 'ok');
      await refreshCurrentFolder();
    } catch (err) {
      toast('Не удалось переименовать: ' + err.message, 'err');
    }
  }

  async function duplicateEntry(e) {
    try {
      const res = await api('/api/fs/duplicate', { method: 'POST', body: { path: e.path } });
      toast('Создана копия: ' + basename(res.path), 'ok');
      await refreshCurrentFolder();
    } catch (err) {
      toast('Не удалось дублировать: ' + err.message, 'err');
    }
  }

  async function deleteEntry(e) {
    const ok = await showConfirm({
      title: 'Удалить «' + e.name + '»?',
      text: e.isDir
        ? 'Папка будет удалена. Перед удалением мост создаст резервную копию в backups/ (для папок в пределах лимита 1 ГБ / 20 000 элементов).'
        : 'Файл будет удалён. Перед удалением мост автоматически сохранит резервную копию в backups/.',
      confirmLabel: 'Удалить',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api('/api/fs/delete', { method: 'POST', body: { path: e.path, confirm: true } });
      toast('Удалено' + (res.backupPath ? ' · резервная копия сохранена' : ''), 'ok');
      await refreshCurrentFolder();
    } catch (err) {
      toast('Не удалось удалить: ' + err.message, 'err');
    }
  }

  async function createFile() {
    const f = state.files;
    if (!f.path) { toast('Сначала откройте папку', 'err'); return; }
    let suggested = 'new-file.txt';
    for (let i = 1; fileExistsInCurrent(suggested); i++) suggested = 'new-file-' + i + '.txt';
    const name = await showPrompt({ title: 'Новый файл', text: 'Файл будет создан в:\n' + f.path, label: 'Имя файла', value: suggested, confirmLabel: 'Создать', validate: validateNewName, selectAll: true });
    if (!name) return;
    if (fileExistsInCurrent(name)) { toast('Файл или папка с таким именем уже существует', 'err'); return; }
    try {
      const full = joinPath(f.path, name);
      const res = await api('/api/fs/create', { method: 'POST', body: { path: full, content: '' } });
      toast('Файл создан', 'ok');
      await fsList(f.path);
      openFile({ path: res.path, name: name, size: res.size || 0 });
    } catch (err) {
      toast('Не удалось создать файл: ' + err.message, 'err');
    }
  }

  async function createFolder() {
    const f = state.files;
    if (!f.path) { toast('Сначала откройте папку', 'err'); return; }
    let suggested = 'new-folder';
    for (let i = 1; fileExistsInCurrent(suggested); i++) suggested = 'new-folder-' + i;
    const name = await showPrompt({ title: 'Новая папка', text: 'Папка будет создана в:\n' + f.path, label: 'Имя папки', value: suggested, confirmLabel: 'Создать', validate: validateNewName, selectAll: true });
    if (!name) return;
    if (fileExistsInCurrent(name)) { toast('Файл или папка с таким именем уже существует', 'err'); return; }
    try {
      await api('/api/fs/mkdir', { method: 'POST', body: { path: joinPath(f.path, name) } });
      toast('Папка создана', 'ok');
      await fsList(f.path);
    } catch (err) {
      toast('Не удалось создать папку: ' + err.message, 'err');
    }
  }

  function offerSave(file, name) {
    const old = document.getElementById('saveReadyBar');
    if (old) old.remove();
    const bar = document.createElement('div');
    bar.id = 'saveReadyBar';
    bar.style.cssText = 'position:fixed;left:16px;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:200;';
    const btn = document.createElement('button');
    btn.className = 'btn primary';
    btn.type = 'button';
    btn.style.width = '100%';
    btn.textContent = 'Сохранить «' + name + '»';
    btn.addEventListener('click', async () => {
      try {
        await navigator.share({ files: [file], title: name });
        bar.remove();
        toast('Готово', 'ok');
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        toast('Не удалось открыть «Поделиться»: ' + (err && err.name ? err.name : 'ошибка'), 'err');
      }
    });
    bar.appendChild(btn);
    document.body.appendChild(bar);
    toast('Файл готов — нажмите «Сохранить»', 'ok');
  }

  async function downloadEntry(e) {
    toast('Скачивание «' + e.name + '»…');
    const resp = await fetch('/api/fs/read?download=1&path=' + encodeURIComponent(e.path), { headers: authHeaders(), credentials: 'same-origin' });
    if (!resp.ok) {
      let msg = 'HTTP ' + resp.status;
      try { const j = await resp.json(); if (j && j.error) msg = j.error; } catch (err) {}
      throw new Error(msg);
    }
    const total = Number(resp.headers.get('Content-Length')) || 0;
    let blob;
    if (resp.body && resp.body.getReader && total) {
      const reader = resp.body.getReader();
      const chunks = [];
      let got = 0;
      let lastShown = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        got += value.length;
        if (Date.now() - lastShown > 400) {
          lastShown = Date.now();
          toast('Скачивание «' + e.name + '»: ' + Math.floor((got / total) * 100) + '%');
        }
      }
      blob = new Blob(chunks, { type: 'application/octet-stream' });
    } else {
      blob = await resp.blob();
    }
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIOS && typeof File !== 'undefined' && navigator.canShare && navigator.share) {
      try {
        const file = new File([blob], e.name, { type: blob.type || 'application/octet-stream' });
        if (navigator.canShare({ files: [file] })) {
          offerSave(file, e.name);
          return;
        }
      } catch (err) {
        toast('Окно «Поделиться» недоступно: ' + (err && err.name ? err.name : 'ошибка'), 'err');
        return;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = e.name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
    toast('Файл скачан', 'ok');
  }

  // ---- Загрузка файлов с телефона (XHR с прогрессом) ----
  function uploadOne(file, dir, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/fs/upload?path=' + encodeURIComponent(dir) + '&name=' + encodeURIComponent(file.name));
      const headers = authHeaders();
      for (const k in headers) xhr.setRequestHeader(k, headers[k]);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) onProgress(ev.loaded / ev.total); };
      xhr.onload = () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText); } catch (e) {}
        if (xhr.status >= 200 && xhr.status < 300 && data && data.ok) resolve(data);
        else reject(new Error((data && data.error) || ('HTTP ' + xhr.status)));
      };
      xhr.onerror = () => reject(new Error('Сетевая ошибка при загрузке'));
      xhr.onabort = () => reject(new Error('Загрузка отменена'));
      xhr.send(file);
    });
  }

  async function uploadFiles(fileList) {
    const f = state.files;
    if (!f.path) { toast('Сначала откройте папку на компьютере, куда загрузить файлы', 'err'); return; }
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (f.upload.active) { toast('Дождитесь окончания текущей загрузки'); return; }
    const dir = f.path;
    f.upload.active = true;
    $('uploadProgress').classList.remove('hidden');
    let okCount = 0;
    const errors = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      $('uploadName').textContent = (i + 1) + '/' + files.length + ' · ' + file.name + ' (' + humanSize(file.size) + ')';
      $('uploadPct').textContent = '0%';
      $('uploadBar').style.width = '0%';
      try {
        const res = await uploadOne(file, dir, (pct) => {
          const p = Math.round(pct * 100);
          $('uploadBar').style.width = p + '%';
          $('uploadPct').textContent = p + '%';
        });
        okCount++;
        if (res.overwritten) { /* перезаписан с backup */ }
      } catch (e) {
        errors.push(file.name + ': ' + e.message);
      }
    }
    f.upload.active = false;
    $('uploadBar').style.width = '100%';
    setTimeout(() => { $('uploadProgress').classList.add('hidden'); }, 500);
    $('fsUploadInput').value = '';
    if (okCount) toast('Загружено файлов: ' + okCount + (errors.length ? ' · ошибок: ' + errors.length : ''), errors.length ? undefined : 'ok');
    if (errors.length) toast('Ошибки загрузки: ' + errors.join('; '), 'err');
    if (state.files.path === dir) await fsList(dir);
  }

  function showAddMenu() {
    const f = state.files;
    showActionSheet({
      title: 'Создать или загрузить',
      subtitle: f.path || 'Сначала откройте папку (диск)',
      actions: [
        { iconHtml: svgIcon('file'), label: 'Новый файл', disabled: !f.path, onClick: createFile },
        { iconHtml: svgIcon('folder'), label: 'Новая папка', disabled: !f.path, onClick: createFolder },
        { iconHtml: svgIcon('upload'), label: 'Загрузить файл с телефона', disabled: !f.path, onClick: () => $('fsUploadInput').click() },
      ],
    });
  }

  // =========================================================================
  // Редактор кода (CodeMirror 6)
  // =========================================================================
  const QUICK_KEYS = [
    { label: '⇥ Tab', kind: 'tab', wide: true },
    { label: '{}', pair: ['{', '}'] }, { label: '[]', pair: ['[', ']'] }, { label: '()', pair: ['(', ')'] }, { label: '<>', pair: ['<', '>'] },
    { label: '"', pair: ['"', '"'] }, { label: "'", pair: ["'", "'"] },
    { label: '{', text: '{' }, { label: '}', text: '}' }, { label: '[', text: '[' }, { label: ']', text: ']' },
    { label: '#', text: '#' }, { label: '`', text: '`' }, { label: '/', text: '/' }, { label: '\\', text: '\\' },
    { label: '=', text: '=' }, { label: ':', text: ':' }, { label: ';', text: ';' }, { label: ',', text: ',' }, { label: '.', text: '.' },
    { label: '$', text: '$' }, { label: '_', text: '_' }, { label: '-', text: '-' }, { label: '&', text: '&' }, { label: '|', text: '|' },
    { label: '*', text: '*' }, { label: '+', text: '+' }, { label: '!', text: '!' }, { label: '?', text: '?' },
  ];
  let quickBarBuilt = false;
  function buildQuickBar() {
    if (quickBarBuilt) return;
    quickBarBuilt = true;
    const bar = $('edQuickBar');
    bar.innerHTML = '';
    QUICK_KEYS.forEach((k) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qkey' + (k.wide ? ' wide' : '');
      btn.textContent = k.label;
      btn.setAttribute('aria-label', k.wide ? 'Tab' : k.label);
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        const ed = state.files.editor;
        if (!ed.cm) return;
        if (k.kind === 'tab') ed.cm.insertText('  ');
        else if (k.pair) ed.cm.wrapSelection(k.pair[0], k.pair[1]);
        else ed.cm.insertText(k.text || '');
      });
      bar.appendChild(btn);
    });
  }

  function setTelegramDirtyHandlers() {
    if (!tg) return;
    try {
      const ed = state.files.editor;
      if (ed.open && ed.dirty) tg.enableClosingConfirmation && tg.enableClosingConfirmation();
      else tg.disableClosingConfirmation && tg.disableClosingConfirmation();
    } catch (e) {}
  }

  function updateEditorUi(statusOverride) {
    const ed = state.files.editor;
    $('edTitle').textContent = ed.name || 'Файл';
    const canSave = ed.dirty && !ed.saving && !ed.binary && Boolean(ed.cm);
    $('edSaveBtn').disabled = !canSave;
    $('edSaveBtn').textContent = ed.saving ? 'Сохраняю…' : 'Сохранить';
    $('edDirtyDot').classList.toggle('hidden', !ed.dirty);
    const st = $('edStatus');
    const text = statusOverride || (ed.binary ? 'бинарный файл' : ed.saving ? 'сохранение…' : ed.dirty ? 'есть несохранённые изменения' : 'сохранено');
    st.textContent = text;
    st.classList.toggle('dirty', Boolean(ed.dirty));
    setTelegramDirtyHandlers();
  }

  function onEditorChange() {
    const ed = state.files.editor;
    if (!ed.cm) return;
    const dirty = ed.cm.getValue() !== ed.savedContent;
    if (dirty !== ed.dirty) {
      ed.dirty = dirty;
      updateEditorUi();
    }
  }

  function destroyEditor() {
    const ed = state.files.editor;
    if (ed.cm) { try { ed.cm.destroy(); } catch (e) {} ed.cm = null; }
    if (ed.imageUrl) { try { URL.revokeObjectURL(ed.imageUrl); } catch (e) {} ed.imageUrl = null; }
    $('edHost').innerHTML = '';
    $('edBinary').innerHTML = '';
    $('edBinary').classList.add('hidden');
    $('edHost').classList.remove('hidden');
    ed.open = false; ed.path = null; ed.name = ''; ed.binary = false; ed.dirty = false; ed.saving = false; ed.savedContent = ''; ed.entry = null; ed.size = 0;
  }

  // Скелетон-заглушка при открытии файла (особенно заметна на длинных файлах)
  function editorSkeletonHtml(size) {
    const widths = [44, 71, 36, 84, 58, 76, 31, 64, 90, 49, 73, 40, 67, 55, 79, 34, 61, 47];
    const big = Number(size) > 256 * 1024;
    const count = big ? widths.length : 9;
    let lines = '';
    for (let i = 0; i < count; i++) lines += '<div class="ed-sk-line" style="width:' + widths[i] + '%"></div>';
    return '<div class="ed-skeleton" aria-busy="true" aria-label="Загрузка файла">' +
      '<div class="ed-skeleton-head"><span class="spinner"></span><span>' + (big ? 'Загрузка большого файла…' : 'Загрузка файла…') + '</span>' +
      (size ? '<span class="ed-sk-size">· ' + esc(humanSize(size)) + '</span>' : '') + '</div>' +
      '<div class="ed-skeleton-body">' + lines + '</div></div>';
  }

  async function openFile(entry) {
    const f = state.files;
    const ed = f.editor;
    const path = entry.path || entry.fullPath || String(entry);
    const name = entry.name || basename(path);
    if (ed.open) { destroyEditor(); }
    buildQuickBar();
    ed.open = true; ed.path = path; ed.name = name; ed.binary = false; ed.dirty = false; ed.saving = false; ed.savedContent = ''; ed.size = entry.size || 0; ed.entry = entry;
    $('editorScreen').classList.remove('hidden');
    $('bottomNav').classList.add('hidden');
    $('edHost').classList.remove('hidden');
    $('edBinary').classList.add('hidden');
    $('edQuickBar').classList.remove('hidden');
    $('edHost').innerHTML = editorSkeletonHtml(ed.size || entry.size || 0);
    updateEditorUi('загрузка…');
    setTelegramDirtyHandlers();
    try {
      const res = await api('/api/fs/read?path=' + encodeURIComponent(path));
      if (!ed.open || ed.path !== path) return;
      if (res.kind === 'text') {
        $('edHost').innerHTML = '';
        ed.savedContent = res.text || '';
        ed.size = res.size || 0;
        if (!window.OCEditor) throw new Error('Редактор не загрузился (vendor/editor.js)');
        ed.cm = window.OCEditor.create($('edHost'), { doc: ed.savedContent, filename: name, onChange: onEditorChange });
        $('edBinary').classList.add('hidden');
        $('edQuickBar').classList.remove('hidden');
        updateEditorUi('сохранено');
      } else {
        showBinaryFile(res, entry);
      }
    } catch (e) {
      if (!ed.open) return;
      ed.binary = true;
      $('edHost').innerHTML = '';
      $('edHost').classList.add('hidden');
      $('edQuickBar').classList.add('hidden');
      $('edBinary').classList.remove('hidden');
      $('edBinary').innerHTML = '<div class="binary-icon">' + svgIcon('alert') + '</div><div class="binary-name">' + esc(name) + '</div><div class="binary-meta">Не удалось открыть файл: ' + esc(e.message) + '</div>';
      updateEditorUi('ошибка');
    }
  }

  function showBinaryFile(res, entry) {
    const ed = state.files.editor;
    ed.binary = true;
    ed.dirty = false;
    $('edHost').innerHTML = '';
    $('edHost').classList.add('hidden');
    $('edQuickBar').classList.add('hidden');
    const host = $('edBinary');
    host.classList.remove('hidden');
    const ext = extOf(ed.name);
    const isImage = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico'].includes(ext);
    host.innerHTML =
      '<div class="binary-icon">' + svgIcon(isImage ? 'image' : 'box') + '</div>' +
      '<div class="binary-name">' + esc(ed.name) + '</div>' +
      '<div class="binary-meta">' + esc(ed.path) + '<br>' + esc(humanSize(res.size || 0)) + (res.message ? ' · ' + esc(res.message) : '') + '</div>' +
      '<div id="binaryPreview"></div>' +
      '<div class="binary-actions"><button class="btn primary" type="button" id="binaryDownload">' + svgIcon('download') + ' Скачать на телефон</button></div>';
    updateEditorUi('бинарный файл · только скачивание');
    const dl = $('binaryDownload');
    if (dl) dl.addEventListener('click', () => downloadEntry({ path: ed.path, name: ed.name }).catch((err) => toast('Ошибка скачивания: ' + err.message, 'err')));
    if (isImage) {
      fetch('/api/fs/read?download=1&path=' + encodeURIComponent(ed.path), { headers: authHeaders(), credentials: 'same-origin' })
        .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); })
        .then((blob) => {
          if (!ed.open || ed.path !== res.path) return;
          ed.imageUrl = URL.createObjectURL(blob);
          const prev = $('binaryPreview');
          if (prev) prev.innerHTML = '<img class="binary-preview" alt="' + esc(ed.name) + '" src="' + ed.imageUrl + '">';
        })
        .catch(() => {});
    }
  }

  let editorSaving = false;
  async function saveEditor() {
    const ed = state.files.editor;
    if (!ed.open || !ed.cm || ed.saving || !ed.dirty) return false;
    const snapshot = ed.cm.getValue();
    const targetPath = ed.path;
    ed.saving = true;
    editorSaving = true;
    updateEditorUi();
    try {
      const res = await api('/api/fs/write', { method: 'POST', body: { path: targetPath, content: snapshot } });
      const cur = state.files.editor;
      if (cur.open && cur.path === targetPath) {
        cur.savedContent = snapshot;
        cur.size = res.totalSize;
        cur.saving = false;
        onEditorChange();
        updateEditorUi();
      }
      hapticNotify('success');
      toast(res.backupPath ? 'Сохранено · резервная копия создана в backups/' : 'Файл сохранён', 'ok');
      return true;
    } catch (e) {
      const cur = state.files.editor;
      if (cur.open && cur.path === targetPath) { cur.saving = false; updateEditorUi(); }
      toast('Не удалось сохранить: ' + e.message, 'err');
      return false;
    } finally {
      editorSaving = false;
    }
  }

  function closeEditorNow() {
    const f = state.files;
    const prevDir = f.path;
    destroyEditor();
    $('editorScreen').classList.add('hidden');
    $('bottomNav').classList.remove('hidden');
    if (tg) { try { tg.disableClosingConfirmation && tg.disableClosingConfirmation(); } catch (e) {} }
    if (prevDir && state.mode === 'files') { fsList(prevDir).catch(() => {}); }
  }

  async function requestCloseEditor() {
    const ed = state.files.editor;
    if (!ed.open) return;
    if (editorSaving) { toast('Идёт сохранение, подождите…'); return; }
    if (ed.binary || !ed.dirty) { closeEditorNow(); return; }
    const choice = await openModal(
      '<div class="modal-title">Несохранённые изменения</div>' +
      '<div class="modal-text">В файле «' + esc(ed.name) + '» есть несохранённые изменения. Сохранить перед выходом?</div>' +
      '<div class="modal-actions">' +
      '<button class="btn primary" id="unsavedSave" type="button">Сохранить и закрыть</button>' +
      '<button class="btn danger" id="unsavedDiscard" type="button">Не сохранять</button>' +
      '<button class="btn" id="unsavedCancel" type="button">Отмена</button></div>',
      (sheet) => {
        sheet.querySelector('#unsavedSave').addEventListener('click', () => closeModal('save'));
        sheet.querySelector('#unsavedDiscard').addEventListener('click', () => closeModal('discard'));
        sheet.querySelector('#unsavedCancel').addEventListener('click', () => closeModal(null));
      }
    );
    if (choice === 'discard') closeEditorNow();
    else if (choice === 'save') {
      const ok = await saveEditor();
      if (ok) closeEditorNow();
    }
  }

  // =========================================================================
  // Переключение модулей, viewport, события
  // =========================================================================
  function switchMode(mode, opts) {
    if (state.mode === mode) return;
    state.mode = mode;
    if (!opts || !opts.silent) hapticImpact('light');
    const nav = $('bottomNav');
    if (nav) nav.setAttribute('data-active', mode === 'files' ? 'files' : 'opencode');
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-mode') === mode));
    $('viewOpenCode').classList.toggle('active', mode === 'opencode');
    $('viewFiles').classList.toggle('active', mode === 'files');
    if (mode === 'files') {
      if (!state.files.loaded) initFiles().catch(() => {});
      else renderFilesAll();
    } else {
      renderLiveNow();
      autoGrowPrompt();
      if (state.opencode.isPinnedToBottom) schedulePinToBottom();
      updateScrollDownUi();
    }
  }

  function updateViewport() {
    const vv = window.visualViewport;
    const h = vv ? vv.height : window.innerHeight;
    const top = vv ? vv.offsetTop : 0;
    const full = window.innerHeight || h;
    const kb = Math.max(0, full - h - top) > 110;
    document.documentElement.style.setProperty('--app-height', Math.max(200, Math.round(h)) + 'px');
    document.documentElement.style.setProperty('--vv-top', Math.round(top) + 'px');
    const maxPromptH = Math.max(88, Math.min(340, Math.round(h * 0.42)));
    if (document.documentElement.style.getPropertyValue('--prompt-max-h') !== maxPromptH + 'px') {
      document.documentElement.style.setProperty('--prompt-max-h', maxPromptH + 'px');
      autoGrowPrompt();
    }
    document.documentElement.classList.toggle('kb-open', kb);
    if (state.opencode.isPinnedToBottom) schedulePinToBottom();
  }

  function applyStatus(st) {
    state.status = st;
    if (st.activeProjectDir) state.status.activeProjectDir = st.activeProjectDir;
    if (st.activeSessionId) state.status.activeSessionId = st.activeSessionId;
  }

  async function initOpenCode() {
    const st = await api('/api/status');
    applyStatus(st);
    if (!st.opencode.connected) setBanner('OpenCode недоступен: ' + (st.opencode.error || 'нет подключения') + '. Проверьте, что OpenCode запущен.', 'err');
    else hideBanner();
    await loadProjects();
    await loadAgentsModels(st.activeProjectDir || undefined);
    if (st.activeSessionId) {
      await attachSession(st.activeSessionId, { initial: true });
    } else {
      resetOpenCodeSessionState();
      applySessionConfigToUi();
      renderAllOpenCode();
      if (st.activeProjectDir) await loadSessions();
    }
  }

  async function initApp() {
    $('loginScreen').classList.add('hidden');
    $('appShell').classList.remove('hidden');
    state.authed = true;
    autoGrowPrompt();
    await initOpenCode();
    loadNotifications().catch(() => {});
    // Прогреваем файловый модуль в фоне
    setTimeout(() => { if (!state.files.loaded) initFiles().catch(() => {}); }, 500);
  }

  function wireEvents() {
    // Логин
    $('loginBtn').addEventListener('click', submitLogin);
    $('loginKeyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitLogin(); } });

    // Тактильность: лёгкий отклик при нажатии кнопок, открытии файлов и элементов списков.
    // Переключение вкладок обрабатывается отдельно в switchMode(), чтобы не дублировать отклик.
    document.addEventListener('click', (e) => {
      const target = e.target && e.target.closest ? e.target : null;
      if (!target) return;
      const el = target.closest('button, .fs-row, .sheet-item, .prompt-chip, .bookmark-chip, .session-item, summary, [role="button"], a.btn');
      if (!el || el.disabled) return;
      if (el.classList.contains('nav-btn')) return;
      hapticImpact('light');
    }, true);

    // Нижняя навигация
    document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => { if (state.files.editor.open) return; switchMode(b.getAttribute('data-mode')); }));

    // Модальные окна
    $('modalBackdrop').addEventListener('click', () => closeModal(null));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('modalRoot').classList.contains('hidden')) closeModal(null); });

    // Свайп вниз для сворачивания карточки информации о сессии
    (function setupModalSwipe() {
      const sheet = $('modalSheet');
      let swipe = null;
      sheet.addEventListener('touchstart', (e) => {
        if (!e.touches || !e.touches.length) return;
        if (!sheet.querySelector('.si-card')) { swipe = null; return; }
        swipe = {
          startY: e.touches[0].clientY,
          startX: e.touches[0].clientX,
          dy: 0,
          active: false,
          atTop: sheet.scrollTop <= 0,
        };
      }, { passive: true });
      sheet.addEventListener('touchmove', (e) => {
        if (!swipe || !e.touches || !e.touches.length) return;
        const t = e.touches[0];
        const dy = t.clientY - swipe.startY;
        const dx = t.clientX - swipe.startX;
        if (!swipe.active) {
          if (dy <= 0 || Math.abs(dy) < 6 || Math.abs(dx) > Math.abs(dy)) return;
          if (!swipe.atTop || sheet.scrollTop > 0) { swipe = null; return; }
          swipe.active = true;
          sheet.classList.add('dragging');
        }
        if (e.cancelable) e.preventDefault();
        swipe.dy = Math.max(0, dy);
        sheet.style.transform = 'translate3d(0,' + swipe.dy + 'px,0)';
      }, { passive: false });
      const endSwipe = () => {
        if (!swipe) return;
        const sw = swipe;
        swipe = null;
        if (!sw.active) return;
        sheet.classList.remove('dragging');
        sheet.style.transform = '';
        if (sw.dy > 70) {
          hapticImpact('light');
          closeModal(null);
        }
      };
      sheet.addEventListener('touchend', endSwipe, { passive: true });
      sheet.addEventListener('touchcancel', endSwipe, { passive: true });
    })();

    // Скролл сообщений: прилипание к низу как в OpenCode Desktop
    const messagesEl = $('messages');
    const isScrollbarPoint = (e) => {
      if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return false;
      const sbw = messagesEl.offsetWidth - messagesEl.clientWidth;
      if (sbw <= 0) return false;
      const rect = messagesEl.getBoundingClientRect();
      return e.clientX >= rect.left + messagesEl.clientWidth - 0.5;
    };
    messagesEl.addEventListener('pointerdown', (e) => {
      if (isScrollbarPoint(e)) scrollbarDrag = true;
    }, true);
    const endScrollbarDrag = () => {
      if (!scrollbarDrag) return;
      scrollbarDrag = false;
      if (state.opencode.isPinnedToBottom) schedulePinToBottom();
    };
    window.addEventListener('pointerup', endScrollbarDrag, true);
    window.addEventListener('pointercancel', endScrollbarDrag, true);
    window.addEventListener('blur', endScrollbarDrag);

    messagesEl.addEventListener('scroll', () => {
      const el = messagesEl;
      const op = state.opencode;
      const top = el.scrollTop;
      const height = el.scrollHeight;
      const dist = height - top - el.clientHeight;
      const prevTop = op.lastScrollTop;
      const prevHeight = op.lastScrollHeight;
      const movedUp = (prevTop !== null && prevTop !== undefined && top < prevTop - 0.25) ||
        (op.lastPinTop !== null && op.lastPinTop !== undefined && top < op.lastPinTop - 0.5);
      const movedDown = prevTop !== null && prevTop !== undefined && top > prevTop + 0.25;
      const heightShrank = prevHeight !== null && prevHeight !== undefined && height < prevHeight - 1;
      if (op.isPinnedToBottom) {
        if (movedUp) {
          // Уменьшение контента (live → история) браузер компенсирует уменьшением scrollTop:
          // это не уход пользователя вверх — остаёмся приклеенными к низу.
          if (!(heightShrank && dist <= PIN_EPS)) setPinnedToBottom(false);
        } else if (dist > PIN_EPS) {
          schedulePinToBottom();
        }
      } else if ((movedDown && dist <= REPIN_EPS) || height <= el.clientHeight + 1) {
        // Осознанно докрутили вниз до низа (или контент стал непрокручиваемым) — снова прилипаем
        setPinnedToBottom(true);
      }
      op.lastScrollTop = top;
      op.lastScrollHeight = height;
      if (op.isPinnedToBottom && dist <= PIN_EPS) op.lastPinTop = top;
      updateScrollDownUi();
    }, { passive: true });

    messagesEl.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      const inner = findInnerScroller(e.target, messagesEl);
      if (inner) {
        const atTop = inner.scrollTop <= 0.5;
        const atBottom = inner.scrollTop + inner.clientHeight >= inner.scrollHeight - 0.5;
        if ((e.deltaY < 0 && !atTop) || (e.deltaY > 0 && !atBottom)) return;
      }
      if (e.deltaY < 0 && messagesEl.scrollHeight > messagesEl.clientHeight + 1) {
        setPinnedToBottom(false);
      }
    }, { passive: true });

    let touchStartY = null;
    let touchStartX = 0;
    let touchStartScrollTop = 0;
    let touchInner = null;
    messagesEl.addEventListener('touchstart', (e) => {
      if (!e.touches || e.touches.length !== 1) { touchStartY = null; touchInner = null; return; }
      touchStartY = e.touches[0].clientY;
      touchStartX = e.touches[0].clientX;
      touchStartScrollTop = messagesEl.scrollTop;
      touchInner = findInnerScroller(e.target, messagesEl);
    }, { passive: true });
    messagesEl.addEventListener('touchmove', (e) => {
      if (touchStartY == null || !e.touches || e.touches.length !== 1) return;
      const op = state.opencode;
      if (!op.isPinnedToBottom || messagesEl.scrollHeight <= messagesEl.clientHeight + 1) return;
      const t = e.touches[0];
      const dy = t.clientY - touchStartY;
      const dx = t.clientX - touchStartX;
      if (Math.abs(dx) > Math.abs(dy)) return;
      if (touchInner) {
        const atTop = touchInner.scrollTop <= 0.5;
        const atBottom = touchInner.scrollTop + touchInner.clientHeight >= touchInner.scrollHeight - 0.5;
        if ((dy > 0 && !atTop) || (dy < 0 && !atBottom)) return;
      }
      // Палец вниз = тянем ленту к старым сообщениям: отпускаем прилипание сразу,
      // в том числе при очень медленном свайпе (порог 3px, а не «дождаться скролла»).
      if (dy > 3 || messagesEl.scrollTop < touchStartScrollTop - 1) {
        setPinnedToBottom(false);
      }
    }, { passive: true });
    const endMessageTouch = () => { touchStartY = null; touchInner = null; };
    messagesEl.addEventListener('touchend', endMessageTouch, { passive: true });
    messagesEl.addEventListener('touchcancel', endMessageTouch, { passive: true });

    // Клавиатура: вверх — отпускаем прилипание, End — возвращаемся к низу
    document.addEventListener('keydown', (e) => {
      const el = $('messages');
      if (!el) return;
      const ae = document.activeElement;
      const area = el.parentElement; // .messages-area: лента + кнопка «Вниз»
      const inChat = !ae || ae === document.body || ae === document.documentElement || el.contains(e.target) || (area && area.contains(ae));
      if (!inChat) return;
      const op = state.opencode;
      if ((e.key === 'PageUp' || e.key === 'ArrowUp' || e.key === 'Home' || (e.key === ' ' && e.shiftKey)) && op.isPinnedToBottom) {
        if (el.scrollHeight > el.clientHeight + 1) setPinnedToBottom(false);
      } else if (e.key === 'End' && !op.isPinnedToBottom && el.scrollHeight > el.clientHeight + 1) {
        setPinnedToBottom(true);
        scrollToBottomNow();
      }
    });

    // Держим чат приклеенным к самому низу при любом росте контента:
    // ResizeObserver + MutationObserver + rAF-цикл (как хвост в OpenCode Desktop).
    if (typeof ResizeObserver !== 'undefined') {
      const pinObserver = new ResizeObserver(() => {
        if (state.opencode.isPinnedToBottom) schedulePinToBottom();
        else if (messagesEl.scrollHeight <= messagesEl.clientHeight + 1) setPinnedToBottom(true);
      });
      pinObserver.observe(messagesEl);
      const msgListEl = $('msgList');
      const liveMsgEl = $('liveMessage');
      if (msgListEl) pinObserver.observe(msgListEl);
      if (liveMsgEl) pinObserver.observe(liveMsgEl);
    }
    if (typeof MutationObserver !== 'undefined') {
      const pinMutObserver = new MutationObserver(() => {
        if (state.opencode.isPinnedToBottom) schedulePinToBottom();
        else if (messagesEl.scrollHeight <= messagesEl.clientHeight + 1) setPinnedToBottom(true);
      });
      pinMutObserver.observe(messagesEl, { childList: true, subtree: true, characterData: true });
    }

    $('scrollDownBtn').addEventListener('click', () => {
      const op = state.opencode;
      setPinnedToBottom(true);
      scrollToBottomNow();
      requestAnimationFrame(() => { if (op.isPinnedToBottom) scrollToBottomNow(); });
    });

    $('promptQueue').addEventListener('click', (e) => {
      const cancel = e.target.closest('[data-queue-cancel]');
      if (cancel) {
        removeQueueItem(cancel.getAttribute('data-queue-cancel'));
        return;
      }
      if (e.target.closest('#queueResumeBtn')) resumePromptQueue();
    });

    // Копирование ответа ассистента и кода, сохранение open-состояния details
    $('messages').addEventListener('click', async (e) => {
      const msgBtn = e.target.closest('.msg-copy');
      if (msgBtn) {
        const op = state.opencode;
        let text = '';
        if (msgBtn.getAttribute('data-copy-live') === '1') {
          text = (op.live && op.live.parts ? op.live.parts : [])
            .filter((p) => p && p.type === 'text' && p.text)
            .map((p) => p.text)
            .join('\n\n')
            .trim();
        } else {
          const id = msgBtn.getAttribute('data-copy-msg');
          const m = (op.messages || []).find((x) => x && x.id === id);
          text = assistantPlainText(m);
        }
        if (!text) return;
        const ok = await copyTextToClipboard(text);
        if (!ok) { toast('Не удалось скопировать', 'err'); return; }
        hapticNotify('success');
        const labelEl = msgBtn.querySelector('.msg-copy-label');
        const prevLabel = labelEl ? labelEl.textContent : '';
        msgBtn.classList.add('copied');
        if (labelEl) labelEl.textContent = 'Скопировано';
        toast('Ответ скопирован', 'ok');
        clearTimeout(msgBtn.__copyTimer);
        msgBtn.__copyTimer = setTimeout(() => {
          if (!msgBtn.isConnected) return;
          msgBtn.classList.remove('copied');
          if (labelEl) labelEl.textContent = prevLabel || 'Копировать';
        }, 1600);
        return;
      }
      const btn = e.target.closest('.copy-btn');
      if (!btn) return;
      const block = btn.closest('.code-block');
      const codeEl = block ? block.querySelector('code') : null;
      if (!codeEl) return;
      const text = codeEl.innerText || codeEl.textContent || '';
      const ok = await copyTextToClipboard(text);
      if (!ok) { toast('Не удалось скопировать', 'err'); return; }
      btn.textContent = 'Скопировано';
      btn.classList.add('copied');
      setTimeout(() => { btn.textContent = 'Копировать'; btn.classList.remove('copied'); }, 1600);
    });
    document.addEventListener('toggle', (e) => {
      const t = e.target;
      if (!t || !t.matches || !t.matches('details')) return;
      if (t.matches('details.part') && t.hasAttribute('data-part-id')) {
        const pid = t.getAttribute('data-part-id');
        if (t.open) openPartIds.add(pid); else openPartIds.delete(pid);
        openMap.set(pid, t.open);
      }
      if (t.matches('details[data-key]')) openMap.set(t.getAttribute('data-key'), t.open);
    }, true);

    // OpenCode: кнопки
    $('ocMenuBtn').addEventListener('click', openDrawer);
    $('ocSessionInfoBtn').addEventListener('click', () => { openSessionInfoCard().catch(() => {}); });
    $('drawerCloseBtn').addEventListener('click', closeDrawer);
    $('drawerBackdrop').addEventListener('click', closeDrawer);
    $('notifyList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-notify-key]');
      if (btn) toggleNotification(btn.getAttribute('data-notify-key')).catch(() => {});
    });
    $('btnOpenProjectFolder').addEventListener('click', () => { openProjectFolder().catch(() => {}); });
    $('ocRefreshBtn').addEventListener('click', async () => {
      const op = state.opencode;
      try {
        await initOpenCode();
        if (op.session) { await refreshMessages({ force: true }); loadForms(); loadPermissions(); loadSessionDiffs(); }
        toast('Обновлено');
      } catch (e) { toast('Ошибка обновления: ' + e.message, 'err'); }
    });
    $('projectSelect').addEventListener('change', () => {
      const v = $('projectSelect').value;
      if (v) selectProject(v).catch(() => {});
    });
    $('btnRefreshProjects').addEventListener('click', async () => {
      try { await loadProjects(); await loadSessions(); toast('Список обновлён'); } catch (e) { toast(e.message, 'err'); }
    });
    $('btnOpenPath').addEventListener('click', openPathPrompt);
    $('btnNewProjectFolder').addEventListener('click', () => { openNewProjectFolderFlow().catch(() => {}); });
    $('btnNewSession').addEventListener('click', createNewSession);
    $('sessionsList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-session]');
      if (btn) selectSession(btn.getAttribute('data-session'));
    });
    $('btnMoreSessions').addEventListener('click', () => loadSessions({ append: true }));

    $('agentToggle').addEventListener('click', onAgentToggleClick);
    $('modelSelect').addEventListener('change', onModelSelectChange);
    $('variantSelect').addEventListener('change', onVariantChange);

    $('formHost').addEventListener('click', onFormHostClick);
    $('formHost').addEventListener('input', onFormHostInput);
    $('formHost').addEventListener('change', onFormHostInput);
    $('permHost').addEventListener('click', onPermissionClick);
    $('btnSend').addEventListener('click', sendPrompt);
    $('btnStop').addEventListener('click', stopSession);
    $('btnAttach').addEventListener('click', () => {
      const input = $('promptAttachInput');
      if (input) input.click();
    });
    $('promptAttachInput').addEventListener('change', (e) => {
      addComposerAttachments(e.target.files);
      e.target.value = '';
    });
    $('promptAttachments').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-attach-remove]');
      if (btn) removeComposerAttachment(btn.getAttribute('data-attach-remove'));
    });
    $('promptInput').addEventListener('input', () => { autoGrowPrompt(); updateComposerUi(); });
    $('promptInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !isTouch && !e.isComposing) { e.preventDefault(); sendPrompt(); }
    });
    $('quickPrompts').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-prompt]');
      if (!btn) return;
      $('promptInput').value = btn.getAttribute('data-prompt');
      autoGrowPrompt();
      updateComposerUi();
      sendPrompt();
    });

    // Файлы: кнопки
    $('filesRefreshBtn').addEventListener('click', () => { refreshCurrentFolder().catch((e) => toast(e.message, 'err')); });
    $('filesAddBtn').addEventListener('click', showAddMenu);
    $('fsUploadInput').addEventListener('change', () => { uploadFiles($('fsUploadInput').files); });
    $('fsBookmarks').addEventListener('click', (e) => {
      const drivesBtn = e.target.closest('[data-bm-drives]');
      if (drivesBtn) { loadDrives(); return; }
      const chip = e.target.closest('[data-bm-path]');
      if (chip) fsList(chip.getAttribute('data-bm-path'));
    });
    $('fsCrumbs').addEventListener('click', (e) => {
      const crumb = e.target.closest('[data-crumb]');
      if (crumb) fsList(crumb.getAttribute('data-crumb'));
    });
    $('fsFilter').addEventListener('input', () => {
      state.files.filter = $('fsFilter').value || '';
      renderFsList();
    });
    // Строки файлов и дисков — div с role="button": активируем с клавиатуры (Enter/Space)
    $('fsList').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target && e.target.closest ? e.target.closest('[role="button"]') : null;
      if (!row || row !== e.target) return;
      e.preventDefault();
      row.click();
    });

    // Редактор
    $('edBackBtn').addEventListener('click', requestCloseEditor);
    $('edSaveBtn').addEventListener('click', () => { saveEditor(); });
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (state.files.editor.open && !state.files.editor.binary) { e.preventDefault(); saveEditor(); }
      }
    });
    window.addEventListener('beforeunload', (e) => {
      const ed = state.files.editor;
      if (ed.open && ed.dirty) { e.preventDefault(); e.returnValue = ''; return ''; }
    });

    // Viewport / клавиатура
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', () => setTimeout(updateViewport, 250));
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', updateViewport);
      window.visualViewport.addEventListener('scroll', updateViewport);
    }

    // Возврат из фона (iOS усыпляет сокеты и таймеры): сразу переподключаем поток и сверяем состояние
    const onResume = () => {
      if (document.visibilityState === 'hidden') return;
      const op = state.opencode;
      if (!op.session) return;
      connectEvents(op.session.id).catch(() => {});
      probeTurnState().catch(() => {});
      refreshMessages({ force: true, silent: true }).catch(() => {});
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('pageshow', onResume);

    // Сторож: даже при живом SSE периодически сверяем состояние хода (защита от потерянных событий)
    setInterval(() => {
      const op = state.opencode;
      if (!op.session) return;
      if (op.running || op.live) {
        probeTurnState().catch(() => {});
        if (!op.streamConnected) {
          refreshMessages({ silent: true }).catch(() => {});
          loadForms();
          loadPermissions();
        }
      }
    }, 2500);

    updateComposerUi();
    renderComposerAttachments();
    renderPromptQueue();
    updateScrollDownUi();
    autoGrowPrompt();
  }

  function setupPWA() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
      });
    }
  }

  // =========================================================================
  // Старт
  // =========================================================================
  async function boot() {
    if (likelyTelegram) ensureTelegramSdk();
    if (tg) {
      try {
        tg.ready(); tg.expand();
        if (tg.setHeaderColor) tg.setHeaderColor('#0A0A0B');
        if (tg.setBackgroundColor) tg.setBackgroundColor('#0A0A0B');
        if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();
      } catch (e) {}
    }
    wireEvents();
    setupPWA();
    updateViewport();
    try {
      const st = await api('/api/status', { noAuth: true });
      applyStatus(st);
      $('loginScreen').classList.add('hidden');
      $('appShell').classList.remove('hidden');
      state.authed = true;
      await initApp();
    } catch (e) {
      if (e.status === 401) {
        showLogin();
      } else if (e.network) {
        // Нет сети: если открывали из PWA, покажем экран входа с сообщением
        showLogin(e.message);
      } else {
        showLogin(e.message || 'Ошибка подключения');
      }
    }
  }

  boot();
})();
