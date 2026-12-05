// MyMemory: keyless public translation service. Small daily allowance and uneven quality,
// so it is only the last-resort engine for first tests before any key is added.
import { call } from './http.js';

/** Splits text into pieces under the service's 500-byte limit, at sentence or word boundaries. */
export function chunk(text, max = 450) {
  const out = []; let cur = '';
  for (const part of text.split(/(?<=[.!?।॥。！？])\s+|\n+/)) {
    for (const word of (Buffer.byteLength(part) > max ? part.split(/\s+/) : [part])) {
      const next = cur ? `${cur} ${word}` : word;
      if (Buffer.byteLength(next) > max && cur) { out.push(cur); cur = word; } else cur = next;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function mymemoryTranslate({ email = '', fetchImpl = fetch, timeout }) {
  const code = (l) => l.g === 'iw' ? 'he' : (l.id === 'fil' ? 'tl' : l.id);
  return {
    name: 'mymemory', mixed: 'no',
    async init() { return 0; },
    supports: (l) => !l.extra,
    async translate(text, src, tgt) {
      const parts = [];
      for (const piece of chunk(text)) {
        const q = new URLSearchParams({ q: piece, langpair: `${code(src)}|${code(tgt)}` });
        if (email) q.set('de', email);
        const j = await call(fetchImpl, `https://api.mymemory.translated.net/get?${q}`, { timeout });
        if (+j.responseStatus !== 200 || !j.responseData) throw new Error(`MyMemory: ${j.responseDetails || j.responseStatus}`);
        if (/^MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID (SOURCE|TARGET) LANGUAGE/i.test(j.responseData.translatedText || '')) throw new Error('MyMemory: daily free allowance used up or language not supported');
        parts.push(j.responseData.translatedText);
      }
      return parts.join(' ');
    },
  };
}
