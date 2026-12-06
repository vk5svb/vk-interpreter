// Sabha Interpreter server: serves the web app, a small REST API and the live connection for the venue.
import { randomUUID } from 'node:crypto';
import http from 'http';
import { TICKET_MS } from './gate.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import { cfg } from './config.js';
import { LANGUAGES, REGIONS, addExtraLanguage, speechLocale, isLang, lang } from './languages.js';
import { Translator } from './translate.js';
import { Speech } from './speech.js';
import { Hub } from './rooms.js';
import { Store } from './store.js';
import QRCode from 'qrcode';
import { googleTranslate, googleTts, googleStt } from './providers/google.js';
import { geminiTranslate, geminiTts, geminiStt } from './providers/gemini.js';
import { azureTranslate, azureTts } from './providers/azure.js';
import { sarvamTranslate, sarvamTts } from './providers/sarvam.js';
import { mymemoryTranslate } from './providers/mymemory.js';
import { mockTranslate } from './providers/mock.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.glb': 'model/gltf-binary', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const SAMPLE = 'Welcome. This is how other people will sound to you.';

// ---------------------------------------------------------------- engines
function buildEngines() {
  const t = cfg.providerTimeoutMs, made = {
    sarvam: cfg.sarvamKey && sarvamTranslate({ key: cfg.sarvamKey, model: cfg.sarvamModel, timeout: t }),
    google: cfg.googleKey && googleTranslate({ key: cfg.googleKey, timeout: t }),
    gemini: cfg.geminiKey && geminiTranslate({ key: cfg.geminiKey, model: cfg.geminiModel, timeout: Math.max(t, 10000) }),
    azure: cfg.azureKey && azureTranslate({ key: cfg.azureKey, region: cfg.azureRegion, timeout: t }),
  };
  let list = cfg.translateOrder.map((n) => made[n]).filter(Boolean);
  if (cfg.mock) list = [mockTranslate()];
  else if (cfg.freeFallback && (!list.length || cfg.translateOrder.includes('mymemory'))) list.push(mymemoryTranslate({ email: cfg.mymemoryEmail, timeout: t }));
  const tts = [];
  if (!cfg.mock) {
    if (cfg.googleKey) tts.push(googleTts({ key: cfg.googleKey, timeout: t, prefer: cfg.googleTtsPrefer }));
    if (cfg.sarvamKey) tts.push(sarvamTts({ key: cfg.sarvamKey, model: cfg.sarvamTtsModel, speaker: cfg.sarvamSpeaker, timeout: t }));
    if (cfg.azureSpeechKey && cfg.azureSpeechRegion) tts.push(azureTts({ key: cfg.azureSpeechKey, region: cfg.azureSpeechRegion, timeout: t }));
    if (cfg.geminiKey && cfg.geminiTts) tts.push(geminiTts({ key: cfg.geminiKey, model: cfg.geminiTtsModel, voice: cfg.geminiVoice })); // last: slowest, and tightly limited on free keys
  }
  // recognisers for browsers that have none of their own; they are tried in this order
  const stt = [];
  if (!cfg.mock) {
    if (cfg.googleKey) stt.push(googleStt({ key: cfg.googleKey, timeout: t }));
    if (cfg.geminiKey) stt.push(geminiStt({ key: cfg.geminiKey, model: cfg.geminiModel }));
  }
  return { translator: new Translator(list), speech: new Speech({ tts, stt }) };
}

function loadVenues() {
  const venues = new Map(), dir = path.join(ROOT, 'venues');
  for (const id of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const file = path.join(dir, id, 'venue.json');
    if (!fs.existsSync(file)) continue;
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8')); v.id = id;
      if (!Array.isArray(v.zones) || !v.zones.length) throw new Error('needs at least one zone');
      if (!v.zones.some((z) => z.id === v.start)) v.start = v.zones[0].id;
      venues.set(id, v);
    } catch (err) { console.warn(`[venue] ${id} skipped: ${err.message}`); }
  }
  return venues;
}

/** Plain-language reason and fix for an engine that has a key but cannot be used. */
function explain(kind, name, reason) {
  const denied = /HTTP 403|PERMISSION_DENIED|disabled|has not been used|blocked/i.test(reason), badKey = /API key not valid|HTTP 401|invalid.*key|API_KEY_INVALID/i.test(reason);
  const api = { 'translate:google': 'Cloud Translation API', 'voice:google': 'Cloud Text-to-Speech API' }[`${kind}:${name}`];
  let fix = 'Check the key and try again.';
  if (name === 'google' && badKey) fix = 'Google does not accept this key. Copy it again from Google Cloud Console > APIs & Services > Credentials.';
  else if (name === 'google' && denied) fix = `Google accepts the key but not for this service. In Google Cloud Console, open APIs & Services > Library, enable "${api}" for the key's project, and check that the key is not restricted to other APIs. Billing must be switched on for the project.`;
  else if (name === 'gemini' && kind === 'voice') fix = 'This Gemini key cannot use a speech model. Check the key in Google AI Studio, or add another voice engine (Google Cloud Text-to-Speech, Sarvam or Azure Speech).';
  else if (name === 'gemini') fix = 'Gemini does not accept this key. Create a key at aistudio.google.com (Get API key) and set it as GEMINI_API_KEY.';
  else if (name === 'sarvam') fix = 'Sarvam does not accept this key. Check SARVAM_API_KEY in the Sarvam dashboard.';
  else if (name === 'azure') fix = 'Azure does not accept this key or region. Check the key and that the region matches the resource (for example centralindia).';
  const label = { google: kind === 'voice' ? 'Google Cloud voices' : 'Google Cloud Translation', gemini: kind === 'voice' ? 'Gemini voices' : 'Google Gemini', sarvam: kind === 'voice' ? 'Sarvam voices' : 'Sarvam', azure: kind === 'voice' ? 'Azure voices' : 'Azure Translator' }[name] || name;
  return { kind, name, label, reason, fix };
}

// ---------------------------------------------------------------- http helpers
const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' }); res.end(b); };
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
  });
}
function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname); if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    const ext = path.extname(file).toLowerCase(), etag = `"${st.size}-${Math.round(st.mtimeMs)}"`;
    const head = { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Content-Length': st.size, ETag: etag, 'Cache-Control': /\.(glb|png|jpg)$/.test(ext) || rel.includes('/vendor/') ? 'public, max-age=86400' : 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, head); return res.end(); }
    res.writeHead(200, head);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

// ---------------------------------------------------------------- app
export async function createApp({ engines = buildEngines(), venues = loadVenues(), log = console, borrowedGeminiKey = !process.env.GEMINI_API_KEY, dataDir = cfg.dataDir } = {}) {
  const { translator, speech } = engines;
  await Promise.all([
    translator.init((name, result) => { if (name === 'google' && Array.isArray(result)) for (const l of result) addExtraLanguage(l.language, l.name); }),
    speech.init(),
  ]);
  const hub = new Hub({ translator, speech, venues, cfg, log, store: new Store(dataDir, log) });
  for (const v of venues.values()) hub.space(v.id); // every venue is open from the start
  const samples = new Map(); // language -> promise of sample audio

  function problems() {
    const live = new Set(translator.providers.map((p) => p.name));
    let list = translator.problems.map((p) => explain('translate', p.name, p.reason));
    // GOOGLE_API_KEY is tried both as a Cloud key and as a Gemini key. If one of the two works, the other is not a fault.
    if (borrowedGeminiKey && (live.has('google') || live.has('gemini'))) list = list.filter((p) => p.name !== 'google' && p.name !== 'gemini');
    else if (borrowedGeminiKey) list = list.filter((p) => p.name !== 'gemini');
    let voice = speech.problems.map((p) => explain('voice', p.name, p.reason));
    const speaking = new Set(speech.tts.map((p) => p.name));
    if (borrowedGeminiKey && (speaking.has('google') || speaking.has('gemini'))) voice = voice.filter((p) => p.name !== 'google' && p.name !== 'gemini'); // same idea for voices
    else if (borrowedGeminiKey) voice = voice.filter((p) => p.name !== 'gemini');
    list.push(...voice);
    const real = translator.providers.filter((p) => p.name !== 'mymemory' && p.name !== 'mock');
    if (!real.length && !cfg.mock) list.unshift({ kind: 'translate', name: 'none', label: 'No working translation engine', reason: 'Only the small keyless test service is available. It has a tiny daily allowance and weak quality, so most lines will not be translated.', fix: 'Add a working key: GEMINI_API_KEY (simplest), or GOOGLE_API_KEY with Cloud Translation enabled, or SARVAM_API_KEY for Indian languages.' });
    if (!speech.tts.length && !cfg.mock) list.push({ kind: 'voice', name: 'none', label: 'No server voices', reason: 'Translated speech can only use the voices built into each person\'s device. Many devices have no voice for Kannada, Thai and other languages, so those people will read but not hear.', fix: 'Add GEMINI_API_KEY (its speech model covers many languages), or enable "Cloud Text-to-Speech API" for the Google key, or add SARVAM_API_KEY (Indian languages) or AZURE_SPEECH_KEY.' });
    if (cfg.visitorGate && !cfg.hostKey) list.push({ kind: 'gate', name: 'gate', label: 'Visitors can still enter by a plain link', reason: 'Scan-only entry for visitors needs a host key to protect the gate screen, and no HOST_KEY is set.', fix: 'In Render, add an environment variable HOST_KEY with a long secret word, then open /gate.html on the entrance screen.' });
    return list;
  }
  const config = () => ({
    app: cfg.appName,
    liveUrl: cfg.liveUrl || undefined,
    engines: { translate: translator.status(), voices: speech.tts.map((p) => p.name), voiceModels: Object.fromEntries(speech.tts.filter((p) => p.model).map((p) => [p.name, p.model])), serverStt: speech.canRecognize, test: cfg.mock },
    ok: { translate: cfg.mock || translator.providers.some((p) => p.name !== 'mymemory'), voices: speech.tts.length > 0 },
    limits: { maxText: cfg.maxText, visitorFreeEntries: cfg.visitorFreeEntries, sessionMinutes: cfg.sessionMinutes, requirePhone: cfg.requirePhone, visitorGate: hub.gateOn(), oneDevice: cfg.oneDevice, visitorVoice: cfg.visitorVoice },
    regions: [...REGIONS, 'More languages'],
    languages: LANGUAGES.filter((l) => !l.extra || translator.providers.some((p) => p.supports(l)))
      .map((l) => ({ id: l.id, name: l.name, native: l.native, region: l.region, speech: l.speech, locales: l.locales, rtl: l.rtl ? 1 : undefined, voice: speech.hasVoice(l.id) ? 1 : undefined })),
    venues: [...venues.values()].map((v) => ({ id: v.id, name: v.name })),
    defaultVenue: (venues.get(cfg.defaultVenue) || [...venues.values()][0] || {}).id,
  });
  const sampleText = async (lg) => (lg === 'en' ? SAMPLE : (await translator.translate(SAMPLE, 'en', lg)).text);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x'), p = url.pathname, seg = p.split('/').filter(Boolean);
      if (p === '/healthz') return json(res, 200, { ok: true, people: [...hub.rooms.values()].reduce((n, r) => n + r.countOnline(), 0) });
      if (p === '/api/config' && req.method === 'GET') return json(res, 200, config());

      // The gate screen at the entrance: two live codes (Android, iPhone) that change every few seconds. Organisers only.
      if (p === '/api/gate' && req.method === 'GET') {
        res.setHeader('cache-control', 'no-store');
        if (!hub.gateOn()) return json(res, 200, { on: false });
        if (url.searchParams.get('key') !== cfg.hostKey) return json(res, 403, { error: 'Enter the host key to show the gate codes.' });
        const base = cfg.publicUrl || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`, t = hub.gate.token();
        const code = async (d) => { const u = `${base}/?as=visitor&d=${d}&t=${t}`; return { url: u, svg: await QRCode.toString(u, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }) }; };
        return json(res, 200, { on: true, every: cfg.gateSeconds, validSeconds: Math.round(hub.gate.lifeMs / 1000), android: await code('android'), ios: await code('ios') });
      }
      // A visitor's phone swaps the code it scanned for a ticket, which lasts long enough to fill in the welcome form.
      if (p === '/api/gate/enter' && req.method === 'GET') {
        res.setHeader('cache-control', 'no-store');
        if (!hub.gateOn()) return json(res, 200, { ok: true, ticket: '', off: true });
        if (!hub.gate.checkToken(url.searchParams.get('t'))) return json(res, 403, { error: 'This QR code has expired. Please scan the live code on the screen at the entrance again.' });
        return json(res, 200, { ok: true, ticket: hub.gate.ticket(), minutes: TICKET_MS / 60000 });
      }

      // QR code that opens the venue (or one room) in the visitor's browser. /api/qr?room=domain-2&space=main
      if (p === '/api/qr' && req.method === 'GET') {
        const base = cfg.publicUrl || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
        const q = new URLSearchParams(); const room = url.searchParams.get('room'), space = url.searchParams.get('space');
        if (room && /^[a-z0-9-]{1,40}$/i.test(room)) q.set('room', room);
        if (space && /^[a-z0-9-]{1,24}$/i.test(space) && space !== 'main') q.set('space', space);
        const asVisitor = url.searchParams.get('as') === 'visitor';
        if (asVisitor && hub.gateOn() && url.searchParams.get('key') !== cfg.hostKey) return json(res, 403, { error: 'Visitors enter by scanning the live code on the gate screen: open /gate.html on the entrance screen.' });
        if (asVisitor) q.set('as', 'visitor');                                                      // opens with "Visitor" chosen
        if (['android', 'ios'].includes(url.searchParams.get('d'))) q.set('d', url.searchParams.get('d')); // shows that phone's tips
        if (asVisitor && hub.gateOn()) q.set('t', hub.gate.token());                                // a live code, valid for a couple of minutes
        const target = `${base}/${q.size ? '?' + q : ''}`;
        const svg = await QRCode.toString(target, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
        res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': asVisitor && hub.gateOn() ? 'no-store' : 'public, max-age=300', 'x-join-url': target });
        return res.end(svg);
      }

      // setup check for the organiser: what is working, what is not and how to fix it, with live test translations
      if (p === '/api/check' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 2048)).toString() || '{}');
        if (cfg.hostKey && body.key !== cfg.hostKey) return json(res, 403, { error: 'Enter the host key to run the setup check.' });
        const cases = [['en', 'hi', 'Welcome. Please take your seat.'], ['hi', 'kn', 'नमस्ते, आप कैसे हैं?'], ['kn', 'ta', 'ನಿಮ್ಮನ್ನು ಭೇಟಿಯಾಗಿ ಸಂತೋಷವಾಯಿತು.'], ['en', 'th', 'Thank you for coming.'], ['ja', 'en', 'お会いできて光栄です。']];
        const tests = await Promise.all(cases.map(async ([from, to, text]) => {
          const t0 = Date.now();
          try { const r = await translator.translate(text, from, to); return { from, to, text, out: r.text, engine: r.provider, ms: Date.now() - t0 }; }
          catch (err) { return { from, to, text, error: err.message.slice(0, 200), ms: Date.now() - t0 }; }
        }));
        const voices = ['en', 'hi', 'kn', 'ta', 'te', 'bn', 'th', 'ja', 'zh-CN', 'ar', 'sw', 'ne', 'si'].map((id) => { const v = speech.voiceFor(id); return { id, name: lang(id).name, engine: v ? v.provider.name : null }; });
        return json(res, 200, { ...config(), problems: problems(), tests, voices });
      }
      // sample sentence in a language, for the "Test sound" button
      if (seg[0] === 'api' && seg[1] === 'sample' && isLang(seg[2]) && req.method === 'GET') {
        const lg = seg[2];
        if (seg[3] === 'audio') {
          if (!speech.hasVoice(lg)) return json(res, 404, { error: 'No server voice for this language.' });
          if (!samples.has(lg)) { const job = sampleText(lg).then((t) => speech.synthesize(t, lg)); samples.set(lg, job); job.catch(() => samples.delete(lg)); }
          const audio = await samples.get(lg);
          res.writeHead(200, { 'Content-Type': audio.mime || 'audio/mpeg', 'Content-Length': audio.length, 'Cache-Control': 'public, max-age=3600' });
          return res.end(audio);
        }
        let text = SAMPLE, translated = lg === 'en';
        try { text = await sampleText(lg); translated = true; } catch { /* the caller is told the translation is missing */ }
        return json(res, 200, { lang: lg, text, translated, audio: speech.hasVoice(lg) });
      }
      // translated voice for one phrase in one language: /api/tts/SPACE/PHRASE/LANG
      if (seg[0] === 'api' && seg[1] === 'tts' && seg.length === 5 && req.method === 'GET') {
        const room = hub.get(seg[2]), job = room && room.audioFor(seg[3], seg[4]);
        if (!job) return json(res, 404, { error: 'No audio for this phrase.' });
        const audio = await job;
        res.writeHead(200, { 'Content-Type': audio.mime || 'audio/mpeg', 'Content-Length': audio.length, 'Cache-Control': 'private, max-age=600' });
        return res.end(audio);
      }
      // fallback microphone path: a short recorded clip is recognised on the server, then treated as speech
      if (seg[0] === 'api' && seg[1] === 'stt' && seg[2] && req.method === 'POST') {
        const room = hub.get(seg[2]), who = room && room.people.get(url.searchParams.get('pid'));
        if (!who || who.token !== url.searchParams.get('token')) return json(res, 403, { error: 'Enter the venue first.' });
        if (!speech.canRecognize) return json(res, 501, { error: 'Server speech recognition is not set up. Use Chrome or Edge, or type your message.' });
        if (!room.holds(who) && Date.now() > who.graceUntil) return json(res, 409, { error: 'Your microphone is off.' });
        const audio = await readBody(req, 6 * 1024 * 1024);
        const text = await speech.recognize(audio, req.headers['content-type'] || '', who.speak, speechLocale(who.speak, who.country));
        if (text) room.say(who, text, 'voice');
        return json(res, 200, { text });
      }
      // a delegate or guide copies the whole conversation of the room they are in
      if (seg[0] === 'api' && seg[1] === 'thread' && seg[2] && req.method === 'GET') {
        const room = hub.get(seg[2]), who = room && room.people.get(url.searchParams.get('pid'));
        if (!who || who.token !== url.searchParams.get('token')) return json(res, 403, { error: 'Enter the venue first.' });
        if (who.role === 'visitor') return json(res, 403, { error: 'Delegates and guides can copy the conversation.' });
        return json(res, 200, { room: (room.zone(who.zone) || {}).name, lang: who.listen, lines: room.thread(who) });
      }
      if (seg[0] === 'api' && seg[1] === 'transcript' && seg[2] && req.method === 'GET') {
        const room = hub.get(seg[2]);
        if (!room || !cfg.hostKey || url.searchParams.get('key') !== cfg.hostKey) return json(res, 403, { error: 'Only an organiser with the host key can download the record.' });
        if (url.searchParams.get('format') === 'json') return json(res, 200, room.transcript());
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="record-${room.code}.csv"`, 'Cache-Control': 'no-store' });
        return res.end(room.transcriptCsv());
      }
      if (seg[0] === 'api') return json(res, 404, { error: 'Not found' });
      if (seg[0] === 'r' || p === '/room.html') { res.writeHead(302, { Location: '/' }); return res.end(); } // links from the first version
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
      return serveStatic(req, res, p);
    } catch (err) {
      if (!err.status) log.warn(`[http] ${req.method} ${req.url.split('?')[0]}: ${err.message}`);
      if (!res.headersSent) json(res, err.status || 500, { error: err.status === 413 ? 'That is too large.' : 'Something went wrong on the server. Please try again.' });
      else res.end();
    }
  });

  // ---------------------------------------------------------------- live connection
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws') return socket.destroy();
    const ck = /(?:^|;\s*)si_dev=([\w-]{8,40})/.exec(req.headers.cookie || '');
    req.cookieId = ck ? ck[1] : randomUUID();
    req.ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    wss.handleUpgrade(req, socket, head, (ws) => { ws.cookieId = req.cookieId; ws.ip = req.ip; onSocket(ws, url.searchParams.get('venue'), url.searchParams.get('space')); });
  });
  wss.on('headers', (headers, req) => { if (!/si_dev=/.test(req.headers.cookie || '')) headers.push(`Set-Cookie: si_dev=${req.cookieId}; Max-Age=31536000; Path=/; SameSite=Lax; HttpOnly`); });
  function onSocket(ws, venueId, spaceName) {
    const room = hub.space(venueId, spaceName || 'main'); let me = null, waiting = null;
    ws.alive = true; ws.on('pong', () => { ws.alive = true; });
    if (!room) { ws.send(JSON.stringify({ type: 'ended', msg: 'This venue is not available right now.' })); return ws.close(4004, 'no venue'); }
    ws.on('message', (data) => {
      let m; try { m = JSON.parse(data.toString()); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'ping') return ws.send('{"type":"pong"}');
      if (!me) {
        if (m.type === 'cancel' && waiting) { room.dropRequest(waiting); waiting = null; return; }
        if (m.type !== 'join' || waiting) return;
        m.cookie = ws.cookieId; m.ip = ws.ip; // set by the server: the browser cannot choose these
        const r = room.join(ws, m, (p) => { me = p; waiting = null; }); // the callback runs if a guide lets a waiting visitor in
        if (r.error) return ws.send(JSON.stringify({ type: 'refused', msg: r.error, code: r.code }));
        if (r.waiting) { waiting = r.waiting; return; }
        me = r; return;
      }
      if (room.ended) return;
      if (!room.people.has(me.id)) { me = null; if (m.type === 'join') ws.emit('message', data); return; } // they left or were dropped: a new join starts afresh
      switch (m.type) {
        case 'say': { const job = room.say(me, m.text, m.kind === 'voice' ? 'voice' : 'text'); if (job && job.catch) job.catch((e) => log.warn(e.message)); break; }
        case 'interim': room.interim(me, m.text); break;
        case 'floor': if (m.action === 'request') room.requestFloor(me); else room.releaseFloor(me); break;
        case 'move': room.move(me, m.zone); break;
        case 'prefs': room.prefs(me, m); break;
        case 'hand': room.hand(me, !!m.up); break;
        case 'guide': room.guide(me, m); break;
        case 'leave': room.leave(me); me = null; break;
        default: break;
      }
    });
    ws.on('close', () => { if (me) room.disconnect(me, ws); if (waiting) room.dropRequest(waiting); });
    ws.on('error', () => { /* close follows */ });
  }
  // drop dead connections so seats and microphones are freed
  const beat = setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch { /* ignore */ } } }, 25000);
  beat.unref?.();
  server.on('close', () => { clearInterval(beat); hub.close(); });
  return { server, hub, wss, translator, speech, problems };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server, hub, translator, speech, problems } = await createApp();
  server.listen(cfg.port, () => {
    console.log(`${cfg.appName} is running on port ${cfg.port}`);
    console.log(`  translation: ${translator.status().map((s) => s.name + (s.model ? ` (${s.model})` : '')).join(', ') || 'none'}`);
    console.log(`  server voices: ${speech.tts.map((p) => p.name).join(', ') || 'none (each device uses its own voice)'}`);
    for (const p of problems()) console.log(`  PROBLEM ${p.label}: ${p.reason}\n    FIX: ${p.fix}`);
    if (cfg.mock) console.log('  TEST MODE: translations are fake ("[kn] text"). Unset MOCK_TRANSLATE for real use.');
    console.log('  Setup check: open /setup.html');
  });
  // a restart or redeploy: write what must last to disk before going
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { hub.close(); } catch { /* ignore */ } process.exit(0); });
}
