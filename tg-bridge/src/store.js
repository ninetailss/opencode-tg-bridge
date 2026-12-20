// Персистентное состояние моста (state.json): активный проект/сессия, токены проводника,
// ожидающие ввода режимы, подтверждения загрузок/удалений, запросы разрешений.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { STATE_PATH } from './config.js';
import { NOTIFICATION_DEFAULTS, normalizeNotifications } from './notifications.js';

const OBJECT_KEYS = [
  'explorerFolder',
  'explorerTokens',
  'pendingWrites',
  'pendingMkdir',
  'pendingProjectPath',
  'pendingUploads',
  'pendingDeletes',
  'pendingPermissions',
];

function defaultState() {
  return {
    version: 1,
    activeProjectDir: null,
    activeSessionId: null,
    explorerFolder: {},
    explorerTokens: {},
    pendingWrites: {},
    pendingMkdir: {},
    pendingProjectPath: {},
    pendingUploads: {},
    pendingDeletes: {},
    pendingPermissions: {},
    notifications: { ...NOTIFICATION_DEFAULTS },
    createdAt: Date.now(),
  };
}

export class Store {
  constructor(filePath = STATE_PATH, onError) {
    this.file = filePath;
    this.onError = onError || (() => {});
    this.state = defaultState();
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const obj = JSON.parse(raw);
      const next = { ...defaultState(), ...(obj && typeof obj === 'object' ? obj : {}) };
      for (const key of OBJECT_KEYS) {
        if (!next[key] || typeof next[key] !== 'object' || Array.isArray(next[key])) next[key] = {};
      }
      const rawNotifications = obj && typeof obj === 'object' ? obj.notifications : undefined;
      next.notifications = normalizeNotifications(rawNotifications);
      this.state = next;
      // Сохраняем нормализованный блок notifications (в т.ч. при первом запуске после обновления)
      if (JSON.stringify(rawNotifications) !== JSON.stringify(next.notifications)) this.save();
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        try {
          fs.copyFileSync(this.file, this.file + '.corrupt');
        } catch {}
        this.onError(err);
      }
      this.state = defaultState();
    }
  }

  save() {
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      this.onError(err);
    }
  }

  update(mutator) {
    mutator(this.state);
    this.save();
  }

  newId() {
    return crypto.randomBytes(6).toString('hex');
  }

  /** Короткий детерминированный токен для пути (влезает в callback_data 64 байта). */
  tokenForPath(p) {
    const resolved = path.resolve(String(p));
    const token = crypto.createHash('sha256').update(resolved).digest('hex').slice(0, 12);
    this.state.explorerTokens[token] = { path: resolved, touched: Date.now() };
    return token;
  }

  pathForToken(token) {
    if (!token) return null;
    const entry = this.state.explorerTokens[token];
    if (!entry || typeof entry.path !== 'string') return null;
    entry.touched = Date.now();
    return entry.path;
  }

  pruneTokens(maxAgeMs = 14 * 24 * 60 * 60 * 1000, maxCount = 3000) {
    const now = Date.now();
    let changed = false;
    const entries = Object.entries(this.state.explorerTokens);
    for (const [key, value] of entries) {
      if (!value || !value.path || !Number.isFinite(value.touched) || now - value.touched > maxAgeMs) {
        delete this.state.explorerTokens[key];
        changed = true;
      }
    }
    const remaining = Object.entries(this.state.explorerTokens);
    if (remaining.length > maxCount) {
      remaining.sort((a, b) => (a[1].touched || 0) - (b[1].touched || 0));
      for (const [key] of remaining.slice(0, remaining.length - maxCount)) {
        delete this.state.explorerTokens[key];
        changed = true;
      }
    }
    return changed;
  }

  /** Сбрасывает режимы текстового ввода пользователя (/write, /append, /mkdir, путь проекта). */
  clearPendingInput(userId) {
    const uid = String(userId);
    let changed = false;
    for (const key of ['pendingWrites', 'pendingMkdir', 'pendingProjectPath']) {
      if (this.state[key][uid]) {
        delete this.state[key][uid];
        changed = true;
      }
    }
    if (changed) this.save();
    return changed;
  }

  getPendingWrites(userId) {
    return this.state.pendingWrites[String(userId)] || null;
  }
}
