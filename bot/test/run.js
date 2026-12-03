'use strict';
/**
 * Uçtan uca bot testi (gerçek Telegram / Claude / web gerekmez):  node test/run.js
 * Sahte web API + sahte Telegram + kural tabanlı sahte model + kontrollü saat ile botu gerçekten çalıştırır.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { sanitizeMessages } = require('../lib/history');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-test-'));
const OUT = path.join(tmp, 'out.jsonl'), IN = path.join(tmp, 'in.jsonl'), CLOCK = path.join(tmp, 'clock');
fs.writeFileSync(OUT, ''); fs.writeFileSync(IN, '');
const setClock = iso => fs.writeFileSync(CLOCK, String(new Date(iso).getTime()));
const sendIn = o => fs.appendFileSync(IN, JSON.stringify(o) + '\n');
const readOut = () => fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const sleep = ms => new Promise(r => setTimeout(r, ms));

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? '  ✓' : '  ✗ FAIL'} ${name}${!cond && extra ? '  → ' + extra : ''}`); };
async function waitFor(fn, ms = 30000, step = 200) { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(step); } return null; }

// ── 1) Birim: geçmiş temizleyici ─────────────────────────────────────────────
console.log('\n[1] Geçmiş temizleyici (eski sürümün "sürekli hata" kaynağı)');
{
  const tu = { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'x', input: {} }] };
  const tr = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] };
  const u = t => ({ role: 'user', content: t }), a = t => ({ role: 'assistant', content: [{ type: 'text', text: t }] });
  ok(sanitizeMessages([tr, a('x'), u('merhaba')]).length === 1, 'baştaki sahipsiz tool_result + assistant atılır');
  ok(sanitizeMessages([u('1'), tu, tr, a('s'), u('2')]).length === 5, 'sağlam çift korunur');
  ok(sanitizeMessages([u('1'), tu, u('2')]).length === 1, 'cevapsız tool_use kesilir');
  ok(sanitizeMessages([a('proaktif'), u('selam')]).length === 1, 'baştaki assistant (proaktif mesaj) atılır');
}

// ── 2) Sahte web API ─────────────────────────────────────────────────────────
const SECRET = 'test-secret', USER = 'u1';
const db = {
  tasks: new Map(),             // id → {id,title,time,date,status}
  memory: new Map(),            // `${type}|${key}` → value
  history: [], routines: [],
};
db.tasks.set('x1', { id: 'x1', title: 'yarının işi', time: '09:30', date: '2026-12-04', status: 'pending' });
db.tasks.set('x2', { id: 'x2', title: 'gece yarısı sonrası', time: '00:31', date: '2026-12-04', status: 'pending' });

function memoryPayload() {
  const out = { names: { assistantName: 'Yeliz', userName: 'Alp' }, persona: {}, settings: {}, facts: [], weekly: {}, schedules: [] };
  for (const [k, v] of db.memory) {
    const [type, key] = k.split('|');
    if (type === 'persona') out.persona[key] = v;
    else if (type === 'setting') out.settings[key] = v;
    else if (type === 'fact') { const f = JSON.parse(v); out.facts.push({ key, text: f.t, category: f.c, at: f.at }); }
  }
  return out;
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.headers['x-bot-secret'] !== SECRET) return send(401, { error: 'Unauthorized' });
    if (req.headers['x-bot-user-id'] !== USER) return send(400, { error: 'user' });
    const j = body ? JSON.parse(body) : null;
    const p = url.pathname;
    if (p === '/api/bot/tasks') {
      if (req.method === 'GET') return send(200, [...db.tasks.values()].filter(t => t.date === url.searchParams.get('date')).map(({ id, title, time, status }) => ({ id, title, time, status })));
      if (req.method === 'POST') { db.tasks.set(j.id, { id: j.id, title: j.title, time: j.time, date: j.date, status: j.status || 'pending' }); return send(200, { ok: true }); }
      if (req.method === 'PATCH') { const t = db.tasks.get(j.id); if (t) t.status = j.status; return send(200, { ok: true }); }
      if (req.method === 'DELETE') { db.tasks.delete(url.searchParams.get('id')); return send(200, { ok: true }); }
    }
    if (p === '/api/bot/memory') {
      if (req.method === 'GET') return send(200, memoryPayload());
      if (req.method === 'PUT') { db.memory.set(`${j.type}|${j.key}`, j.value); return send(200, { ok: true }); }
      if (req.method === 'DELETE') { db.memory.delete(`${url.searchParams.get('type')}|${url.searchParams.get('key')}`); return send(200, { ok: true }); }
    }
    if (p === '/api/bot/history') {
      if (req.method === 'GET') return send(200, db.history);
      if (req.method === 'PUT') { db.history = j; return send(200, { ok: true }); }
    }
    if (p === '/api/bot/routines') return send(200, db.routines);
    if (p === '/api/bot/calendar') return send(200, []);
    send(404, { error: 'nf' });
  });
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const port = server.address().port;

  // ── 3) Bot süreci ──────────────────────────────────────────────────────────
  setClock('2026-12-03T20:58:00+03:00');
  const child = spawn(process.execPath, ['-r', path.join(__dirname, 'clock-preload.js'), path.join(__dirname, '..', 'index.js')], {
    env: {
      ...process.env,
      TEST_STUBS: path.join(__dirname, 'stubs'),
      TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '111', ANTHROPIC_API_KEY: 'k',
      BOT_SECRET: SECRET, WEB_USER_ID: USER, WEB_APP_URL: `http://127.0.0.1:${port}`,
      TEST_OUT: OUT, TEST_IN: IN, TEST_CLOCK: CLOCK, BOT_TIMEZONE: 'Europe/Istanbul',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);

  await sleep(2500);
  if (process.env.DEBUG_BOT) console.log('--- bot log (başlangıç) ---\n' + logs + '\n--- out ---\n' + fs.readFileSync(OUT,'utf8'));
  console.log('\n[2] Açılış / ilk tanışma');
  const onboard = await waitFor(() => readOut().find(o => o.t === 'send' && o.text.includes('Ben Yeliz')));
  ok(!!onboard, 'hafıza ve geçmiş boşken tanışma mesajı gelir');
  ok(db.memory.get('setting|onboarded') === '1', 'tanışma bir kez işaretlenir (yeniden başlatmada tekrarlanmaz)');

  console.log('\n[3] Görev ekleme (araç döngüsü, benzersiz id, doğru tarih)');
  sendIn({ kind: 'text', text: 'saat 21:00 spor ekle' });
  await waitFor(() => readOut().find(o => o.t === 'send' && o.text.includes('Tamam, halloldu')));
  const todays = [...db.tasks.values()].filter(t => t.date === '2026-12-03');
  ok(todays.length === 1 && todays[0].time === '21:00', 'görev DB\'ye bugünün tarihiyle yazıldı');
  ok(todays[0] && /^b[0-9a-z]+$/.test(todays[0].id), 'id benzersiz (eski "t1,t2…" sayacı değil)', todays[0] && todays[0].id);
  ok(!readOut().some(o => o.t === 'llm' && o.invalid), 'API\'ye giden mesaj dizisi geçerli');

  console.log('\n[4] Saati gelince tetikleme');
  setClock('2026-12-03T21:00:10+03:00');
  const fired = await waitFor(() => readOut().find(o => o.t === 'send' && o.buttons && o.text.includes('spor')), 30000);
  ok(!!fired, 'görev saatinde butonlu mesaj geldi');
  sendIn({ kind: 'callback', data: 'DONE:' + todays[0].id });
  await waitFor(() => db.tasks.get(todays[0].id).status === 'done', 5000);
  ok(db.tasks.get(todays[0].id).status === 'done', '"Yaptım" butonu DB\'ye yansıdı');

  console.log('\n[5] Hafıza: remember / forget');
  sendIn({ kind: 'text', text: 'hatırla ablamı' });
  await waitFor(() => db.memory.has('fact|ablam'), 8000);
  ok(db.memory.has('fact|ablam'), 'remember → veritabanına kalıcı yazıldı');
  sendIn({ kind: 'text', text: 'merhaba nasılsın' });
  await waitFor(() => readOut().some(o => o.t === 'llm' && o.system_has_facts), 8000);
  ok(readOut().some(o => o.t === 'llm' && o.system_has_facts), 'kaydedilen bilgi sonraki sistem prompt\'unda var');
  sendIn({ kind: 'text', text: 'unut ablamı' });
  await waitFor(() => !db.memory.has('fact|ablam'), 8000);
  ok(!db.memory.has('fact|ablam'), 'forget → veritabanından silindi');

  console.log('\n[6] Dayanıklılık');
  sendIn({ kind: 'text', text: 'uzun bir şey' });   // sahte model max_tokens + yarım tool_use döndürür
  await sleep(1500);
  sendIn({ kind: 'text', text: 'peki ya şimdi?' });
  const after = await waitFor(() => readOut().find(o => o.t === 'send' && o.text.startsWith('Sohbet cevabı: peki')), 8000);
  ok(!!after, 'yarım kalan tool_use geçmişi bozmadı, sonraki mesaja cevap verildi');
  ok(!readOut().some(o => o.t === 'llm' && o.invalid), 'hiçbir istekte geçersiz mesaj dizisi yok');

  console.log('\n[7] Gün değişimi (yarın görevleri) ve sessiz saatler');
  const beforeCount = readOut().filter(o => o.t === 'send').length;
  setClock('2026-12-04T00:29:30+03:00');
  await sleep(23000);                                // 1 tick bekle: gün değişimi → yarının görevleri yüklenir
  setClock('2026-12-04T00:31:10+03:00');
  const night = await waitFor(() => readOut().find(o => o.t === 'send' && o.buttons && o.text.includes('gece yarısı sonrası')), 30000);
  ok(!!night, 'ertesi güne eklenmiş görev, yeniden başlatmadan tetiklendi');
  ok(!readOut().slice(beforeCount).some(o => o.t === 'send' && o.text.includes('PROAKTIF')), 'sessiz saatte (00:30) kendiliğinden mesaj YOK');

  console.log('\n[8] Sabah mesajı');
  setClock('2026-12-04T09:00:30+03:00');
  const morning = await waitFor(() => readOut().find(o => o.t === 'send' && o.text.includes('PROAKTIF')), 30000);
  ok(!!morning, '09:00\'da kişiselleştirilmiş sabah mesajı geldi');
  await sleep(23000);
  ok(readOut().filter(o => o.t === 'send' && o.text.includes('PROAKTIF')).length === 1, 'aynı gün ikinci kez gelmedi');

  console.log('\n[9] Kapanış');
  child.kill('SIGTERM');
  await waitFor(() => child.exitCode !== null, 5000);
  ok(db.history.length > 0 && db.history[0].role === 'user', 'kapanırken geçmiş kaydedildi ve user ile başlıyor');
  ok(!/UNCAUGHT|TypeError|ReferenceError/.test(logs), 'süreçte yakalanmamış hata yok', (logs.match(/UNCAUGHT.*|TypeError.*|ReferenceError.*/) || [])[0]);

  server.close();
  console.log(`\n${pass} geçti, ${fail} kaldı.`);
  if (fail) console.log('\n--- bot logu ---\n' + logs.slice(-3000));
  process.exit(fail ? 1 : 0);
})();
