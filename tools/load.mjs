// Load check: many pretend visitors on one server. Usage:
//   MOCK_TRANSLATE=1 MAX_PEOPLE=20000 DATA_DIR= node server/index.js      (in one window)
//   node tools/load.mjs 3000 http://localhost:3000                        (in another)
// Most people stand in one hall and listen while a guide speaks; the rest walk between rooms.
// Reports how long a phrase takes to reach everyone, and how many arrive.
import { WebSocket } from 'ws';
import { testPhone } from '../server/phone.js';
const N = +process.argv[2] || 1000, base = (process.argv[3] || 'http://localhost:3000').replace(/^http/, 'ws'), SECONDS = +process.argv[4] || 30;
const LANGS = ['hi', 'kn', 'ta', 'th', 'ja', 'sw', 'ar', 'es'], ROOMS = ['registration', 'introduction', 'domain-1', 'domain-2', 'domain-3', 'central-vistara', 'rtd'];
const lat = []; let got = 0, states = 0, bytes = 0, open = 0, failed = 0;
const join = (i, extra) => new Promise((res) => {
  const ws = new WebSocket(`${base}/ws?venue=naveed&space=main`);
  ws.on('open', () => ws.send(JSON.stringify({ type: 'join', role: 'visitor', name: `Visitor ${i}`, lang: LANGS[i % LANGS.length], phone: testPhone(i), device: `load-${i}`, zone: i % 10 < 6 ? 'main-sabha' : ROOMS[i % ROOMS.length], ...extra })));
  ws.on('message', (d) => {
    bytes += d.length; const m = JSON.parse(d);
    if (m.type === 'welcome') { open++; res(ws); }
    else if (m.type === 'refused' || m.type === 'waiting') { failed++; res(null); }
    else if (m.type === 'utterance' && !m.self) { got++; lat.push(Date.now() - m.ts); }
    else if (m.type === 'state') states++;
  });
  ws.on('error', () => { failed++; res(null); });
});
console.log(`connecting ${N} people…`); const t0 = Date.now(), all = [];
for (let i = 0; i < N; i += 100) all.push(...await Promise.all(Array.from({ length: Math.min(100, N - i) }, (_, k) => join(i + k))));
console.log(`in: ${open}, refused or failed: ${failed}, took ${((Date.now() - t0) / 1000).toFixed(1)} s`);
const guide = await join(N + 1, { role: 'guide', pass: process.env.GUIDE_PASS || 'Jai Jinendra', charge: 'main-sabha', name: 'Guide', lang: 'en' });
const inHall = all.filter((_, i) => i % 10 < 6).length; let said = 0;
got = 0; lat.length = 0; bytes = 0; states = 0;
const speak = setInterval(() => { guide.send(JSON.stringify({ type: 'say', kind: 'text', text: `Welcome to the main hall, this is sentence number ${++said} of the talk.` })); }, 2000);
const walk = setInterval(() => { for (let k = 0; k < Math.max(1, N / 200); k++) { const w = all[Math.floor(Math.random() * all.length)]; if (w && w.readyState === 1) w.send(JSON.stringify({ type: 'move', zone: ROOMS[Math.floor(Math.random() * ROOMS.length)] })); } }, 1000);
await new Promise((r) => setTimeout(r, SECONDS * 1000)); clearInterval(speak); clearInterval(walk); await new Promise((r) => setTimeout(r, 3000));
lat.sort((a, b) => a - b); const pct = (p) => lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] ?? 0;
console.log(`phrases spoken: ${said}; deliveries: ${got} (about ${Math.round(got / Math.max(1, said))} listeners each, ${inHall} started in the hall)`);
console.log(`time to reach a listener: half within ${pct(0.5)} ms, 95% within ${pct(0.95)} ms, slowest ${pct(1)} ms`);
console.log(`venue updates received: ${states}; data sent by the server: ${(bytes / 1e6 / SECONDS).toFixed(2)} MB per second`);
process.exit(0);
