// Server-side voices (text-to-speech) and the fallback recogniser (speech-to-text).
import { lang } from './languages.js';

export class Speech {
  constructor({ tts = [], stt = null, log = console } = {}) { this.tts = tts; this.stt = [].concat(stt || []); this.log = log; this.voices = new Map(); this.stats = { ttsCalls: 0, ttsChars: 0, sttCalls: 0 }; this.problems = []; }

  async init() {
    const ok = [];
    for (const p of this.tts) {
      try { const n = await p.init(); this.log.info(`[speech] ${p.name} voices: ${n}`); ok.push(p); }
      catch (err) { this.problems.push({ name: p.name, reason: err.message.replace(/key=[^&\s"]+/g, 'key=…').slice(0, 300) }); this.log.warn(`[speech] ${p.name} voices switched off: ${err.message}`); }
    }
    this.tts = ok;
  }

  /** Engine and voice for a language, or null when no server voice exists (the browser's own voice is tried instead). */
  voiceFor(langId) {
    if (this.voices.has(langId)) return this.voices.get(langId);
    const l = lang(langId); let found = null;
    if (l) for (const p of this.tts) { const v = p.voiceFor(l); if (v) { found = { provider: p, voice: v }; break; } }
    this.voices.set(langId, found);
    return found;
  }
  hasVoice(langId) { return !!this.voiceFor(langId); }

  async synthesize(text, langId) {
    const v = this.voiceFor(langId);
    if (!v) throw new Error(`no server voice for ${langId}`);
    this.stats.ttsCalls++; this.stats.ttsChars += text.length;
    return v.provider.synthesize(text, v.voice);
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
