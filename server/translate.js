// Translation router: picks an engine per language pair, caches results, and falls back when an engine fails.
import { lang } from './languages.js';

const LATIN = /[A-Za-z\u00C0-\u024F]/g, LETTER = /\p{L}/gu;
const latinShare = (t) => { const all = (String(t).match(LETTER) || []).length; return all ? (String(t).match(LATIN) || []).length / all : 0; };
/**
 * People often do not speak purely the language they chose: Hinglish, Kanglish, Tanglish, English words in a Hindi
 * sentence, Hindi typed in Latin letters, or simply English from someone who picked Kannada.
 * This spots it from the letters: a good share of the text is in a different script from the chosen language's own.
 */
export function looksMixed(text, src) {
  if (!src || String(text).length < 3) return false;
  const share = latinShare(text), ownLatin = latinShare(src.native || src.name || '') > 0.5;
  return ownLatin ? share < 0.75 : share > 0.25;
}

export class Translator {
  constructor(providers, { cacheSize = 5000, log = console } = {}) {
    this.providers = providers; this.cache = new Map(); this.cacheSize = cacheSize; this.inflight = new Map();
    this.log = log; this.health = new Map(providers.map((p) => [p.name, { fails: 0, until: 0, status: 'ready' }]));
    this.stats = { calls: 0, cached: 0, chars: 0, errors: 0 };
    this.problems = []; // engines that have a key but could not be used, with the reason
  }

  /** Lets each engine load its own language list. An engine whose key is rejected is switched off, not retried per message. */
  async init(onLanguages) {
    await Promise.all(this.providers.map(async (p) => {
      try { const r = await p.init(); if (onLanguages) onLanguages(p.name, r); this.log.info(`[translate] ${p.name} ready`); }
      catch (err) {
        const fatal = /HTTP 40[0134]/.test(err.message);
        this.health.get(p.name).status = fatal ? `off: ${err.message}` : 'ready (language list not loaded)';
        if (fatal) this.problems.push({ name: p.name, reason: err.message.replace(/key=[^&\s"]+/g, 'key=…').slice(0, 300) });
        this.log.warn(`[translate] ${p.name} ${fatal ? 'switched off' : 'language list unavailable'}: ${err.message}`);
      }
    }));
    this.providers = this.providers.filter((p) => !this.health.get(p.name).status.startsWith('off'));
  }

  /** Engines for a pair, in order. Mixed-language text goes first to an engine that understands it as a whole (Gemini), and skips engines that need one pure language. */
  chain(src, tgt, mixed = false) {
    const now = Date.now();
    const list = this.providers.filter((p) => p.supports(src) && p.supports(tgt) && this.health.get(p.name).until <= now);
    if (!mixed) return list;
    const rank = (p) => (p.mixed === 'good' ? 0 : p.mixed === 'no' ? 2 : 1);
    return list.slice().sort((a, b) => rank(a) - rank(b));
  }
  /** True if at least one engine can take this pair right now. */
  can(srcId, tgtId) { const s = lang(srcId), t = lang(tgtId); return !!(s && t && this.chain(s, t).length); }

  async translate(text, srcId, tgtId) {
    if (srcId === tgtId) return { text, provider: 'none' };
    const key = `${srcId}|${tgtId}|${text}`;
    const hit = this.cache.get(key);
    if (hit) { this.stats.cached++; this.cache.delete(key); this.cache.set(key, hit); return hit; }
    if (this.inflight.has(key)) return this.inflight.get(key);
    return this.#track(key, this.#run(text, srcId, tgtId));
  }

  #track(key, job) {
    const tracked = job.then((r) => {
      this.cache.set(key, r);
      if (this.cache.size > this.cacheSize) this.cache.delete(this.cache.keys().next().value);
      return r;
    }).finally(() => this.inflight.delete(key));
    this.inflight.set(key, tracked);
    return tracked;
  }

  /**
   * One phrase into several languages. Returns a Map of language -> promise, so each language is delivered
   * as soon as it is ready. Engines that can do many languages in one request (Gemini) get a single call.
   */
  translateMany(text, srcId, tgtIds) {
    const out = new Map(), groups = new Map(), src = lang(srcId);
    for (const t of new Set(tgtIds)) {
      const key = `${srcId}|${t}|${text}`, tgt = lang(t);
      if (t === srcId || this.cache.has(key) || this.inflight.has(key) || !src || !tgt) { out.set(t, this.translate(text, srcId, t)); continue; }
      const first = this.chain(src, tgt, looksMixed(text, src))[0];
      if (first && first.translateMany) { if (!groups.has(first)) groups.set(first, []); groups.get(first).push(t); } else out.set(t, this.translate(text, srcId, t));
    }
    for (const [p, list] of groups) {
      if (list.length === 1) { out.set(list[0], this.translate(text, srcId, list[0])); continue; }
      const h = this.health.get(p.name);
      this.stats.calls++; this.stats.chars += text.length * list.length;
      const batch = p.translateMany(text, src, list.map(lang)).then((res) => { h.fails = 0; return res || {}; }, (err) => {
        this.stats.errors++; h.fails++; if (h.fails >= 3) { h.until = Date.now() + 60000; h.fails = 0; }
        this.log.warn(`[translate] ${p.name} ${srcId}→${list.join(',')} failed: ${err.message}`); return {};
      });
      for (const t of list) {
        // a language missing from the batch reply is retried on its own, through the usual chain of engines
        out.set(t, this.#track(`${srcId}|${t}|${text}`, batch.then((res) => {
          const v = res[t]; if (typeof v === 'string' && v.trim()) return { text: v.trim(), provider: p.name };
          return this.#run(text, srcId, t);
        })));
      }
    }
    return out;
  }

  async #run(text, srcId, tgtId) {
    const src = lang(srcId), tgt = lang(tgtId);
    if (!src || !tgt) throw new Error(`unknown language ${src ? tgtId : srcId}`);
    const mixed = looksMixed(text, src), chain = this.chain(src, tgt, mixed);
    if (!chain.length) throw new Error(`no translation engine available for ${srcId} → ${tgtId}`);
    let last;
    for (const p of chain) {
      const h = this.health.get(p.name);
      try {
        this.stats.calls++; this.stats.chars += text.length;
        const out = await p.translate(text, src, tgt, { mixed });
        if (typeof out !== 'string' || !out.trim()) throw new Error('empty result');
        h.fails = 0;
        return { text: out.trim(), provider: p.name };
      } catch (err) {
        last = err; this.stats.errors++; h.fails++;
        if (h.fails >= 3) { h.until = Date.now() + 60000; h.fails = 0; } // rest a failing engine for a minute
        this.log.warn(`[translate] ${p.name} ${srcId}→${tgtId} failed: ${err.message}`);
      }
    }
    throw last;
  }

  status() { return this.providers.map((p) => ({ name: p.name, status: this.health.get(p.name).status, model: p.model || undefined })); }
}
