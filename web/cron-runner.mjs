/**
 * Cron runner — run this alongside `next start` for scheduled jobs.
 * Usage: node cron-runner.mjs
 *
 * Requires: npm install node-cron (already in web/node_modules)
 */

import cron from 'node-cron'

const BASE_URL = process.env.NEXTAUTH_URL || 'http://localhost:3000'
const SECRET = process.env.CRON_SECRET || ''
const HEADERS = { 'Content-Type': 'application/json', 'x-cron-secret': SECRET }

const call = (path) =>
  fetch(`${BASE_URL}${path}`, { method: 'POST', headers: HEADERS })
    .then((r) => r.json())
    .then((d) => console.log(`[CRON] ${path}`, d))
    .catch((e) => console.error(`[CRON] ${path} error:`, e.message))

// NOT: 09:00 "günün planı" mesajı artık Telegram botunun sabah mesajıdır (kişiselleştirilmiş, ayarlardan saati değişir).
// Burada ayrıca göndermek aynı saatte çift mesaj üretiyordu; /api/cron/daily-plan endpoint'i el ile çağrılabilir durumda kalır.

// Every minute — fire pending reminders
cron.schedule('* * * * *', () => call('/api/cron/reminders'))

// Every hour — email check for configured users
cron.schedule('0 * * * *', () => call('/api/cron/email-check'))

if (!SECRET) console.warn('[CRON] ⚠️ CRON_SECRET tanımlı değil — endpoint\'ler istekleri reddedecek. Ortam değişkenini ayarla.')
console.log('[CRON] Runner started. Jobs: reminders(1min), email-check(hourly)')
