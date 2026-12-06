// Server-side voices (text-to-speech) and the fallback recogniser (speech-to-text).
import { lang } from './languages.js';
import { isQuota, quotaRest } from './translate.js';

export class Speech {
  constructor({ tts = [], stt = null, log = console } = {}) { this.tts = tts; this.stt = [].concat(stt || []); this.log = log; this.voices = new Map(); this.stats = { ttsCalls: 0, ttsChars: 0, ttsErrors: 0, sttCalls: 0 }; this.health = new Map(); this.limited = new Set(); this.onLimit = null; this.problems = []; }

  async init() {
    const ok = [];
    for (const p of this.tts) {
      try { const n = await p.init(); this.log.info(`[speech] ${p.name} voices: ${n}`); ok.push(p); }
      catch (err) { this.problems.push({ name: p.name, reason: err.message.replace(/key=[^&\s"]+/g, 'key=…').slice(0, 300) }); this.log.warn(`[speech] ${p.name} voices switched off: ${err.message}`); }
    }
    this.tts = ok;
  }

  #h(p) { if (!this.health.has(p.name)) this.health.set(p.name, { fails: 0, until: 0 }); return this.health.get(p.name); }
  /** Every engine that has a voice for a language, in order of preference. */
  voicesFor(langId) {
    if (this.voices.has(langId)) return this.voices.get(langId);
    const l = lang(langId), found = [];
    if (l) for (const p of this.tts) { const v = p.voiceFor(l); if (v) found.push({ provider: p, voice: v }); }
    this.voices.set(langId, found);
    return found;
  }
  /** Engine and voice for a language, or null when no server voice exists (the browser's own voice is tried instead). */
  voiceFor(langId) { return this.voicesFor(langId)[0] || null; }
  /** A server voice exists for this language (whether or not it is resting at the moment). */
  hasVoice(langId) { return this.voicesFor(langId).length > 0; }
  /** A server voice for this language can be used right now. While its engine rests after a refusal, phones are told to use their own voice. */
  voiceUp(langId, now = Date.now()) { return this.voicesFor(langId).some((v) => this.#h(v.provider).until <= now); }

  async synthesize(text, langId) {
    const all = this.voicesFor(langId);
    if (!all.length) throw new Error(`no server voice for ${langId}`);
    let last;
    for (const v of all) {
      const h = this.#h(v.provider);
      if (h.until > Date.now()) continue;
      this.stats.ttsCalls++; this.stats.ttsChars += text.length;
      try {
        const audio = await v.provider.synthesize(text, v.voice);
        h.fails = 0; h.hits = 0; if (this.limited.delete(v.provider.name)) this.onLimit?.(v.provider.name, false);
        return audio;
      } catch (err) {
        last = err; this.stats.ttsErrors++;
        if (isQuota(err)) { quotaRest(h); if (!this.limited.has(v.provider.name)) { this.limited.add(v.provider.name); this.onLimit?.(v.provider.name, true); } }
        else if (++h.fails >= 3) { h.until = Date.now() + 60000; h.fails = 0; }
        this.log.warn(`[speech] ${v.provider.name} could not voice ${langId}: ${err.message}`);
      }
    }
    throw last || new Error(`the server voice for ${langId} is resting`);
  }

  get canRecognize() { return [].concat(this.stt || []).length > 0; }
  async recognize(audio, mime, langId, locale) {
    if (!this.stt) throw new Error('server speech recognition is not set up');
    const l = lang(langId); if (!l) throw new Error('unknown language');
    this.stats.sttCalls++;
    // stt may be one recogniser or several: the next is tried when one fails
    let last;
    for (const r of [].concat(this.stt)) { try { return await r.recognize(audio, mime, l, locale); } catch (err) { last = err; this.log.warn(`[speech] ${r.name} could not recognise a clip: ${err.message}`); } }
    throw last;
  }
}
