// Microphone in (speech to text) and translated voice out (text to speech), in the browser.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const UA = navigator.userAgent;
export const isAndroid = /Android/i.test(UA);
export const isIOS = /iPad|iPhone|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPads say they are Macs
const AudioCtx = window.AudioContext || window.webkitAudioContext;

/**
 * Mic: turns speech into phrases.
 *  - "native": the browser's own recogniser (Chrome, Edge, Safari). Live partial words, no server cost.
 *  - "clips":  records short clips, cut at pauses, and sends each to the server recogniser (needs a Google or Gemini key).
 *               Used where the browser has no recogniser (iPhone browsers other than Safari, Firefox, in-app browsers),
 *               and as the way out when the browser's recogniser refuses the language or is switched off on the phone.
 */
export class Mic {
  constructor({ onInterim, onFinal, onError, onLevel, upload }) { Object.assign(this, { onInterim, onFinal, onError, onLevel, upload }); this.active = false; this.mode = null; }
  static get hasNative() { return !!Recognition; }
  static get canRecord() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && AudioCtx); }
  /** Call from the tap on Speak: iPhones only let sound machinery start from a tap. */
  static prime() { try { if (AudioCtx) { Mic.ctx ||= new AudioCtx(); if (Mic.ctx.state === 'suspended') Mic.ctx.resume().catch(() => {}); } } catch { /* ignore */ } }

  async start(locale, { preferClips = false, serverStt = false } = {}) {
    if (this.active) return;
    this.locale = locale; this.active = true; this.serverStt = serverStt;
    this.mode = (Recognition && !preferClips) ? 'native' : (serverStt && Mic.canRecord ? 'clips' : null);
    if (!this.mode) { this.active = false; throw new Error('This browser has no speech recognition. Use Chrome or Edge, or type your message.'); }
    if (this.mode === 'native') this.#native(); else await this.#clips();
  }
  stop() {
    if (!this.active) return; this.active = false;
    clearTimeout(this.retry); this.retry = null; clearInterval(this.watch);
    if (this.rec) { try { this.rec.stop(); } catch { /* ignore */ } }
    if (this.stream || this.tap) this.#endClips();
  }
  /** Makes sure the recogniser is really listening, for example when the page comes back to the front. */
  wake() { if (!this.active) return; if (this.mode === 'native') { if (!this.running) this.#again(0); } else Mic.prime(); }

  // The browser's recogniser stops by itself after every pause, after about a minute, and on any network hiccup.
  // The microphone must stay on until the person turns it off, so each stop is followed by a fresh start.
  #native() {
    this.fails = 0; this.running = false; this.unsaid = ''; clearTimeout(this.retry); this.retry = null;
    this.#listen(true);
    clearInterval(this.watch);
    // in case a stop went unreported, or a start never took hold
    this.watch = setInterval(() => { if (this.active && !this.retry && (!this.running || (!this.began && Date.now() - this.startAt > 6000))) { this.running = false; this.#again(0); } }, 3000);
  }
  #listen(first = false) {
    const old = this.rec; // never two recognisers at once: the earlier one is let go first
    if (old) { old.onstart = old.onresult = old.onerror = old.onend = null; try { old.abort(); } catch { /* ignore */ } }
    const rec = this.rec = new Recognition(); this.began = false; this.startAt = Date.now();
    rec.lang = this.locale; rec.interimResults = true; rec.maxAlternatives = 1;
    rec.continuous = !isAndroid && !isIOS; // phones: one phrase per session. Android Chrome repeats results in continuous mode, and iPhones hold words back until the session ends
    rec.onstart = () => { if (this.rec === rec) { this.running = true; this.began = true; } };
    rec.onresult = (e) => {
      let interim = ''; this.fails = 0;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i], text = r[0].transcript.trim();
        if (r.isFinal) { if (text) this.onFinal(text); } else interim += (interim ? ' ' : '') + text;
      }
      this.unsaid = interim;
      if (interim) { this.onInterim(interim); if (interim.length > 240) { try { rec.stop(); } catch { /* ignore */ } } } // very long run without a pause: cut so listeners are not left waiting
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      // the browser's recogniser is switched off on this phone (on iPhones: Dictation is off) or does not know the language:
      // carry on by recording clips for the server's recogniser, if there is one
      if ((e.error === 'service-not-allowed' || e.error === 'language-not-supported') && this.serverStt && Mic.canRecord) this.#toClips();
      else if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { this.#fatal(isIOS ? 'The microphone is blocked. On iPhone: Settings > Safari > Microphone > Allow, and Settings > General > Keyboard > Enable Dictation. Then tap Speak again.' : 'Microphone access was blocked. Allow the microphone for this site, then tap Speak again.'); }
      else if (e.error === 'language-not-supported') { this.#fatal('This browser cannot recognise speech in your language. Please type your message instead.'); }
      else if (e.error === 'audio-capture') { this.#fatal('No microphone was found.'); }
      else if (e.error === 'network' && ++this.fails === 3) this.onError('Speech recognition keeps losing its connection. Still trying; your microphone stays on.');
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.running = false;
      // words heard but not yet confirmed when the recogniser stopped are sent, not lost
      if (this.unsaid) { const t = this.unsaid; this.unsaid = ''; this.onFinal(t); }
      if (this.active) this.#again(this.fails ? Math.min(2500, 300 * this.fails) : 120);
    };
    try { rec.start(); this.running = true; } catch (err) { this.running = false; if (first) { this.active = false; throw err; } this.fails++; this.#again(Math.min(2500, 300 * this.fails)); }
  }
  #again(delay) {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => { this.retry = null; if (this.active && !this.running) this.#listen(); }, delay);
  }
  #fatal(msg) { this.active = false; clearTimeout(this.retry); this.retry = null; clearInterval(this.watch); this.onError(msg, true); }

  async #toClips() {
    const rec = this.rec; this.rec = null; clearTimeout(this.retry); this.retry = null; clearInterval(this.watch);
    if (rec) { rec.onstart = rec.onresult = rec.onerror = rec.onend = null; try { rec.abort(); } catch { /* ignore */ } }
    this.mode = 'clips';
    try { await this.#clips(); } catch (err) { this.active = false; this.onError(err.message, true); }
  }

  // Clips are plain WAV, made here from the microphone's samples: every browser can do that (iPhones cannot record
  // the formats other phones do), and every recogniser accepts it.
  async #clips() {
    try { this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); }
    catch { this.active = false; throw new Error(isIOS ? 'The microphone is blocked. On iPhone: Settings > Safari > Microphone > Allow. Then tap Speak again.' : 'Microphone access was blocked. Allow the microphone for this site, then tap Speak again.'); }
    Mic.prime(); const ctx = Mic.ctx;
    if (!ctx) { this.#endClips(); this.active = false; throw new Error('This browser cannot record sound. Please type your message.'); }
    const src = this.node = ctx.createMediaStreamSource(this.stream), tap = this.tap = ctx.createScriptProcessor(4096, 1, 1), mute = ctx.createGain();
    mute.gain.value = 0; src.connect(tap); tap.connect(mute); mute.connect(ctx.destination); // must reach the output to run, silently
    let chunks = [], spoke = 0, quiet = 0, length = 0;
    const cut = async () => {
      const mine = chunks, had = spoke > 300; chunks = []; spoke = 0; quiet = 0; length = 0;
      if (!had || !mine.length) return;
      try { const text = await this.upload(wavBlob(mine, ctx.sampleRate)); if (!text) this.onInterim(''); } catch (err) { this.onError(err.message); }
    };
    this.cutClip = cut;
    tap.onaudioprocess = (e) => {
      if (!this.active) return;
      const d = e.inputBuffer.getChannelData(0), ms = d.length / ctx.sampleRate * 1000;
      let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
      const level = Math.sqrt(sum / d.length);
      if (this.onLevel) this.onLevel(level);
      if (level > 0.02) { spoke += ms; quiet = 0; if (spoke > 300) this.onInterim('…'); } else quiet += ms;
      if (spoke > 0 || chunks.length < 3) { chunks.push(new Float32Array(d)); length += ms; } else { chunks.shift(); chunks.push(new Float32Array(d)); } // keep a moment of lead-in before speech
      if ((spoke > 300 && quiet > 750) || length > 20000) cut(); // a pause after speech, or 20 s at most
    };
  }
  #endClips() {
    if (this.cutClip) { try { this.cutClip(); } catch { /* ignore */ } this.cutClip = null; }
    if (this.tap) { this.tap.onaudioprocess = null; try { this.tap.disconnect(); this.node.disconnect(); } catch { /* ignore */ } this.tap = this.node = null; }
    if (this.stream) { this.stream.getTracks().forEach((t) => t.stop()); this.stream = null; }
  }
}
/** Float samples -> a 16 kHz, 16-bit mono WAV file. */
function wavBlob(chunks, rate) {
  const total = chunks.reduce((n, c) => n + c.length, 0), all = new Float32Array(total); let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
  const step = Math.max(1, rate / 16000), n = Math.floor(total / step), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf), outRate = Math.round(rate / step);
  const str = (at, t) => { for (let i = 0; i < t.length; i++) v.setUint8(at + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, outRate, true); v.setUint32(28, outRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { // average each group of samples: a simple, good-enough way down to 16 kHz
    const a = Math.floor(i * step), b = Math.min(total, Math.floor((i + 1) * step)); let sum = 0; for (let k = a; k < b; k++) sum += all[k];
    const x = Math.max(-1, Math.min(1, sum / Math.max(1, b - a))); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

/** Voice: plays translated speech one phrase after another. Server audio when available, else this device's own voice. */
export class Voice {
  constructor() {
    this.queue = []; this.busy = false; this.audio = new Audio(); this.audio.preload = 'auto'; this.paused = false;
    if (window.speechSynthesis) { speechSynthesis.getVoices(); speechSynthesis.addEventListener?.('voiceschanged', () => { this.deviceVoices = speechSynthesis.getVoices(); }); }
  }
  /** Call from a tap or click: browsers only allow sound after the person has interacted with the page. */
  unlock() {
    // iPhones forget the permission when the page has been in the background, so every tap renews it (when nothing is playing)
    if (this.unlocked && (!isIOS || this.busy)) return; this.unlocked = true;
    this.audio.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
    this.audio.play().catch(() => {});
    if (window.speechSynthesis && !speechSynthesis.speaking) { try { speechSynthesis.resume(); const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch { /* ignore */ } }
  }
  deviceVoice(locale) {
    if (!window.speechSynthesis) return null;
    const vs = this.deviceVoices || speechSynthesis.getVoices(), want = locale.toLowerCase().replace('_', '-'), base = want.split('-')[0];
    return vs.find((v) => v.lang.toLowerCase().replace('_', '-') === want) || vs.find((v) => v.lang.toLowerCase().split(/[-_]/)[0] === base) || null;
  }
  /** 'server' | 'device' | null : how this language will be voiced on this device. own: this device's voice is used first where it has one. */
  how(lang, locale, own = false) { const dev = !!this.deviceVoice(locale), srv = !!(lang && lang.voice); return own && dev ? 'device' : srv ? 'server' : dev ? 'device' : null; }

  say(item) { // {url?, text, locale, own?}  own: use this device's voice first, the server's only if the device has none
    if (this.paused) return;
    this.queue.push(item);
    while (this.queue.length > 4) this.queue.shift(); // fallen behind: skip the oldest so the voice stays close to live
    this.#next();
  }
  stop() { this.queue = []; try { this.audio.pause(); } catch { /* ignore */ } if (window.speechSynthesis) speechSynthesis.cancel(); this.busy = false; }
  /** Plays one sample and reports how it was voiced: 'server', 'device', or null when this device cannot voice the language. */
  async test(item) {
    this.unlock(); this.stop();
    if (item.own && this.deviceVoice(item.locale)) { try { await this.#speak(item, 1); return 'device'; } catch { /* try the server voice */ } }
    if (item.url) { try { await this.#play(item.url, 1); return 'server'; } catch { /* try the device voice */ } }
    if (item.own) return null;
    try { await this.#speak(item, 1); return 'device'; } catch { return null; }
  }
  pause(on) { this.paused = on; if (on) this.stop(); }

  async #next() {
    if (this.busy) return; const item = this.queue.shift(); if (!item) return;
    this.busy = true;
    const rate = this.queue.length >= 2 ? 1.2 : 1;
    // two ways to voice a phrase; whichever comes first is tried, and the other is the way out if it fails
    const own = () => this.#speak(item, rate), server = () => (item.url ? this.#play(item.url, rate) : Promise.reject(new Error('no server voice')));
    const order = item.own && this.deviceVoice(item.locale) ? [own, server] : item.url ? [server, own] : [own];
    for (const way of order) { try { await way(); break; } catch { /* next way; captions only when none works */ } }
    this.busy = false; this.#next();
  }
  #play(url, rate) {
    return new Promise((res, rej) => {
      const a = this.audio, done = (ok) => { a.onended = a.onerror = null; clearTimeout(t); ok ? res() : rej(new Error('audio failed')); };
      const t = setTimeout(() => done(false), 30000);
      a.onended = () => done(true); a.onerror = () => done(false);
      a.src = url; a.playbackRate = rate; a.play().catch(() => done(false));
    });
  }
  #speak(item, rate) {
    return new Promise((res, rej) => {
      const v = this.deviceVoice(item.locale); if (!v) return rej(new Error('no device voice'));
      const u = new SpeechSynthesisUtterance(item.text); u.voice = v; u.lang = v.lang; u.rate = rate;
      const t = setTimeout(() => { speechSynthesis.cancel(); res(); }, 30000);
      u.onend = () => { clearTimeout(t); res(); }; u.onerror = () => { clearTimeout(t); rej(new Error('speech failed')); };
      this.utter = u; // kept so the browser does not discard it mid-sentence (Safari does)
      try { speechSynthesis.resume(); } catch { /* ignore */ }
      speechSynthesis.speak(u);
    });
  }
}
