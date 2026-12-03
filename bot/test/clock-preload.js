'use strict';
// Test saati: TEST_CLOCK dosyasındaki epoch(ms) değerini "şimdi" yapar (yoksa gerçek saat).
const fs = require('fs');
const RealDate = Date;
const nowMs = () => { try { const v = fs.readFileSync(process.env.TEST_CLOCK, 'utf8').trim(); if (v) return Number(v); } catch { /* gerçek saat */ } return RealDate.now(); };
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(nowMs()); else super(...a); }
  static now() { return nowMs(); }
}
global.Date = FakeDate;

// Test taklitlerini gerçek paketlerin ÖNÜNE koy (bot/node_modules NODE_PATH'ten önce çözülür).
if (process.env.TEST_STUBS) {
  const Module = require('module');
  const path = require('path');
  const orig = Module._resolveFilename;
  const STUBBED = new Set(['node-telegram-bot-api', 'node-cron', '@anthropic-ai/sdk']);
  Module._resolveFilename = function (request, ...rest) {
    if (STUBBED.has(request)) return orig.call(this, path.join(process.env.TEST_STUBS, request), ...rest);
    return orig.call(this, request, ...rest);
  };
}
