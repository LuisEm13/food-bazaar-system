import { getLocale } from '../localization/language';

export const zone = 'Asia/Manila';
const manilaDay = new Intl.DateTimeFormat('en-CA',{timeZone:zone});
const longBazaarDate = new Intl.DateTimeFormat('en-US',{dateStyle:'long',timeZone:zone});
const displayDates = Object.fromEntries(['en-PH','fil-PH'].map((locale) => [locale,{
  date: new Intl.DateTimeFormat(locale,{ dateStyle:'medium',timeZone:zone }),
  dateTime: new Intl.DateTimeFormat(locale,{ dateStyle:'medium',timeStyle:'short',timeZone:zone }),
}]));
export const day = (value = new Date()) => manilaDay.format(new Date(value));
export const bazaarDate = (value) => value ? longBazaarDate.format(new Date(value + 'T12:00:00+08:00')) : '';
export const dateTime = (value) => value ? displayDates[getLocale()].dateTime.format(new Date(value)) : '—';
export const dateOnly = (value) => value ? displayDates[getLocale()].date.format(new Date(value.length === 10 ? value + 'T00:00:00+08:00' : value)) : '—';
export const localTime = (value = new Date()) => day(value) + 'T' + new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone }).format(new Date(value));
export const fromLocal = (value) => value ? new Date(value + '+08:00').toISOString() : null;
export const inRange = (value, from, to) => value && (!from || day(value) >= from) && (!to || day(value) <= to);
export function rangeFor(period, today = day()) {
  if (period === 'today') return { from: today, to: today };
  if (period === 'month') return { from: today.slice(0, 7) + '-01', to: today };
  if (period === 'week') {
    const monday = new Date(today + 'T12:00:00+08:00');
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    return { from: day(monday), to: today };
  }
  return {};
}
