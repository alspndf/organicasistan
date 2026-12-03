'use strict';
// Test taklidi: kural tabanlı "model". Ayrıca gerçek API'nin mesaj dizisi kurallarını DOĞRULAR (400 verir).
const fs = require('fs');
const log = o => fs.appendFileSync(process.env.TEST_OUT, JSON.stringify(o) + '\n');

function validate(messages) {
  if (!messages.length) return 'messages boş';
  if (messages[0].role !== 'user') return 'ilk mesaj user değil';
  if (Array.isArray(messages[0].content) && messages[0].content.some(b => b.type === 'tool_result')) return 'ilk mesaj tool_result';
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const uses = m.role === 'assistant' && Array.isArray(m.content) ? m.content.filter(b => b.type === 'tool_use').map(b => b.id) : [];
    if (uses.length) {
      const n = messages[i + 1];
      const got = n && Array.isArray(n.content) ? n.content.filter(b => b.type === 'tool_result').map(b => b.tool_use_id) : [];
      if (!uses.every(u => got.includes(u))) return `tool_use ${uses} için tool_result yok`;
    }
    if (m.role === 'user' && Array.isArray(m.content) && m.content.some(b => b.type === 'tool_result')) {
      const p = messages[i - 1];
      if (!p || !Array.isArray(p.content) || !p.content.some(b => b.type === 'tool_use')) return 'sahipsiz tool_result';
    }
  }
  if (messages[messages.length - 1].role !== 'user') return 'son mesaj user değil';
  return null;
}

let n = 0;
class Anthropic {
  constructor() {
    this.messages = {
      create: async params => {
        const sysText = (Array.isArray(params.system) ? params.system.map(s => s.text).join('\n') : params.system) || '';
        const err = validate(params.messages);
        log({ t: 'llm', model: params.model, invalid: err, system_has_facts: sysText.includes('hakkında bildiklerin'), system_len: sysText.length });
        if (err) { const e = new Error('400 invalid_request_error: ' + err); throw e; }

        const last = params.messages[params.messages.length - 1];
        if (Array.isArray(last.content) && last.content.some(b => b.type === 'tool_result')) {
          return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Tamam, halloldu ✅' }] };
        }
        const text = typeof last.content === 'string' ? last.content : '';
        if (sysText.includes('Şimdiki görevin')) return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'PROAKTIF: günaydın!' }] };
        let m;
        if ((m = text.match(/(\d{1,2}:\d{2}).*ekle/))) return tool('add_task', { time: m[1], title: 'spor' });
        if (text.startsWith('hatırla')) return tool('remember', { key: 'ablam', text: 'Ablam Ayşe İzmir\'de yaşıyor', category: 'kişi' });
        if (text.startsWith('unut')) return tool('forget', { query: 'ablam' });
        if (text.startsWith('sil')) return tool('delete_tasks', { identifiers: 'all', confirmed: true });
        if (text.startsWith('uzun')) return { stop_reason: 'max_tokens', content: [{ type: 'text', text: 'kesildi...' }, { type: 'tool_use', id: 'tu_trunc', name: 'add_task', input: {} }] };
        return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sohbet cevabı: ' + text.slice(0, 20) }] };
      },
    };
  }
}
function tool(name, input) { return { stop_reason: 'tool_use', content: [{ type: 'text', text: '' }, { type: 'tool_use', id: 'tu_' + (++n), name, input }] }; }
module.exports = Anthropic;
module.exports.default = Anthropic;
