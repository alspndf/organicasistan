'use strict';
/**
 * Zaman yardımcıları — TÜM tarih/saat hesapları tek bir saat diliminde (BOT_TIMEZONE) yapılır.
 * Eski kod bazı yerlerde UTC (toISOString) kullanıyordu; İstanbul'da 00:00–03:00 arası yanlış güne yazıyordu.
 */

const TZ = process.env.BOT_TIMEZONE || 'Europe/Istanbul';
const pad = n => String(n).padStart(2, '0');

const DAY_KEYS   = ['pazar', 'pazartesi', 'salı', 'çarşamba', 'perşembe', 'cuma', 'cumartesi'];
const DAY_LABELS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const WEEKDAY_IDX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
});

function parts(d = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(d).map(x => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    hh: p.hour === '24' ? '00' : p.hour,
    mm: p.minute,
    dow: WEEKDAY_IDX[p.weekday] ?? 0,
  };
}

const todayStr     = () => parts().date;
const nowHH        = () => { const p = parts(); return `${p.hh}:${p.mm}`; };
const todayDow     = () => parts().dow;
const todayKey     = () => DAY_KEYS[todayDow()];
const todayLabel   = () => DAY_LABELS[todayDow()];

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function dowOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
}

function parseTime(raw) {
  if (raw === null || raw === undefined) return null;
  const m = String(raw).trim().match(/^(\d{1,2})[.:](\d{2})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10), min = parseInt(m[2], 10);
  if (h > 23 || min > 59) return null;
  return pad(h) + ':' + pad(min);
}
const toMinutes = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
function addMins(hhmm, n) {
  const t = (((toMinutes(hhmm) + n) % 1440) + 1440) % 1440;
  return pad(Math.floor(t / 60)) + ':' + pad(t % 60);
}

/** now (HH:MM), start/end (HH:MM) — gece yarısını aşan aralıkları da destekler. */
function inRange(now, start, end) {
  const n = toMinutes(now), s = toMinutes(start), e = toMinutes(end);
  return s <= e ? (n >= s && n < e) : (n >= s || n < e);
}

/** hhmm saatinden itibaren `windowMin` dakika içinde miyiz? (yeniden başlatma sonrası kaçırılanları yakalamak için) */
function withinAfter(now, hhmm, windowMin) {
  const diff = toMinutes(now) - toMinutes(hhmm);
  return diff >= 0 && diff <= windowMin;
}

module.exports = {
  TZ, pad, DAY_KEYS, DAY_LABELS,
  todayStr, nowHH, todayDow, todayKey, todayLabel,
  addDays, dowOf, parseTime, toMinutes, addMins, inRange, withinAfter,
};
