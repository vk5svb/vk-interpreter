// Microphone in (speech to text) and translated voice out (text to speech), in the browser.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
const isAndroid = /Android/i.test(navigator.userAgent);

/**
 * Mic: turns speech into phrases.
 *  - "native": the browser's own recogniser (Chrome, Edge, Safari). Live partial words, no server cost.
 *  - "clips":  records short clips, cut at pauses, and sends each to the server recogniser (needs a Google key).
 */
export class Mic {
  constructor({ onInterim, onFinal, onError, onLevel, upload }) { Object.assign(this, { onInterim, onFinal, onError, onLevel, upload }); this.active = false; this.mode = null; }
  static get hasNative() { return !!Recognition; }
  static get canRecord() { return !!(navigator.mediaDevices && window.MediaRecorder); }

  async start(locale, { preferClips = false, serverStt = false } = {}) {
    if (this.active) return;
    this.locale = locale; this.active = true;
    this.mode = (Recognition && !preferClips) ? 'native' : (serverStt && Mic.canRecord ? 'clips' : null);
    if (!this.mode) { this.active = false; throw new Error('This browser has no speech recognition. Use Chrome or Edge, or type your message.'); }
    if (this.mode === 'native') this.#native(); else await this.#clips();
  }
  stop() {
    if (!this.active) return; this.active = false;
    clearTimeout(this.retry); this.retry = null; clearInterval(this.watch);
    if (this.rec) { try { this.rec.stop(); } catch { /* ignore */ } }
    if (this.stream) this.#endClips();
  }
  /** Makes sure the recogniser is really listening, for example when the page comes back to the front. */
  wake() { if (this.active && this.mode === 'native' && !this.running) this.#again(0); }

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
    rec.continuous = !isAndroid; // Android Chrome repeats results in continuous mode; one phrase per session is reliable there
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
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { this.#fatal('Microphone access was blocked. Allow the microphone for this site, then tap Speak again.'); }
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

  async #clips() {
    try { this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); }
    catch { this.active = false; throw new Error('Microphone access was blocked. Allow the microphone for this site, then tap Speak again.'); }
    const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m));
    if (!mime) { this.#endClips(); this.active = false; throw new Error('This browser cannot record in a format the server understands. Use Chrome, Edge or Firefox.'); }
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)(), an = ctx.createAnalyser(); an.fftSize = 512;
    ctx.createMediaStreamSource(this.stream).connect(an);
    const buf = new Uint8Array(an.fftSize);
    let rec, chunks, spoke = 0, quiet = 0, began = 0;
    const begin = () => { chunks = []; spoke = 0; quiet = 0; began = performance.now(); rec = new MediaRecorder(this.stream, { mimeType: mime }); rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); }; rec.start(); };
    const cut = (restart) => {
      const mine = chunks, had = spoke > 300, r = rec;
      r.onstop = async () => {
        if (had && mine.length) { try { const text = await this.upload(new Blob(mine, { type: mime })); if (!text) this.onInterim(''); } catch (err) { this.onError(err.message); } }
      };
      r.stop(); if (restart) begin();
    };
    this.cutClip = cut; begin();
    let last = performance.now();
    this.vad = setInterval(() => {
      if (!this.active) return;
      an.getByteTimeDomainData(buf);
      let sum = 0; for (const v of buf) sum += (v - 128) * (v - 128);
      const level = Math.sqrt(sum / buf.length) / 128, now = performance.now(), dt = now - last; last = now;
      if (this.onLevel) this.onLevel(level);
      if (level > 0.035) { spoke += dt; quiet = 0; if (spoke > 300) this.onInterim('…'); } else quiet += dt;
      if ((spoke > 300 && quiet > 750) || now - began > 20000) cut(true); // a pause after speech, or 20 s at most
    }, 60);
  }
  #endClips() {
    clearInterval(this.vad);
    if (this.cutClip) { try { this.cutClip(false); } catch { /* ignore */ } this.cutClip = null; }
    this.stream.getTracks().forEach((t) => t.stop()); this.stream = null;
    if (this.ctx) { this.ctx.close().catch(() => {}); this.ctx = null; }
  }
}

/** Voice: plays translated speech one phrase after another. Server audio when available, else this device's own voice. */
export class Voice {
  constructor() {
    this.queue = []; this.busy = false; this.audio = new Audio(); this.audio.preload = 'auto'; this.paused = false;
    if (window.speechSynthesis) { speechSynthesis.getVoices(); speechSynthesis.addEventListener?.('voiceschanged', () => { this.deviceVoices = speechSynthesis.getVoices(); }); }
  }
  /** Call from a tap or click: browsers only allow sound after the person has interacted with the page. */
  unlock() {
    if (this.unlocked) return; this.unlocked = true;
    this.audio.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
    this.audio.play().catch(() => {});
    if (window.speechSynthesis) { try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch { /* ignore */ } }
  }
  deviceVoice(locale) {
    if (!window.speechSynthesis) return null;
    const vs = this.deviceVoices || speechSynthesis.getVoices(), want = locale.toLowerCase().replace('_', '-'), base = want.split('-')[0];
    return vs.find((v) => v.lang.toLowerCase().replace('_', '-') === want) || vs.find((v) => v.lang.toLowerCase().split(/[-_]/)[0] === base) || null;
  }
  /** 'server' | 'device' | null : how this language will be voiced on this device. */
  how(lang, locale) { return lang && lang.voice ? 'server' : (this.deviceVoice(locale) ? 'device' : null); }

  say(item) { // {url?, text, locale}
    if (this.paused) return;
    this.queue.push(item);
    while (this.queue.length > 4) this.queue.shift(); // fallen behind: skip the oldest so the voice stays close to live
    this.#next();
  }
  stop() { this.queue = []; try { this.audio.pause(); } catch { /* ignore */ } if (window.speechSynthesis) speechSynthesis.cancel(); this.busy = false; }
  /** Plays one sample and reports how it was voiced: 'server', 'device', or null when this device cannot voice the language. */
  async test(item) {
    this.unlock(); this.stop();
    if (item.url) { try { await this.#play(item.url, 1); return 'server'; } catch { /* try the device voice */ } }
    try { await this.#speak(item, 1); return 'device'; } catch { return null; }
  }
  pause(on) { this.paused = on; if (on) this.stop(); }

  async #next() {
    if (this.busy) return; const item = this.queue.shift(); if (!item) return;
    this.busy = true;
    const rate = this.queue.length >= 2 ? 1.2 : 1;
    try { if (item.url) await this.#play(item.url, rate); else await this.#speak(item, rate); }
    catch { if (item.url) { try { await this.#speak(item, rate); } catch { /* captions only */ } } }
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
      speechSynthesis.speak(u);
    });
  }
}
