import { WebSocket } from 'ws';
import { createApp } from '../server/index.js';
import { Translator } from '../server/translate.js';
import { Speech } from '../server/speech.js';
import { mockTranslate } from '../server/providers/mock.js';
import { cfg } from '../server/config.js';
import { testPhone } from '../server/phone.js';

const quiet = { info() {}, warn() {}, log() {} };
let phones = 0;
export async function startApp({ provider = mockTranslate(), providers = null, tts = [], hostKey = 'host-secret', dataDir = null, gate = false, requirePhone = true, gateSeconds = 30 } = {}) {
  cfg.hostKey = hostKey; cfg.visitorGate = gate; cfg.requirePhone = requirePhone; cfg.gateSeconds = gateSeconds; cfg.oneDevice = true; // tests turn the visitor gate on only where they test it
  const translator = new Translator(providers || [provider], { log: quiet }), speech = new Speech({ tts, log: quiet });
  const app = await createApp({ engines: { translator, speech }, log: quiet, dataDir });
  await new Promise((r) => app.server.listen(0, r));
  const port = app.server.address().port, base = `http://127.0.0.1:${port}`;
  const api = async (path, opts) => { const r = await fetch(base + path, opts); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text(), res: r }; };
  const stop = () => new Promise((r) => { for (const c of app.wss.clients) c.terminate(); app.server.close(r); });
  return { ...app, provider, port, base, api, stop };
}

/** A simulated delegate: connects, joins, and records every message it receives. */
export function delegate(app, join, space = 'main') {
  const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws?venue=naveed&space=${space}`), got = [], waiters = [];
  const d = {
    ws, got, me: null,
    send: (o) => ws.send(JSON.stringify(o)),
    /** Resolves with the first message (already received or future) matching the test. */
    wait(test, ms = 2000) {
      const hit = got.find(test); if (hit) return Promise.resolve(hit);
      return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timed out waiting for message; got: ' + got.map((g) => g.type).join(','))), ms); waiters.push({ test, res: (m) => { clearTimeout(t); res(m); } }); });
    },
    of: (type) => got.filter((m) => m.type === type),
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
  // The server sends a room's people in full on arrival and as changes afterwards. Tests read the merged list as m.people.
  let roomNow = [];
  const merge = (m) => {
    const st = m.type === 'welcome' ? m.state : m.type === 'state' ? m : null; if (!st) return;
    if (st.people) roomNow = st.people.slice();
    else if (st.up || st.gone) { roomNow = roomNow.filter((p) => !(st.gone || []).includes(p.id)); for (const c of st.up || []) { const i = roomNow.findIndex((p) => p.id === c.id); if (i >= 0) roomNow[i] = c; else roomNow.push(c); } st.people = roomNow.slice(); }
  };
  ws.on('message', (data) => { const m = JSON.parse(data.toString()); merge(m); got.push(m); for (const w of waiters.slice()) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); } });
  // unless a test says otherwise, people enter as delegates with the right pass
  const who = { role: 'delegate', ...join }; if (who.role !== 'visitor' && who.pass === undefined) who.pass = 'Jai Jinendra';
  if (who.phone === undefined) who.phone = testPhone(phones++); // everyone has their own mobile number unless a test says otherwise
  d.ready = new Promise((res, rej) => { ws.once('open', () => { d.send({ type: 'join', ...who }); d.wait((m) => m.type === 'welcome' || m.type === 'refused' || m.type === 'waiting').then((m) => { if (m.type === 'welcome') d.me = m.you; res(m); }, rej); }); ws.once('error', rej); });
  return d;
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
