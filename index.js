// Sabha Interpreter server: serves the web app, the small REST API and the live WebSocket for rooms.
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import { cfg } from './config.js';
import { LANGUAGES, REGIONS, addExtraLanguage, speechLocale } from './languages.js';
import { Translator } from './translate.js';
import { Speech } from './speech.js';
import { Hub } from './rooms.js';
import { googleTranslate, googleTts, googleStt } from './providers/google.js';
import { azureTranslate, azureTts } from './providers/azure.js';
import { sarvamTranslate } from './providers/sarvam.js';
import { mymemoryTranslate } from './providers/mymemory.js';
import { mockTranslate } from './providers/mock.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.glb': 'model/gltf-binary', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };

// ---------------------------------------------------------------- engines
function buildEngines() {
  const t = cfg.providerTimeoutMs, made = {
    sarvam: cfg.sarvamKey && sarvamTranslate({ key: cfg.sarvamKey, model: cfg.sarvamModel, timeout: t }),
    google: cfg.googleKey && googleTranslate({ key: cfg.googleKey, timeout: t }),
    azure: cfg.azureKey && azureTranslate({ key: cfg.azureKey, region: cfg.azureRegion, timeout: t }),
  };
  let list = cfg.translateOrder.map((n) => made[n]).filter(Boolean);
  if (cfg.mock) list = [mockTranslate()];
  else if (cfg.freeFallback && (!list.length || cfg.translateOrder.includes('mymemory'))) list.push(mymemoryTranslate({ email: cfg.mymemoryEmail, timeout: t }));
  const tts = [];
  if (cfg.googleKey && !cfg.mock) tts.push(googleTts({ key: cfg.googleKey, timeout: t, prefer: cfg.googleTtsPrefer }));
  if (cfg.azureSpeechKey && cfg.azureSpeechRegion && !cfg.mock) tts.push(azureTts({ key: cfg.azureSpeechKey, region: cfg.azureSpeechRegion, timeout: t }));
  const stt = cfg.googleKey && !cfg.mock ? googleStt({ key: cfg.googleKey, timeout: t }) : null;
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
      v.zones.sort((a, b) => (b.id === v.start) - (a.id === v.start));
      if (!v.zones.some((z) => z.id === v.start)) v.start = v.zones[0].id;
      venues.set(id, v);
    } catch (err) { console.warn(`[venue] ${id} skipped: ${err.message}`); }
  }
  return venues;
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
export async function createApp({ engines = buildEngines(), venues = loadVenues(), log = console } = {}) {
  const { translator, speech } = engines;
  await Promise.all([
    translator.init((name, result) => { if (name === 'google' && Array.isArray(result)) for (const l of result) addExtraLanguage(l.language, l.name); }),
    speech.init(),
  ]);
  const hub = new Hub({ translator, speech, venues, cfg, log });
  const created = new Map(); // ip -> timestamps, to slow down room creation abuse

  const config = () => ({
    app: cfg.appName,
    needsAdminKey: !!cfg.adminKey,
    engines: { translate: translator.status(), voices: speech.tts.map((p) => p.name), serverStt: speech.canRecognize, test: cfg.mock },
    limits: { maxText: cfg.maxText, maxPeople: cfg.maxPeople },
    regions: [...REGIONS, 'More languages'],
    languages: LANGUAGES.filter((l) => !l.extra || translator.providers.some((p) => p.supports(l)))
      .map((l) => ({ id: l.id, name: l.name, native: l.native, region: l.region, speech: l.speech, locales: l.locales, rtl: l.rtl ? 1 : undefined, voice: speech.hasVoice(l.id) ? 1 : undefined, text: translator.providers.some((p) => p.supports(l)) ? 1 : undefined })),
    venues: [...venues.values()].map((v) => ({ id: v.id, name: v.name })),
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x'), p = url.pathname, seg = p.split('/').filter(Boolean);
      if (p === '/healthz') return json(res, 200, { ok: true, rooms: hub.rooms.size });
      if (p === '/api/config' && req.method === 'GET') return json(res, 200, config());

      if (p === '/api/rooms' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 4096)).toString() || '{}');
        if (cfg.adminKey && body.adminKey !== cfg.adminKey) return json(res, 403, { error: 'A valid organiser key is needed to create a session.' });
        const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(), now = Date.now();
        const mine = (created.get(ip) || []).filter((t) => now - t < 3600e3);
        if (mine.length >= 20) return json(res, 429, { error: 'Too many sessions created from this network. Try again later.' });
        mine.push(now); created.set(ip, mine);
        const room = hub.createRoom(body);
        return json(res, 200, { code: room.code, modKey: room.modKey, name: room.name });
      }
      if (seg[0] === 'api' && seg[1] === 'rooms' && seg[2]) {
        const room = hub.get(seg[2]);
        if (!room) return json(res, 404, { error: 'No session with this code. Check the code, or ask the organiser for a new link.' });
        if (seg.length === 3 && req.method === 'GET') return json(res, 200, { code: room.code, name: room.name, venue: room.venue.id, mode: room.mode, access: room.access, people: room.online().length });
        if (seg[3] === 'transcript' && req.method === 'GET') {
          if (url.searchParams.get('key') !== room.modKey) return json(res, 403, { error: 'Only the moderator can download the record.' });
          if (url.searchParams.get('format') === 'json') return json(res, 200, room.transcript());
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="transcript-${room.code}.csv"`, 'Cache-Control': 'no-store' });
          return res.end(room.transcriptCsv());
        }
      }
      // translated voice for one phrase in one language: /api/tts/CODE/UTTERANCE/LANG
      if (seg[0] === 'api' && seg[1] === 'tts' && seg.length === 5 && req.method === 'GET') {
        const room = hub.get(seg[2]), job = room && room.audioFor(seg[3], seg[4]);
        if (!job) return json(res, 404, { error: 'No audio for this phrase.' });
        const audio = await job;
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': audio.length, 'Cache-Control': 'private, max-age=600' });
        return res.end(audio);
      }
      // fallback microphone path: a short recorded clip is recognised on the server, then treated as speech
      if (seg[0] === 'api' && seg[1] === 'stt' && seg[2] && req.method === 'POST') {
        const room = hub.get(seg[2]), who = room && room.people.get(url.searchParams.get('pid'));
        if (!who || who.token !== url.searchParams.get('token')) return json(res, 403, { error: 'Join the session first.' });
        if (!speech.canRecognize) return json(res, 501, { error: 'Server speech recognition is not set up. Use Chrome or Edge, or type your message.' });
        if (!room.holds(who) && Date.now() > who.graceUntil) return json(res, 409, { error: 'You do not have the floor.' });
        const audio = await readBody(req, 6 * 1024 * 1024);
        const text = await speech.recognize(audio, req.headers['content-type'] || '', who.speak, speechLocale(who.speak, who.country));
        if (text) room.say(who, text, 'voice');
        return json(res, 200, { text });
      }
      if (seg[0] === 'api') return json(res, 404, { error: 'Not found' });
      if (seg[0] === 'r' && seg[1]) { res.writeHead(302, { Location: `/room.html?code=${encodeURIComponent(seg[1].toUpperCase())}` }); return res.end(); }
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
    wss.handleUpgrade(req, socket, head, (ws) => onSocket(ws, url.searchParams.get('code')));
  });
  function onSocket(ws, code) {
    const room = hub.get(code); let me = null;
    ws.alive = true; ws.on('pong', () => { ws.alive = true; });
    if (!room) { ws.send(JSON.stringify({ type: 'ended', msg: 'This session no longer exists. Ask the organiser for a new link.' })); return ws.close(4004, 'no room'); }
    ws.on('message', (data) => {
      let m; try { m = JSON.parse(data.toString()); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'ping') return ws.send('{"type":"pong"}');
      if (!me) {
        if (m.type !== 'join') return;
        const r = room.join(ws, m);
        if (r.error) return ws.send(JSON.stringify({ type: 'refused', msg: r.error }));
        me = r; return;
      }
      if (room.ended || !room.people.has(me.id)) return;
      switch (m.type) {
        case 'say': { const job = room.say(me, m.text, m.kind === 'voice' ? 'voice' : 'text'); if (job && job.catch) job.catch((e) => log.warn(e.message)); break; }
        case 'interim': room.interim(me, m.text); break;
        case 'floor': if (m.action === 'request') room.requestFloor(me); else room.releaseFloor(me); break;
        case 'move': room.move(me, m.zone); break;
        case 'prefs': room.prefs(me, m); break;
        case 'mod': room.moderate(me, m); break;
        default: break;
      }
    });
    ws.on('close', () => { if (me) room.disconnect(me, ws); });
    ws.on('error', () => { /* close follows */ });
  }
  // drop dead connections so seats and the floor are freed
  const beat = setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch { /* ignore */ } } }, 25000);
  beat.unref?.();
  server.on('close', () => { clearInterval(beat); hub.close(); });
  return { server, hub, wss, translator, speech };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server, translator, speech } = await createApp();
  server.listen(cfg.port, () => {
    console.log(`${cfg.appName} is running on port ${cfg.port}`);
    console.log(`  translation: ${translator.status().map((s) => s.name).join(', ') || 'none (add GOOGLE_API_KEY)'}`);
    console.log(`  server voices: ${speech.tts.map((p) => p.name).join(', ') || 'none (browser voices are used)'}`);
    if (cfg.mock) console.log('  TEST MODE: translations are fake ("[kn] text"). Unset MOCK_TRANSLATE for real use.');
  });
}
