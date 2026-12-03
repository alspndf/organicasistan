'use strict';
// Test taklidi: gelen/giden Telegram trafiğini dosyalar üzerinden köprüler.
const fs = require('fs');
const { EventEmitter } = require('events');
const OUT = process.env.TEST_OUT, IN = process.env.TEST_IN;
const log = o => fs.appendFileSync(OUT, JSON.stringify(o) + '\n');

class FakeBot extends EventEmitter {
  constructor() {
    super();
    let seen = 0;
    setInterval(() => {
      let lines = [];
      try { lines = fs.readFileSync(IN, 'utf8').split('\n').filter(Boolean); } catch { return; }
      while (seen < lines.length) {
        const ev = JSON.parse(lines[seen++]);
        if (ev.kind === 'text')     this.emit('message', { chat: { id: Number(process.env.TELEGRAM_CHAT_ID) }, text: ev.text });
        if (ev.kind === 'callback') this.emit('callback_query', { id: 'cb' + seen, data: ev.data, message: { chat: { id: Number(process.env.TELEGRAM_CHAT_ID) } } });
      }
    }, 100);
  }
  async sendMessage(chat, text, opts) { log({ t: 'send', text, buttons: !!(opts && opts.reply_markup) }); return {}; }
  async sendChatAction() { return true; }
  async answerCallbackQuery() { return true; }
  async getFileLink() { return ''; }
  async stopPolling() { return true; }
}
module.exports = FakeBot;
