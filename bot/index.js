/**
 * Organic Assistant — Telegram botu (v2)
 *
 * Mimari: veritabanı (web uygulaması) tek gerçek kaynak; bot bellekte yalnızca "bugün"ün önbelleğini tutar.
 *  - Her ~20 sn: gün değişimi, görev tetikleme, sabah/akşam/yoklama mesajları
 *  - Her 5 dk : görevleri, hafızayı, kişiliği, rutinleri DB'den tazele (web'de yapılan değişiklikler gelir)
 *  - Mesajlar tek tek sıraya alınır (aynı anda iki ajan döngüsü çalışmaz)
 */

'use strict';

try { require('dotenv').config(); } catch { /* dotenv yoksa sorun değil */ }

const crypto      = require('crypto');
const https       = require('https');
const TelegramBot = require('node-telegram-bot-api');
const cron        = require('node-cron');
const Anthropic   = require('@anthropic-ai/sdk');

const db = require('./db-adapter');
const {
  TZ, DAY_LABELS, todayStr, nowHH, todayKey, todayLabel, addDays, dowOf,
  parseTime, toMinutes, addMins, inRange, withinAfter,
} = require('./lib/util');
const { sanitizeMessages, normalizeBlocks } = require('./lib/history');
const { buildPersonaPrompt, buildMemoryBlock, PROACTIVE_HINTS } = require('./lib/persona');

// ─── Config ───────────────────────────────────────────────────────────────────
const TOKEN         = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID       = process.env.TELEGRAM_CHAT_ID;
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL         = process.env.BOT_MODEL      || 'claude-sonnet-4-6';
const FAST_MODEL    = process.env.BOT_FAST_MODEL || 'claude-haiku-4-5-20251001';

if (!TOKEN || !CHAT_ID || !ANTHROPIC_KEY) {
  console.error('❌ TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID ve ANTHROPIC_API_KEY gerekli.');
  process.exit(1);
}
if (!db.isReady()) {
  console.error('❌ BOT_SECRET ve WEB_USER_ID gerekli (web uygulaması ile konuşmak için). Botu web panelinden başlat.');
  process.exit(1);
}

const anthropic = new Anthropic({ apiKey: ANTHROPIC_KEY });
const bot       = new TelegramBot(TOKEN, { polling: true });

bot.on('polling_error', e => {
  const msg = String(e && e.message || e);
  if (msg.includes('409')) console.error('[TG] ⚠️ 409: Bu token ile BAŞKA bir bot örneği de çalışıyor (yerel + sunucu?). Birini kapat.');
  else console.error('[TG] polling hatası:', msg);
});

// ─── Durum ────────────────────────────────────────────────────────────────────
let tasks     = [];        // bugünün görevleri: { id, title, time, status, synced }
let routines  = [];        // { id, text, time }
let currentDate = todayStr();
const firedKeys = new Set();

// DB'den gelen hafıza önbelleği
let mem = {
  names:    { assistantName: process.env.BOT_ASSISTANT_NAME || 'Yeliz', userName: process.env.BOT_USER_NAME || 'Kullanıcı' },
  persona:  {},
  settings: {},
  facts:    [],
  weekly:   {},
  schedules: [],
};
let calendarCache = { date: '', events: [] };

let pendingReschedule         = null;   // { id, at }
let pendingDeleteIds          = [];
let pendingAnalysisReschedule = null;

let lastMessageAt     = Date.now();
let lastProactiveAt   = 0;
let unansweredPings   = 0;     // kullanıcı yazmadan gönderdiğim proaktif mesaj sayısı
let proactiveToday    = 0;

const SETTING_DEFAULTS = {
  proactivity: 'normal',   // off | low | normal | high
  quiet_start: '23:30',
  quiet_end:   '08:00',
  morning_time: '09:00',
  evening_time: '21:30',
};
const PROACTIVITY = {
  off:    { morning: false, evening: false, silenceMin: 0,   dailyCap: 0 },
  low:    { morning: true,  evening: true,  silenceMin: 0,   dailyCap: 2 },
  normal: { morning: true,  evening: true,  silenceMin: 240, dailyCap: 4 },
  high:   { morning: true,  evening: true,  silenceMin: 120, dailyCap: 6 },
};
const setting = k => (mem.settings[k] && String(mem.settings[k]).trim()) || SETTING_DEFAULTS[k];

const ASSISTANT = () => mem.names.assistantName || 'Yeliz';
const USER      = () => mem.names.userName || 'Kullanıcı';

// ─── Yardımcılar ──────────────────────────────────────────────────────────────
const newId = () => 'b' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
const PRE_REMIND = 5;

function slotTaken(time) { return tasks.some(t => t.time === time && t.status === 'pending'); }
const pendingTasks = () => tasks.filter(t => t.status === 'pending').sort((a, b) => a.time.localeCompare(b.time));
const sortedTasks  = () => [...tasks].sort((a, b) => a.time.localeCompare(b.time));

function planText(list = sortedTasks(), title = '📋 Bugünün planı:') {
  if (!list.length) return '📋 Görev yok.';
  return `${title}\n\n` + list
    .map((t, i) => `${i + 1}. ${t.status === 'done' ? '✅' : '⏳'} ${t.time} — ${t.title}`)
    .join('\n');
}

function trackSync(task, date) {
  db.syncTask(task, date).then(ok => { if (ok && date === undefined) task.synced = true; });
}

function addTask(title, time) {
  const task = { id: newId(), title, time, status: 'pending', synced: false };
  tasks.push(task);
  console.log(`[ADD] ${task.time} — ${task.title}`);
  trackSync(task);
  return task;
}

function removeTasks(ids) {
  const set = new Set(ids);
  const removed = tasks.filter(t => set.has(t.id));
  tasks = tasks.filter(t => !set.has(t.id));
  removed.forEach(t => db.deleteTask(t.id));     // ← eski sürümde bu yoktu: silinen görev yeniden başlatınca geri geliyordu
  return removed;
}

// ─── Telegram ─────────────────────────────────────────────────────────────────
async function send(text) {
  if (!text) return;
  const chunks = [];
  for (let i = 0; i < text.length; i += 4000) chunks.push(text.slice(i, i + 4000));
  for (const c of chunks) {
    try { await bot.sendMessage(CHAT_ID, c); }
    catch (e) { console.error('[TG] gönderilemedi:', e.message); }
  }
}

function sendButtons(text, buttons) {
  return bot.sendMessage(CHAT_ID, text, {
    reply_markup: { inline_keyboard: [buttons.map(b => ({ text: b.label, callback_data: b.data }))] },
  }).catch(e => console.error('[TG] buton mesajı gönderilemedi:', e.message));
}

function fireTask(task) {
  return sendButtons(
    `⏰ ${USER()}, sıradaki iş:\n\n📌 ${task.title}\n\nOldu mu?`,
    [
      { label: '✅ Yaptım',   data: `DONE:${task.id}` },
      { label: '❌ Yapmadım', data: `NOTDONE:${task.id}` },
    ]
  );
}

/** Ajan çalışırken "yazıyor…" göster. */
function withTyping(fn) {
  const ping = () => bot.sendChatAction(CHAT_ID, 'typing').catch(() => {});
  ping();
  const timer = setInterval(ping, 4000);
  return fn().finally(() => clearInterval(timer));
}

// ─── Mesaj sırası ─────────────────────────────────────────────────────────────
let queue = Promise.resolve();
function enqueue(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(e => console.error('[QUEUE]', e && e.message));
  return run;
}

// ─── Konuşma geçmişi ──────────────────────────────────────────────────────────
const conversationHistory = [];
const MAX_HISTORY = 40;
let _historyTimer = null;

function scheduleSaveHistory() {
  clearTimeout(_historyTimer);
  _historyTimer = setTimeout(() => db.saveConversationHistory(conversationHistory), 3000);
}

function trimHistory() {
  while (conversationHistory.length > MAX_HISTORY) conversationHistory.shift();
  const clean = sanitizeMessages(conversationHistory);
  conversationHistory.length = 0;
  conversationHistory.push(...clean);
}

// ─── Sistem prompt'u ──────────────────────────────────────────────────────────
function buildStaticSystem() {
  return buildPersonaPrompt({ assistantName: ASSISTANT(), userName: USER(), persona: mem.persona });
}

function buildDynamicContext() {
  const dayItems = (mem.weekly[todayKey()] || []);
  const taskList = tasks.length
    ? sortedTasks().map((t, i) => `${i + 1}. [${t.status}] ${t.time} — ${t.title}`).join('\n')
    : 'Görev yok.';

  let ctx = '';
  const memBlock = buildMemoryBlock({ userName: USER(), facts: mem.facts, weekly: mem.weekly, todayKey: todayKey() });
  if (memBlock) ctx += memBlock + '\n\n';

  ctx += `## Anlık durum
Tarih: ${todayStr()} (${todayLabel()}) | Saat: ${nowHH()} (${TZ})
Bekleyen görev: ${pendingTasks().length}`;

  if (pendingReschedule) {
    const t = tasks.find(x => x.id === pendingReschedule.id);
    if (t) ctx += `\nErteleme bekleniyor: "${t.title}" (${t.time}) — kullanıcı yeni saat/gün söylerse reschedule_task kullan.`;
  }
  ctx += `\n\n## Bugünkü görevler\n${taskList}`;

  if (calendarCache.date === todayStr() && calendarCache.events.length) {
    ctx += `\n\n## Bugün Google Takvim\n` + calendarCache.events.map(e => `- ${e}`).join('\n');
  }
  if (routines.length) {
    ctx += `\n\n## Kayıtlı günlük rutinler\n` + routines.map(r => `- ${r.time ? r.time + ' — ' : ''}${r.text}`).join('\n');
  }
  return ctx;
}

// ─── Araçlar ──────────────────────────────────────────────────────────────────
const AGENT_TOOLS = [
  { name: 'add_task',
    description: 'Yeni görev ekle. Gelecek tarih için date ver (YYYY-MM-DD), bugün için boş bırak.',
    input_schema: { type: 'object', properties: {
      time:  { type: 'string', description: 'HH:MM' },
      title: { type: 'string', description: 'Görev başlığı' },
      date:  { type: 'string', description: 'YYYY-MM-DD — sadece gelecek tarihler için' },
    }, required: ['time', 'title'] } },
  { name: 'edit_task',
    description: 'Bugünkü bir görevin başlığını değiştir.',
    input_schema: { type: 'object', properties: {
      identifier: { type: 'string', description: 'Saat (HH:MM), sıra numarası veya anahtar kelime' },
      new_title:  { type: 'string' },
    }, required: ['identifier', 'new_title'] } },
  { name: 'delete_tasks',
    description: 'Görev(ler)i sil. Önce confirmed:false ile onay iste, kullanıcı onaylayınca confirmed:true ile tekrar çağır.',
    input_schema: { type: 'object', properties: {
      identifiers: { type: 'string', description: '"1,2,3" sıra numaraları, "all" ya da anahtar kelime' },
      confirmed:   { type: 'boolean' },
    }, required: ['identifiers', 'confirmed'] } },
  { name: 'mark_done',
    description: 'Görevi tamamlandı işaretle. "last" son bekleyeni işaretler.',
    input_schema: { type: 'object', properties: { identifier: { type: 'string' } }, required: ['identifier'] } },
  { name: 'reschedule_task',
    description: 'Görevi yeni saate taşı. Başka güne taşımak için new_date ver (YYYY-MM-DD).',
    input_schema: { type: 'object', properties: {
      identifier: { type: 'string' },
      new_time:   { type: 'string', description: 'HH:MM' },
      new_date:   { type: 'string', description: 'YYYY-MM-DD (opsiyonel)' },
    }, required: ['identifier', 'new_time'] } },
  { name: 'create_daily_plan',
    description: 'Kullanıcının anlattıklarından bugün için zaman blokları üretip görev olarak ekler.',
    input_schema: { type: 'object', properties: { description: { type: 'string' } }, required: ['description'] } },
  { name: 'get_plan',
    description: 'Görev listesini getir. date verilmezse bugün; başka gün için YYYY-MM-DD.',
    input_schema: { type: 'object', properties: { date: { type: 'string' } }, required: [] } },
  { name: 'remember',
    description: 'Kullanıcı hakkında KALICI değeri olan bir bilgiyi hafızaya kaydet (kişi, hedef, tercih, alışkanlık, proje, önemli olay). Geçici/günlük şeyleri kaydetme. Aynı konuyu güncellemek için aynı key\'i kullan.',
    input_schema: { type: 'object', properties: {
      key:      { type: 'string', description: 'Kısa kimlik, ör. "ingilizce-hedefi", "kardesi-ayse". Küçük harf, tire.' },
      text:     { type: 'string', description: 'Bilginin kendisi, net ve kısa.' },
      category: { type: 'string', enum: ['kişi', 'hedef', 'tercih', 'alışkanlık', 'proje', 'olay', 'diğer'], description: 'Kategori' },
    }, required: ['key', 'text'] } },
  { name: 'forget',
    description: 'Hafızadan bir bilgiyi sil. key ya da içinde geçen kelime ile eşleşir.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'list_memories',
    description: 'Kayıtlı hafıza maddelerini listele.',
    input_schema: { type: 'object', properties: {}, required: [] } },
  { name: 'save_weekly',
    description: 'Haftalık düzenli programa madde ekle (ör. "pazartesi 19:00 spor").',
    input_schema: { type: 'object', properties: {
      day:      { type: 'string', enum: ['pazar', 'pazartesi', 'salı', 'çarşamba', 'perşembe', 'cuma', 'cumartesi'] },
      activity: { type: 'string' },
    }, required: ['day', 'activity'] } },
  { name: 'analyze_emails',
    description: 'Gmail e-postalarını analiz et, aksiyon öğelerini çıkar.',
    input_schema: { type: 'object', properties: {}, required: [] } },
  { name: 'save_routine',
    description: 'Günlük rutin kaydet ("her gün X\'te Y yap"). "[Otomatik rutin tetiklendi]" ile başlayan mesajlarda KULLANMA; orada eylemi doğrudan yap.',
    input_schema: { type: 'object', properties: {
      text: { type: 'string' }, time: { type: 'string', description: 'HH:MM (opsiyonel)' },
    }, required: ['text'] } },
  { name: 'get_routines',
    description: 'Kayıtlı rutinleri listele.',
    input_schema: { type: 'object', properties: {}, required: [] } },
  { name: 'delete_routine',
    description: 'Bir rutini sil (sıra numarası veya anahtar kelime ile).',
    input_schema: { type: 'object', properties: { identifier: { type: 'string' } }, required: ['identifier'] } },
  { name: 'get_current_time',
    description: 'Şu anki tarih ve saati al.',
    input_schema: { type: 'object', properties: {}, required: [] } },
  { name: 'get_calendar_events',
    description: 'Google Takvim etkinliklerini getir.',
    input_schema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD, boşsa bugün' } }, required: [] } },
  { name: 'set_schedule',
    description: 'Her gün belirli saatte günlük analiz çalıştır ("her gece 00:00\'da analiz yap").',
    input_schema: { type: 'object', properties: {
      time: { type: 'string' }, action: { type: 'string', enum: ['daily_analysis'] }, description: { type: 'string' },
    }, required: ['time', 'action', 'description'] } },
];

function findTask(identifier) {
  if (!identifier) return null;
  const id = String(identifier).trim();
  if (id === 'last') return [...tasks].reverse().find(t => t.status === 'pending') || null;

  const parsed = parseTime(id);
  if (parsed) return tasks.find(t => t.time === parsed && t.status === 'pending') || null;

  const num = parseInt(id, 10);
  if (/^\d+$/.test(id) && num >= 1) {
    const t = sortedTasks()[num - 1];
    return t || null;
  }
  const kw = id.toLowerCase();
  return tasks.find(t => t.status === 'pending' && t.title.toLowerCase().includes(kw)) || null;
}

const slug = s => String(s).toLowerCase()
  .replace(/ı/g, 'i').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ö/g, 'o').replace(/ç/g, 'c')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'not';

async function executeTool(name, input) {
  switch (name) {

    case 'add_task': {
      const t = parseTime(input.time);
      if (!t) return `❌ Geçersiz saat: ${input.time}`;
      if (input.date && input.date > todayStr()) {
        const future = { id: newId(), title: input.title, time: t, status: 'pending' };
        const ok = await db.syncTask(future, input.date);
        return ok ? `✅ ${input.date} için eklendi: ${t} — ${input.title}` : '❌ Kaydedilemedi (veritabanına ulaşılamadı), tekrar dene.';
      }
      const clash = slotTaken(t);
      const task  = addTask(input.title, t);
      return `✅ Eklendi: ${task.time} — ${task.title}${clash ? ' (aynı saatte başka bir görev de var)' : ''}`;
    }

    case 'edit_task': {
      const task = findTask(input.identifier);
      if (!task) return `❌ "${input.identifier}" bulunamadı.`;
      const old = task.title;
      task.title = input.new_title;
      trackSync(task);
      return `✅ Güncellendi: ${task.time} — ${old} → ${task.title}`;
    }

    case 'delete_tasks': {
      const sorted = sortedTasks();
      let toDelete = [];
      const idf = String(input.identifiers).trim();
      if (idf === 'all') {
        toDelete = sorted.filter(t => t.status === 'pending');
      } else if (/^[\d,\s]+$/.test(idf)) {
        toDelete = idf.split(',').map(n => sorted[parseInt(n.trim(), 10) - 1]).filter(Boolean);
      } else {
        const f = findTask(idf);
        if (f) toDelete = [f];
      }
      if (!toDelete.length) return '❌ Silinecek görev bulunamadı.';
      if (!input.confirmed) {
        pendingDeleteIds = toDelete.map(t => t.id);
        return `Şunlar silinecek, onay bekliyorum:\n${toDelete.map(t => `• ${t.time} — ${t.title}`).join('\n')}`;
      }
      const removed = removeTasks(toDelete.map(t => t.id));
      pendingDeleteIds = [];
      return `🗑 Silindi:\n${removed.map(t => `• ${t.time} — ${t.title}`).join('\n')}`;
    }

    case 'mark_done': {
      const task = findTask(input.identifier)
        || (pendingReschedule ? tasks.find(t => t.id === pendingReschedule.id) : null)
        || [...tasks].reverse().find(t => t.status === 'pending');
      if (!task) return '❌ Tamamlanacak bekleyen görev yok.';
      task.status = 'done';
      pendingReschedule = null;
      db.updateTaskStatus(task.id, 'done');
      return `✅ Tamamlandı: ${task.time} — ${task.title}`;
    }

    case 'reschedule_task': {
      const task = findTask(input.identifier)
        || (pendingReschedule ? tasks.find(t => t.id === pendingReschedule.id) : null);
      if (!task) return `❌ "${input.identifier}" bulunamadı.`;
      const newTime = parseTime(input.new_time);
      if (!newTime) return `❌ Geçersiz saat: ${input.new_time}`;
      pendingReschedule = null;
      if (input.new_date && input.new_date > todayStr()) {
        // başka güne taşı: bugünden çıkar, hedef güne yaz (aynı id → DB'de tarih de güncellenir)
        const moved = { ...task, time: newTime, status: 'pending' };
        tasks = tasks.filter(t => t.id !== task.id);
        const ok = await db.syncTask(moved, input.new_date);
        return ok ? `✅ ${input.new_date} ${newTime}'e taşındı: ${task.title}` : '❌ Taşınamadı, tekrar dene.';
      }
      task.time = newTime;
      trackSync(task);
      return `✅ Taşındı: ${task.time} — ${task.title}`;
    }

    case 'create_daily_plan': {
      const blocks = await generateDailyPlan(input.description);
      if (!blocks || !blocks.length) return '❌ Plan oluşturulamadı.';
      const added = [];
      for (const b of blocks) {
        const t = parseTime(b.time);
        if (!t || slotTaken(t)) continue;
        added.push(addTask(b.title, t));
      }
      if (!added.length) return '❌ Tüm saatler dolu çıktı.';
      return `Plan hazır:\n${added.map(t => `⏳ ${t.time} — ${t.title}`).join('\n')}`;
    }

    case 'get_plan': {
      if (input.date && input.date !== todayStr()) {
        const rows = await db.getTasks(input.date);
        if (!rows) return '❌ Veritabanına ulaşılamadı.';
        if (!rows.length) return `📋 ${input.date} için görev yok.`;
        return planText(rows, `📋 ${input.date} (${DAY_LABELS[dowOf(input.date)]}) planı:`);
      }
      return planText();
    }

    case 'remember': {
      const key = slug(input.key || input.text);
      const rec = { t: String(input.text).trim(), c: input.category || 'genel', at: new Date().toISOString() };
      if (!rec.t) return '❌ Boş bilgi kaydedilmez.';
      const ok = await db.putMemory('fact', key, JSON.stringify(rec));
      if (!ok) return '❌ Hafızaya yazılamadı.';
      const i = mem.facts.findIndex(f => f.key === key);
      const fact = { key, text: rec.t, category: rec.c, at: rec.at };
      if (i >= 0) mem.facts[i] = fact; else mem.facts.unshift(fact);
      return `🧠 Kaydedildi (${key}): ${rec.t}`;
    }

    case 'forget': {
      const q = String(input.query).toLowerCase().trim();
      if (q.length < 3) return '❌ Neyi unutacağımı biraz daha net söyle (en az 3 harf).';
      const hits = mem.facts.filter(f => f.key === q || f.key.includes(slug(q)) || f.text.toLowerCase().includes(q));
      if (!hits.length) return `❌ "${input.query}" ile eşleşen bir şey yok.`;
      if (hits.length > 3) return `Çok fazla eşleşme var (${hits.length}), hangisi?\n` + hits.map(h => `• ${h.text}  [${h.key}]`).join('\n');
      for (const h of hits) await db.deleteMemory('fact', h.key);
      mem.facts = mem.facts.filter(f => !hits.includes(f));
      return `🗑 Unuttum:\n${hits.map(h => `• ${h.text}`).join('\n')}`;
    }

    case 'list_memories':
      return mem.facts.length
        ? mem.facts.map(f => `• (${f.category}) ${f.text}  [${f.key}]`).join('\n')
        : 'Henüz kayıtlı bir şey yok.';

    case 'save_weekly': {
      const day = String(input.day).toLowerCase();
      const list = [...(mem.weekly[day] || [])];
      if (!list.includes(input.activity)) list.push(input.activity);
      const ok = await db.putMemory('weekly', day, JSON.stringify(list));
      if (!ok) return '❌ Kaydedilemedi.';
      mem.weekly[day] = list;
      return `📅 Haftalık düzene eklendi: ${day} — ${input.activity}`;
    }

    case 'save_routine': {
      const time = input.time ? parseTime(input.time) : null;
      if (input.time && !time) return `❌ Geçersiz saat: ${input.time}`;
      const ok = await db.saveRoutine(input.text, time);
      if (!ok) return '❌ Rutin kaydedilemedi.';
      await refreshRoutines();
      return time
        ? `🔁 Rutin kaydedildi: "${input.text}" — her gün ${time}'da çalışacak.`
        : `🔁 Rutin kaydedildi: "${input.text}"`;
    }

    case 'get_routines':
      return routines.length
        ? '📋 Rutinler:\n' + routines.map((r, i) => `${i + 1}. ${r.time ? r.time + ' — ' : ''}${r.text}`).join('\n')
        : '📋 Kayıtlı rutin yok.';

    case 'delete_routine': {
      const idf = String(input.identifier).trim().toLowerCase();
      const r = /^\d+$/.test(idf) ? routines[parseInt(idf, 10) - 1] : routines.find(x => x.text.toLowerCase().includes(idf));
      if (!r) return '❌ Rutin bulunamadı.';
      const ok = await db.deleteRoutine(r.id);
      if (!ok) return '❌ Silinemedi.';
      await refreshRoutines();
      return `🗑 Rutin silindi: ${r.text}`;
    }

    case 'get_current_time':
      return `🕐 ${nowHH()} | ${todayStr()} (${todayLabel()}) — ${TZ}`;

    case 'get_calendar_events': {
      const date = input.date || todayStr();
      const ev = await db.getCalendarEvents(date);
      if (ev && ev.error) return `❌ Google Takvim hatası: ${ev.error}`;
      if (!Array.isArray(ev)) return '❌ Takvime ulaşılamadı (Google Takvim bağlı mı?).';
      if (!ev.length) return `📅 ${date} tarihinde etkinlik yok.`;
      return `📅 Google Takvim (${date}):\n` + ev.map(e => `• ${e.allDay ? 'Tüm gün' : e.start} — ${e.title}${e.location ? ' 📍 ' + e.location : ''}`).join('\n');
    }

    case 'set_schedule': {
      const time = parseTime(input.time);
      if (!time) return `❌ Geçersiz saat: ${input.time}`;
      const s = { time, action: input.action, description: input.description };
      const ok = await db.putMemory('schedule', `${s.action}@${s.time}`, JSON.stringify(s));
      if (!ok) return '❌ Kaydedilemedi.';
      mem.schedules = [...mem.schedules.filter(x => !(x.action === s.action && x.time === s.time)), s];
      registerSchedule(s);
      return `⏰ Kaydedildi: her gün ${s.time} — ${s.description}`;
    }

    case 'analyze_emails': {
      const r = await db.analyzeEmails();
      if (!r.ok || !r.data) return '❌ E-postalar alınamadı (Gmail bağlı mı?).';
      const { summary, actionItems, emailCount } = r.data;
      let out = `${emailCount} e-posta analiz edildi.\n`;
      if (summary) out += `Özet: ${summary}\n`;
      if (actionItems && actionItems.length) {
        out += `\nAksiyon öğeleri (${actionItems.length}):\n`;
        actionItems.forEach((it, i) => {
          out += `${i + 1}. [${it.type}] ${it.title}${it.time ? ' — ' + it.time : ''}${it.from ? ' (' + it.from + ')' : ''}\n`;
        });
      } else out += 'Aksiyon gerektiren e-posta yok.';
      return out;
    }

    default:
      return `❌ Bilinmeyen araç: ${name}`;
  }
}

// ─── Plan üretici ─────────────────────────────────────────────────────────────
const PLANNER_SYSTEM = `Sen bir günlük plan oluşturucususun. Görevleri zaman bloklarına yerleştir.
Kurallar:
- Her görev 30-90 dakika, çakışma yok, gün içine sığacak kadar
- Gündüz (09:00-17:00) → planlama, araştırma, yazı, toplantı; akşam (17:00-21:00) → çekim, prodüksiyon, uygulama
- Benzer görevleri birleştir; şu andan ÖNCEKİ saatlere görev koyma
SADECE JSON döndür: [{"time":"HH:MM","title":"görev başlığı"}]`;

async function generateDailyPlan(userText) {
  let ctx = `Şu an: ${nowHH()}, Gün: ${todayLabel()}\n`;
  const dayItems = mem.weekly[todayKey()] || [];
  if (dayItems.length) ctx += `Haftalık düzen (bugün): ${dayItems.join(', ')}\n`;
  const habits = mem.facts.filter(f => f.category === 'alışkanlık').map(f => f.text);
  if (habits.length) ctx += `Alışkanlıklar: ${habits.join('; ')}\n`;
  const taken = pendingTasks().map(t => t.time);
  if (taken.length) ctx += `Dolu saatler: ${taken.join(', ')}\n`;
  ctx += `\nKullanıcı mesajı:\n"${userText}"\n\nSadece JSON.`;
  try {
    const r = await anthropic.messages.create({
      model: MODEL, max_tokens: 1024, system: PLANNER_SYSTEM,
      messages: [{ role: 'user', content: ctx }],
    });
    const text  = r.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const match = text.match(/\[[\s\S]*\]/);
    if (match) return JSON.parse(match[0]).filter(b => b.time && b.title);
  } catch (e) { console.error('[PLANNER]', e.message); }
  return null;
}

// ─── Ajan döngüsü ─────────────────────────────────────────────────────────────
async function runAgent(userText) {
  const turn = [{ role: 'user', content: userText }];   // tur başarıyla biterse geçmişe işlenir; yarım kalan tur geçmişi bozmaz

  for (let round = 0; round < 8; round++) {
    let response;
    try {
      response = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 1500,
        system: [
          { type: 'text', text: buildStaticSystem(), cache_control: { type: 'ephemeral' } },
          { type: 'text', text: buildDynamicContext() },
        ],
        tools: AGENT_TOOLS,
        messages: sanitizeMessages([...conversationHistory, ...turn]),
      });
    } catch (e) {
      console.error('[AGENT] Claude hatası:', e.message);
      await send(`Şu an Claude'a ulaşamadım, birazdan tekrar dener misin? 🙏`);
      return;
    }

    const content = normalizeBlocks(response.content);
    const toolUses = content.filter(c => c.type === 'tool_use');

    if (!toolUses.length || response.stop_reason !== 'tool_use') {
      // Yarım kalmış (max_tokens ile kesilen) tool_use bloklarını geçmişe SOKMA: eşleşen tool_result olmaz ve geçmiş bozulur.
      const textBlocks = content.filter(c => c.type === 'text');
      const finalText  = textBlocks.map(c => c.text).join('\n').trim();
      turn.push({ role: 'assistant', content: textBlocks.length ? textBlocks : [{ type: 'text', text: '👍' }] });
      conversationHistory.push(...turn);
      trimHistory();
      scheduleSaveHistory();
      await send(finalText || '👍');
      return;
    }

    turn.push({ role: 'assistant', content });
    const results = [];
    for (const tu of toolUses) {
      console.log(`[AGENT] Araç: ${tu.name}`, JSON.stringify(tu.input));
      let result, isError = false;
      try { result = await executeTool(tu.name, tu.input || {}); }
      catch (e) { result = `Araç hatası: ${e.message}`; isError = true; console.error(`[AGENT] ${tu.name} hata:`, e); }
      console.log(`[AGENT] Sonuç: ${String(result).split('\n')[0]}`);
      results.push({ type: 'tool_result', tool_use_id: tu.id, content: String(result), ...(isError ? { is_error: true } : {}) });
    }
    turn.push({ role: 'user', content: results });
  }

  await send('Bu işte takıldım, biraz daha net söyler misin? 🙏');
}

/** Kullanıcı mesajı → sıraya al → ajan. */
function handleUserText(text) {
  lastMessageAt = Date.now();
  unansweredPings = 0;
  return enqueue(() => withTyping(() => runAgent(text)).catch(async e => {
    console.error('[MSG] Kritik hata:', e);
    await send('Bir şey ters gitti, tekrar dener misin? 🙏');
  }));
}

// ─── Proaktif mesajlar (arkadaş katmanı) ─────────────────────────────────────
const FALLBACKS = {
  morning: () => pendingTasks().length ? `Günaydın ${USER()} ☀️\n\n${planText(pendingTasks(), 'Bugün şunlar var:')}` : `Günaydın ${USER()} ☀️ Bugün nasıl bir gün olsun?`,
  evening: () => `${USER()}, bugün nasıl geçti?`,
  silence: () => `${USER()}, ne yapıyorsun, her şey yolunda mı?`,
};

function proactiveAllowed(kind) {
  const cfg = PROACTIVITY[setting('proactivity')] || PROACTIVITY.normal;
  if (kind === 'morning' && !cfg.morning) return false;
  if (kind === 'evening' && !cfg.evening) return false;
  if (kind === 'silence' && !cfg.silenceMin) return false;
  if (proactiveToday >= cfg.dailyCap) return false;
  if (unansweredPings >= 3) return false;                          // cevap vermiyorsa bunaltma
  if (inRange(nowHH(), setting('quiet_start'), setting('quiet_end'))) return false;
  return true;
}

async function sendProactive(kind) {
  let text = '';
  try {
    const r = await anthropic.messages.create({
      model: kind === 'silence' ? FAST_MODEL : MODEL,
      max_tokens: 400,
      system: [
        { type: 'text', text: buildStaticSystem(), cache_control: { type: 'ephemeral' } },
        { type: 'text', text: buildDynamicContext() + `\n\n## Şimdiki görevin\n${PROACTIVE_HINTS[kind]}\nSadece göndereceğin mesajın metnini yaz; araç kullanma, açıklama ekleme.` },
      ],
      messages: [{ role: 'user', content: `(sistem: ${kind} proaktif mesajını şimdi yaz)` }],
    });
    text = r.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  } catch (e) { console.error('[PROACTIVE] Claude hatası:', e.message); }
  if (!text) text = FALLBACKS[kind]();

  await send(text);
  proactiveToday++;
  unansweredPings++;
  lastProactiveAt = Date.now();
  // Bağlam için geçmişe işle (kullanıcı cevap verirse ne dendiğini bilsin)
  conversationHistory.push({ role: 'assistant', content: [{ type: 'text', text }] });
  trimHistory();
  scheduleSaveHistory();

  if (kind === 'evening') offerTomorrowReschedule();
  console.log(`[PROACTIVE] ${kind} gönderildi.`);
}

function offerTomorrowReschedule() {
  const pending = pendingTasks();
  if (!pending.length) return;
  pendingAnalysisReschedule = pending.map(t => ({ title: t.title, time: t.time }));
  send(`Bitmeyen ${pending.length} iş var:\n${pending.map(t => `• ${t.time} — ${t.title}`).join('\n')}\n\nYarına aynı saatlerde ekleyeyim mi? (evet / hayır)`);
}

/** "Her gece analiz yap" gibi kullanıcı tanımlı zamanlama (set_schedule). */
async function runDailyAnalysis() {
  await sendProactiveForced('evening');
}
async function sendProactiveForced(kind) {
  const saved = proactiveToday;
  proactiveToday = -999;           // limitleri atla (kullanıcı özellikle istedi)
  try { await sendProactive(kind); } finally { proactiveToday = saved + 1; }
}

// ─── Zamanlayıcı (tek döngü) ──────────────────────────────────────────────────
let ticking = false;

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const date = todayStr();
    const now  = nowHH();

    // 1) Gün değişimi: dünün durumunu temizle, bugünün görevlerini DB'den yükle
    if (date !== currentDate) {
      console.log(`[TICK] Gün değişti: ${currentDate} → ${date}`);
      currentDate = date;
      firedKeys.clear();
      tasks = [];
      pendingReschedule = null; pendingDeleteIds = []; pendingAnalysisReschedule = null;
      proactiveToday = 0;
      await refreshTasksFromDb();
      await refreshCalendar();
    }

    // 2) Görev hatırlatmaları (kaçırılan en fazla 2 dk geriye bakar)
    for (const task of tasks.filter(t => t.status === 'pending')) {
      const preKey  = `pre:${date}:${task.id}:${task.time}`;
      const fireKey = `fire:${date}:${task.id}:${task.time}`;
      const pre = addMins(task.time, -PRE_REMIND);
      if (!firedKeys.has(preKey) && toMinutes(task.time) > toMinutes(now) && withinAfter(now, pre, 1)) {
        firedKeys.add(preKey);
        send(`⏳ ${USER()}, 5 dk sonra: ${task.title}`);
      }
      if (!firedKeys.has(fireKey) && withinAfter(now, task.time, 2)) {
        firedKeys.add(fireKey);
        console.log(`[FIRE] ${task.title} (${task.time})`);
        fireTask(task);
      }
    }

    // 3) Proaktif mesajlar
    if (pendingReschedule && Date.now() - pendingReschedule.at > 30 * 60 * 1000) pendingReschedule = null;

    for (const kind of ['morning', 'evening']) {
      const key = `${kind}:${date}`;
      if (!firedKeys.has(key) && withinAfter(now, setting(`${kind}_time`), 90)) {
        firedKeys.add(key);                         // izin olmasa da işaretle: aynı gün tekrar denenmesin
        if (proactiveAllowed(kind)) await enqueue(() => sendProactive(kind));
      }
    }

    const cfg = PROACTIVITY[setting('proactivity')] || PROACTIVITY.normal;
    if (cfg.silenceMin) {
      const quietFor = (Date.now() - Math.max(lastMessageAt, lastProactiveAt)) / 60000;
      if (quietFor >= cfg.silenceMin && proactiveAllowed('silence')) await enqueue(() => sendProactive('silence'));
    }

    // 4) Periyodik tazeleme (5 dk)
    if (Date.now() - lastRefreshAt > 5 * 60 * 1000) {
      lastRefreshAt = Date.now();
      await Promise.all([refreshMemory(), refreshTasksFromDb(), refreshRoutines()]);
      if (Date.now() - lastCalendarAt > 60 * 60 * 1000) await refreshCalendar();
    }
  } catch (e) {
    console.error('[TICK] hata:', e);
  } finally {
    ticking = false;
  }
}
let lastRefreshAt = Date.now();
let lastCalendarAt = 0;

// ─── DB'den tazeleme ──────────────────────────────────────────────────────────
async function refreshTasksFromDb() {
  if (db.inflight() > 0) return false;                 // yazma sürerken ezme
  const rows = await db.getTasks(todayStr());
  if (!rows) return false;
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const r of rows) {
    const local = tasks.find(t => t.id === r.id);
    if (local) { local.title = r.title; local.time = r.time; local.status = r.status || 'pending'; local.synced = true; }
    else tasks.push({ id: r.id, title: r.title, time: r.time, status: r.status || 'pending', synced: true });
  }
  tasks = tasks.filter(t => byId.has(t.id) || !t.synced);   // web'den silinenleri düşür, henüz yazılmamışları koru
  return true;
}

async function refreshMemory() {
  const m = await db.getMemory();
  if (!m) return false;
  mem = {
    names:    { assistantName: (m.names && m.names.assistantName) || mem.names.assistantName, userName: (m.names && m.names.userName) || mem.names.userName },
    persona:  m.persona  || {},
    settings: m.settings || {},
    facts:    Array.isArray(m.facts) ? m.facts : [],
    weekly:   m.weekly   || {},
    schedules: Array.isArray(m.schedules) ? m.schedules : [],
  };
  mem.schedules.forEach(registerSchedule);
  return true;
}

async function refreshRoutines() {
  const rows = await db.getRoutines();
  if (!rows) return false;
  routines = rows;
  routines.filter(r => r.time).forEach(r => registerSchedule({ time: r.time, action: 'routine', text: r.text, description: r.text }));
  return true;
}

async function refreshCalendar() {
  lastCalendarAt = Date.now();
  const ev = await db.getCalendarEvents(todayStr());
  calendarCache = {
    date: todayStr(),
    events: Array.isArray(ev) ? ev.map(e => `${e.allDay ? 'Tüm gün' : e.start} — ${e.title}`) : [],
  };
}

// ─── Kullanıcı tanımlı cron'lar (rutin / günlük analiz) ──────────────────────
const registeredSchedules = new Set();
function registerSchedule(s) {
  const key = `${s.action}@${s.time}@${s.text || ''}`;      // eski sürümde key'de metin yoktu: aynı saatteki 2. rutin hiç kurulmuyordu
  if (registeredSchedules.has(key)) return;
  registeredSchedules.add(key);
  const [h, m] = s.time.split(':').map(Number);

  cron.schedule(`${m} ${h} * * *`, () => {
    if (s.action === 'daily_analysis') {
      if (!mem.schedules.some(x => x.action === s.action && x.time === s.time)) return;     // silinmişse çalışma
      runDailyAnalysis().catch(e => console.error('[CRON] analiz hatası:', e.message));
    } else if (s.action === 'routine') {
      if (!routines.some(r => r.text === s.text && r.time === s.time)) return;              // web'den silinmişse çalışma
      handleUserText(`[Otomatik rutin tetiklendi — yeni kayıt oluşturma, sadece şimdi yap]: ${s.text}`);
    }
  }, { timezone: TZ });
  console.log(`[CRON] Kuruldu: ${s.description || s.text} (${s.time})`);
}

// ─── Fotoğraf & ses ───────────────────────────────────────────────────────────
function httpGetBuffer(url) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

async function transcribeVoice(fileId) {
  const GROQ_KEY = process.env.GROQ_API_KEY;
  if (!GROQ_KEY) return null;
  const audio = await httpGetBuffer(await bot.getFileLink(fileId));
  const boundary = '----FormBoundary' + Date.now();
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.ogg"\r\nContent-Type: audio/ogg\r\n\r\n`),
    audio,
    Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-large-v3-turbo\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="language"\r\n\r\ntr\r\n`),
    Buffer.from(`--${boundary}--\r\n`),
  ]);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.groq.com', path: '/openai/v1/audio/transcriptions', method: 'POST',
      headers: { Authorization: `Bearer ${GROQ_KEY}`, 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString()).text || null); } catch { resolve(null); } });
    });
    req.on('error', reject);
    req.write(body); req.end();
  });
}

async function extractTasksFromPhoto(buffer, caption) {
  try {
    const r = await anthropic.messages.create({
      model: MODEL, max_tokens: 1024,
      system: 'Görselden görevleri çıkar. Saatler varsa al. SADECE JSON döndür: [{"title":"görev","time":"HH:MM veya null"}]',
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: buffer.toString('base64') } },
        { type: 'text', text: caption ? `Açıklama: "${caption}"\nGörevleri çıkar.` : 'Görevleri çıkar.' },
      ] }],
    });
    const match = r.content.filter(b => b.type === 'text').map(b => b.text).join('').match(/\[[\s\S]*\]/);
    if (match) return JSON.parse(match[0]).filter(i => i.title);
  } catch (e) { console.error('[VISION]', e.message); }
  return [];
}

async function handlePhoto(msg) {
  await send('⏳ Fotoğrafa bakıyorum...');
  let buffer;
  try { buffer = await httpGetBuffer(await bot.getFileLink(msg.photo[msg.photo.length - 1].file_id)); }
  catch { await send('❌ Fotoğraf indirilemedi.'); return; }

  const items = await extractTasksFromPhoto(buffer, (msg.caption || '').trim());
  if (!items.length) { await send('Fotoğrafta görev bulamadım.'); return; }

  const added = [];
  for (const item of items.filter(i => parseTime(i.time))) added.push(addTask(item.title, parseTime(item.time)));
  const noTime = items.filter(i => !parseTime(i.time));
  if (noTime.length) {
    const plan = await generateDailyPlan(noTime.map(i => i.title).join(', '));
    for (const b of plan || []) {
      const t = parseTime(b.time);
      if (t && !slotTaken(t)) added.push(addTask(b.title, t));
    }
  }
  await send(added.length ? '✅ Ekledim:\n' + added.map(t => `${t.time} — ${t.title}`).join('\n') : 'Görev ekleyemedim.');
}

// ─── Telegram olayları ────────────────────────────────────────────────────────
const fromOwner = msg => String(msg.chat.id) === String(CHAT_ID);

bot.on('callback_query', async query => {
  bot.answerCallbackQuery(query.id).catch(() => {});
  if (!query.message || String(query.message.chat.id) !== String(CHAT_ID)) return;
  const data = query.data || '';
  lastMessageAt = Date.now(); unansweredPings = 0;

  if (data.startsWith('DONE:')) {
    const task = tasks.find(t => t.id === data.slice(5));
    if (task) {
      task.status = 'done'; pendingReschedule = null;
      db.updateTaskStatus(task.id, 'done');
      send(`✅ Güzel, ${task.title} tamam 🎉`);
    }
  } else if (data.startsWith('NOTDONE:')) {
    const task = tasks.find(t => t.id === data.slice(8));
    if (task) {
      pendingReschedule = { id: task.id, at: Date.now() };
      send('Sorun değil 😊 Ne zamana alalım?');
    }
  }
});

bot.on('photo', msg => {
  if (!fromOwner(msg)) return;
  lastMessageAt = Date.now(); unansweredPings = 0;
  enqueue(() => withTyping(() => handlePhoto(msg))).catch(() => {});
});

bot.on('voice', msg => {
  if (!fromOwner(msg)) return;
  enqueue(async () => {
    const text = await transcribeVoice(msg.voice.file_id).catch(() => null);
    if (!text) { await send('Ses mesajını çeviremedim 😕 (GROQ_API_KEY ayarlı mı?)'); return; }
    await send(`📝 "${text}"`);
    await handleUserText(text);
  }).catch(() => {});
});

const YES = /^(evet|e|yes|ok|tamam|ekle|ekleyin|ekleyiver|sil|onayla)$/;
const NO  = /^(hayır|hayir|h|no|vazgeç|vazgec|istemiyorum|iptal)$/;

bot.on('message', msg => {
  if (!fromOwner(msg) || msg.photo || msg.voice) return;
  const text = (msg.text || '').trim();
  if (!text) return;
  console.log(`[MSG] "${text.slice(0, 80)}"`);
  lastMessageAt = Date.now(); unansweredPings = 0;

  const lower = text.toLowerCase();

  // Akşam: bitmeyenleri yarına ekle onayı
  if (pendingAnalysisReschedule) {
    if (YES.test(lower)) {
      const list = pendingAnalysisReschedule;
      pendingAnalysisReschedule = null;
      const tomorrow = addDays(todayStr(), 1);
      Promise.all(list.map(t => db.syncTask({ id: newId(), title: t.title, time: t.time, status: 'pending' }, tomorrow)))
        .then(r => send(r.every(Boolean)
          ? `✅ ${list.length} iş yarına eklendi:\n${list.map(t => `• ${t.time} — ${t.title}`).join('\n')}`
          : '⚠️ Bazıları eklenemedi, tekrar dener misin?'));
      return;
    }
    if (NO.test(lower)) { pendingAnalysisReschedule = null; send('Tamam, eklemedim. İyi geceler 🌙'); return; }
    pendingAnalysisReschedule = null;
  }

  // Silme onayı
  if (pendingDeleteIds.length) {
    if (YES.test(lower)) {
      const removed = removeTasks(pendingDeleteIds);
      pendingDeleteIds = [];
      send(`🗑 Sildim:\n${removed.map(t => `• ${t.time} — ${t.title}`).join('\n')}`);
      return;
    }
    if (NO.test(lower)) { pendingDeleteIds = []; send('Tamam, dokunmadım 👍'); return; }
    pendingDeleteIds = [];
  }

  handleUserText(text);
});

// ─── Güvenlik ağları ──────────────────────────────────────────────────────────
process.on('unhandledRejection', r => console.error('[UNCAUGHT] unhandledRejection:', r));
process.on('uncaughtException',  e => console.error('[UNCAUGHT] uncaughtException:', e && e.stack || e));
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    console.log(`[SYS] ${sig} — kapanıyor.`);
    clearTimeout(_historyTimer);
    try { await db.saveConversationHistory(conversationHistory); } catch { /* yoksay */ }
    try { await bot.stopPolling(); } catch { /* yoksay */ }
    process.exit(0);
  });
}

// ─── Başlangıç ────────────────────────────────────────────────────────────────
async function start() {
  console.log('[SYS] Başlatılıyor…', `${todayStr()} ${nowHH()} ${TZ}`);

  await refreshMemory();
  await refreshTasksFromDb();
  await refreshRoutines();
  await refreshCalendar();

  const hist = await db.getConversationHistory();
  conversationHistory.push(...hist);
  trimHistory();
  console.log(`[SYS] ${tasks.length} görev, ${routines.length} rutin, ${mem.facts.length} hafıza maddesi, ${conversationHistory.length} mesaj geçmişi yüklendi.`);

  setInterval(tick, 20_000);
  tick();

  // İlk tanışma: hafıza ve geçmiş boşsa ve daha önce tanışılmadıysa
  const onboarded = mem.settings.onboarded === '1';
  if (!onboarded && !mem.facts.length && !conversationHistory.length) {
    await send(
`Selam ${USER()}! 👋 Ben ${ASSISTANT()}.

Görevlerini, planını ve hatırlatmalarını ben hallederim — ama bir yandan da seni tanımak, hayatında neler olduğunu bilmek istiyorum ki sadece bir liste okuyan biri olmayayım.

İstediğin yerden başla: ne iş yapıyorsun, günün genelde nasıl geçiyor, şu sıralar seni en çok ne meşgul ediyor? Detaya girmen gerekmiyor, kısa kısa anlat yeter 🙂`);
    db.putMemory('setting', 'onboarded', '1');
  }
  // Yeniden başlatmada artık "Merhaba" spam'i yok; sessizce devam eder.
}

start().catch(e => { console.error('[SYS] Başlatma hatası:', e); process.exit(1); });
