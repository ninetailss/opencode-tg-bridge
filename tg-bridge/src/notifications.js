// Настройки Telegram-уведомлений моста (хранятся в state.json в блоке notifications).
export const NOTIFICATION_KEYS = [
  'permissions',
  'taskCompleted',
  'userInputRequired',
  'errors',
  'onlyWhenWebAppClosed',
];

export const NOTIFICATION_DEFAULTS = Object.freeze({
  permissions: false,
  taskCompleted: true,
  userInputRequired: true,
  errors: true,
  onlyWhenWebAppClosed: false,
});

/** Возвращает полный объект настроек уведомлений с булевыми значениями. */
export function normalizeNotifications(input) {
  const out = { ...NOTIFICATION_DEFAULTS };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const key of NOTIFICATION_KEYS) {
    if (typeof input[key] === 'boolean') out[key] = input[key];
  }
  return out;
}
