// Translation router: picks an engine per language pair, caches results, and falls back when an engine fails.
import { lang } from './languages.js';

export class Translator {
  constructor(providers, { cacheSize = 5000, log = console } = {}) {
    this.providers = providers; this.cache = new Map(); this.cacheSize = cacheSize; this.inflight = new Map();
    this.log = log; this.health = new Map(providers.map((p) => [p.name, { fails: 0, until: 0, status: 'ready' }]));
    this.stats = { calls: 0, cached: 0, chars: 0, errors: 0 };
  }

  /** Lets each engine load its own language list. An engine whose key is rejected is switched off, not retried per message. */
  async init(onLanguages) {
    await Promise.all(this.providers.map(async (p) => {
      try { const r = await p.init(); if (onLanguages) onLanguages(p.name, r); this.log.info(`[translate] ${p.name} ready`); }
      catch (err) {
        const fatal = /HTTP 40[0134]/.test(err.message);
        this.health.get(p.name).status = fatal ? `off: ${err.message}` : 'ready (language list not loaded)';
        this.log.warn(`[translate] ${p.name} ${fatal ? 'switched off' : 'language list unavailable'}: ${err.message}`);
      }
    }));
    this.providers = this.providers.filter((p) => !this.health.get(p.name).status.startsWith('off'));
  }

  chain(src, tgt) {
    const now = Date.now();
    return this.providers.filter((p) => p.supports(src) && p.supports(tgt) && this.health.get(p.name).until <= now);
  }
  /** True if at least one engine can take this pair right now. */
  can(srcId, tgtId) { const s = lang(srcId), t = lang(tgtId); return !!(s && t && this.chain(s, t).length); }

  async translate(text, srcId, tgtId) {
    if (srcId === tgtId) return { text, provider: 'none' };
    const key = `${srcId}|${tgtId}|${text}`;
    const hit = this.cache.get(key);
    if (hit) { this.stats.cached++; this.cache.delete(key); this.cache.set(key, hit); return hit; }
    if (this.inflight.has(key)) return this.inflight.get(key);
    const job = this.#run(text, srcId, tgtId).then((r) => {
      this.cache.set(key, r);
      if (this.cache.size > this.cacheSize) this.cache.delete(this.cache.keys().next().value);
      return r;
    }).finally(() => this.inflight.delete(key));
    this.inflight.set(key, job);
    return job;
  }

  async #run(text, srcId, tgtId) {
    const src = lang(srcId), tgt = lang(tgtId);
    if (!src || !tgt) throw new Error(`unknown language ${src ? tgtId : srcId}`);
    const chain = this.chain(src, tgt);
    if (!chain.length) throw new Error(`no translation engine available for ${srcId} → ${tgtId}`);
    let last;
    for (const p of chain) {
      const h = this.health.get(p.name);
      try {
        this.stats.calls++; this.stats.chars += text.length;
        const out = await p.translate(text, src, tgt);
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

  status() { return this.providers.map((p) => ({ name: p.name, status: this.health.get(p.name).status })); }
}
