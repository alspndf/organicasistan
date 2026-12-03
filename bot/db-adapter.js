'use strict';

/**
 * Web uygulamasının bot API'sine köprü. Veritabanı TEK gerçek kaynaktır.
 *
 * Eski sürümden farklar:
 *  - Hatalar yutulmuyor: loglanıyor, ağ hatasında bir kez daha deneniyor.
 *  - Yazma işlemleri Promise döndürüyor (başarılı mı bilinsin diye).
 *  - Bekleyen yazma sayısı (inflight) takip ediliyor; senkron sırasında DB'den yenileme yapılmasın diye.
 *  - Sabit "organic-bot-internal" yedek şifresi KALDIRILDI.
 */

const WEB_URL = (process.env.WEB_APP_URL || 'http://localhost:3000').replace(/\/$/, '');
const SECRET  = process.env.BOT_SECRET || '';
const USER_ID = process.env.WEB_USER_ID || '';
const { todayStr } = require('./lib/util');

const HEADERS = {
  'Content-Type': 'application/json',
  'x-bot-secret': SECRET,
  'x-bot-user-id': USER_ID,
};

let inflight = 0;

async function request(method, path, body, timeoutMs = 10000) {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${WEB_URL}${path}`, {
      method,
      headers: HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      console.warn(`[DB] ${method} ${path} → HTTP ${res.status}`);
      return { ok: false, status: res.status, data: null };
    }
    const data = await res.json().catch(() => null);
    return { ok: true, status: res.status, data };
  } catch (e) {
    console.warn(`[DB] ${method} ${path} hata: ${e.message}`);
    return { ok: false, status: 0, data: null, error: e.message };
  } finally {
    clearTimeout(timer);
  }
}

/** Yazma: sayaçlı ve ağ hatasında bir kez yeniden dener. */
async function write(method, path, body) {
  inflight++;
  try {
    let r = await request(method, path, body);
    if (!r.ok && r.status === 0) {           // ağ hatası / zaman aşımı
      await new Promise(res => setTimeout(res, 800));
      r = await request(method, path, body);
    }
    return r.ok;
  } finally {
    inflight--;
  }
}

const isReady = () => !!(SECRET && USER_ID);

// ── Görevler ────────────────────────────────────────────────────────────────
const syncTask = (task, date) =>
  write('POST', '/api/bot/tasks', {
    id: task.id, title: task.title, time: task.time, status: task.status || 'pending',
    date: date || todayStr(),
  });

const updateTaskStatus = (id, status) => write('PATCH', '/api/bot/tasks', { id, status });
const deleteTask       = id => write('DELETE', `/api/bot/tasks?id=${encodeURIComponent(id)}`);

/** Belirli günün görevleri. Başarısızsa null (boş liste ile karıştırılmasın). */
async function getTasks(date) {
  const r = await request('GET', `/api/bot/tasks?date=${date || todayStr()}`);
  return r.ok && Array.isArray(r.data) ? r.data : null;
}

// ── Rutinler ────────────────────────────────────────────────────────────────
const saveRoutine   = (text, time) => write('POST', '/api/bot/routines', { text, time: time || null });
const deleteRoutine = id => write('DELETE', `/api/bot/routines?id=${encodeURIComponent(id)}`);
async function getRoutines() {
  const r = await request('GET', '/api/bot/routines');
  return r.ok && Array.isArray(r.data) ? r.data : null;
}

// ── Konuşma geçmişi ─────────────────────────────────────────────────────────
async function getConversationHistory() {
  const r = await request('GET', '/api/bot/history');
  return r.ok && Array.isArray(r.data) ? r.data : [];
}
const saveConversationHistory = messages => write('PUT', '/api/bot/history', messages);

// ── Takvim ──────────────────────────────────────────────────────────────────
async function getCalendarEvents(date) {
  const r = await request('GET', `/api/bot/calendar?date=${date || todayStr()}`);
  return r.ok ? r.data : null;
}

// ── Hafıza / kişilik / ayarlar ──────────────────────────────────────────────
/** → { names:{assistantName,userName}, persona:{}, settings:{}, facts:[{key,text,category,at}], weekly:{}, schedules:[] } */
async function getMemory() {
  const r = await request('GET', '/api/bot/memory');
  return r.ok ? r.data : null;
}
const putMemory    = (type, key, value) => write('PUT', '/api/bot/memory', { type, key, value });
const deleteMemory = (type, key) => write('DELETE', `/api/bot/memory?type=${encodeURIComponent(type)}&key=${encodeURIComponent(key)}`);

// ── E-posta ─────────────────────────────────────────────────────────────────
async function analyzeEmails() {
  const r = await request('POST', '/api/email/bot-analyze', {}, 45000);
  return r;
}

module.exports = {
  isReady, inflight: () => inflight,
  syncTask, updateTaskStatus, deleteTask, getTasks,
  saveRoutine, deleteRoutine, getRoutines,
  getConversationHistory, saveConversationHistory,
  getCalendarEvents,
  getMemory, putMemory, deleteMemory,
  analyzeEmails,
};
