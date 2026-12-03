/**
 * Cron yardımcıları — tek kaynak: lib/bot-auth.ts (CRON_SECRET tanımlı değilse istekler reddedilir).
 * Zamanlama cron-runner.mjs ile yapılır.
 */
export { isCronAuthorized } from './bot-auth'
