import { getLocale, t } from './i18n.js';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const cached = new Map();
function formats() {
  const locale = getLocale();
  if (!cached.has(locale)) cached.set(locale,{
    relative:new Intl.RelativeTimeFormat(locale,{ style:'short' }),
    clock:new Intl.DateTimeFormat(locale,{ hour:'2-digit', minute:'2-digit', hourCycle:'h23' }),
    shortDate:new Intl.DateTimeFormat(locale,{ day:'numeric', month:'long' }),
    longDate:new Intl.DateTimeFormat(locale,{ dateStyle:'long' }),
    fullDateTime:new Intl.DateTimeFormat(locale,{ dateStyle:'long', timeStyle:'short' }),
  });
  return cached.get(locale);
}

export function messageAge(timestamp, now = Date.now()) {
  const elapsed = now - timestamp;
  if (elapsed < minute) return t('только что');
  const { relative } = formats();
  if (elapsed < hour) return relative.format(-Math.floor(elapsed / minute), 'minute');
  if (elapsed < day) return relative.format(-Math.floor(elapsed / hour), 'hour');
  return relative.format(-Math.floor(elapsed / day), 'day');
}

export function localDay(timestamp) {
  const date = new Date(timestamp);
  const two = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function dayTitle(timestamp, now = Date.now()) {
  const key = localDay(timestamp);
  if (key === localDay(now)) return t('Сегодня');
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (key === localDay(yesterday)) return t('Вчера');
  const { shortDate,longDate } = formats();
  return (new Date(timestamp).getFullYear() === new Date(now).getFullYear() ? shortDate : longDate).format(timestamp);
}

export const messageClock = timestamp => formats().clock.format(timestamp);
export const exactMessageTime = timestamp => formats().fullDateTime.format(timestamp);

