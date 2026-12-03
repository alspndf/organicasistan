'use strict';

const isToolResultMsg = m => m.role === 'user' && Array.isArray(m.content) && m.content.some(b => b.type === 'tool_result');
const toolUseIds      = m => (Array.isArray(m.content) ? m.content.filter(b => b.type === 'tool_use').map(b => b.id) : []);

/**
 * Claude API için geçerli bir mesaj dizisi üretir:
 *  - ilk mesaj kullanıcıdan (ve tool_result olmayan) olmalı
 *  - her tool_use'un hemen ardından eksiksiz tool_result gelmeli
 * Eski sürümde geçmişi sayıyla kesmek bu çiftleri bozuyor, API 400 dönüyor ve bot sürekli "hata oluştu" diyordu.
 */
function sanitizeMessages(msgs) {
  const out = [];
  let i = 0;
  while (i < msgs.length && !(msgs[i].role === 'user' && !isToolResultMsg(msgs[i]))) i++;
  for (; i < msgs.length; i++) {
    const m = msgs[i];
    const ids = m.role === 'assistant' ? toolUseIds(m) : [];
    if (ids.length) {
      const next = msgs[i + 1];
      const have = next && isToolResultMsg(next)
        ? new Set(next.content.filter(b => b.type === 'tool_result').map(b => b.tool_use_id))
        : null;
      if (!have || !ids.every(id => have.has(id))) break;   // bozuk çift: buradan sonrasını at
      out.push(m, next);
      i++;
      continue;
    }
    if (isToolResultMsg(m)) continue;                        // sahipsiz tool_result
    out.push(m);
  }
  return out;
}

/** API'ye geri gönderirken sadece gerekli alanları tut. */
function normalizeBlocks(content) {
  return content.map(b => {
    if (b.type === 'text')     return { type: 'text', text: b.text };
    if (b.type === 'tool_use') return { type: 'tool_use', id: b.id, name: b.name, input: b.input };
    return b;
  });
}

module.exports = { sanitizeMessages, normalizeBlocks, isToolResultMsg, toolUseIds };
