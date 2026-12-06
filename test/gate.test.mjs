import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { Gate, TICKET_MS } from '../server/gate.js';
import { cfg } from '../server/config.js';
import { startApp, delegate, sleep } from './helpers.mjs';

test('defaults: no mobile number asked, visitor gate on, one person per phone', () => {
  assert.equal(cfg.requirePhone, false); assert.equal(cfg.visitorGate, true); assert.equal(cfg.oneDevice, true); assert.equal(cfg.gateSeconds, 30);
});

test('gate codes: valid while fresh, dead after a couple of minutes, impossible to forge', () => {
  const g = new Gate('secret', 30000), t0 = Date.parse('2026-12-06T10:00:00Z');
  const code = g.token(t0);
  assert.equal(g.checkToken(code, t0), true);
  assert.equal(g.checkToken(code, t0 + 100e3), true, 'still valid 100 seconds later');
  assert.equal(g.checkToken(code, t0 + 200e3), false, 'dead after more than 2.5 minutes: a forwarded link stops working');
  assert.equal(g.checkToken(g.token(t0 + 60e3), t0), false, 'a code from the future is no good');
  assert.equal(g.checkToken(code.replace(/.$/, (c) => (c === 'a' ? 'b' : 'a')), t0), false, 'tampered');
  assert.equal(g.checkToken('', t0), false); assert.equal(g.checkToken('1.2', t0), false); assert.equal(g.checkToken(null, t0), false);
  assert.equal(new Gate('other', 30000).checkToken(code, t0), false, 'a code made with another secret');
  assert.notEqual(g.token(t0), g.token(t0 + 31e3), 'the code changes');
  const tk = g.ticket(t0);
  assert.equal(g.checkTicket(tk, t0 + 60e3), true); assert.equal(g.checkTicket(tk, t0 + TICKET_MS + 1000), false, 'a ticket runs out');
  assert.equal(g.checkTicket(code, t0), false, 'a code is not a ticket'); assert.equal(g.checkToken(tk, t0), false, 'a ticket is not a code');
  assert.equal(g.checkTicket(`${t0 + 99 * TICKET_MS}.${g.mac('k' + (t0 + 99 * TICKET_MS))}`, t0), false, 'a ticket made to last for ever is refused');
});

test('a visitor cannot come in by a plain link, only by scanning the live code', async () => {
  const app = await startApp({ gate: true });
  const visitor = (extra = {}) => delegate(app, { name: 'Vis', lang: 'en', role: 'visitor', ...extra });
  assert.equal(app.hub.gateOn(), true);
  let r = await visitor().ready; assert.equal(r.type, 'refused'); assert.equal(r.code, 'gate'); assert.match(r.msg, /scanning the QR code/);
  r = await visitor({ ticket: 'made-up' }).ready; assert.equal(r.code, 'gate');
  assert.equal((await app.api('/api/config')).body.limits.visitorGate, true);
  // the gate screen is for organisers only
  assert.equal((await app.api('/api/gate')).status, 403); assert.equal((await app.api('/api/gate?key=wrong')).status, 403);
  const g = (await app.api('/api/gate?key=host-secret')).body;
  assert.equal(g.on, true); assert.equal(g.every, 30); assert.match(g.android.url, /\?as=visitor&d=android&t=\d+\./); assert.match(g.ios.url, /d=ios&t=/); assert.match(g.android.svg, /^<svg/);
  // scan -> ticket -> welcome
  const t = new URL(g.android.url).searchParams.get('t');
  const e = await app.api('/api/gate/enter?t=' + encodeURIComponent(t)); assert.equal(e.status, 200); assert.ok(e.body.ticket);
  r = await visitor({ ticket: e.body.ticket }).ready; assert.equal(r.type, 'welcome');
  assert.equal((await app.api('/api/gate/enter?t=1.abcdefghijklmnopqrstuv')).status, 403);
  assert.equal((await app.api('/api/gate/enter')).status, 403);
  // a ticket is not tied to a person: two visitors can scan one live code one after the other (a queue), each gets their own
  const e2 = await app.api('/api/gate/enter?t=' + encodeURIComponent(t)); assert.equal((await visitor({ ticket: e2.body.ticket }).ready).type, 'welcome');
  // the picture of the code is only for organisers
  assert.equal((await app.api('/api/qr?as=visitor&d=ios')).status, 403);
  const qr = await app.api('/api/qr?as=visitor&d=ios&key=host-secret'); assert.equal(qr.status, 200); assert.match(qr.res.headers.get('x-join-url'), /as=visitor&d=ios&t=/); assert.equal(qr.res.headers.get('cache-control'), 'no-store');
  // delegates, guides and organisers are not affected by the gate
  assert.equal((await delegate(app, { name: 'D', lang: 'hi' }).ready).type, 'welcome');
  assert.equal((await delegate(app, { name: 'G', lang: 'en', role: 'guide', charge: 'rtd', pass: 'Jai Jinendra' }).ready).type, 'welcome');
  assert.equal((await delegate(app, { name: 'H', lang: 'en', role: 'visitor', key: 'host-secret' }).ready).type, 'welcome');
  assert.equal((await app.api('/api/qr')).status, 200, 'codes for delegates and rooms are still open');
  await app.stop();
});

test('an old code no longer opens the gate (short codes for the test)', async () => {
  const app = await startApp({ gate: true, gateSeconds: 1 });
  const g = (await app.api('/api/gate?key=host-secret')).body, t = new URL(g.android.url).searchParams.get('t');
  assert.equal((await app.api('/api/gate/enter?t=' + encodeURIComponent(t))).status, 200);
  await sleep(6500);
  assert.equal((await app.api('/api/gate/enter?t=' + encodeURIComponent(t))).status, 403, 'a forwarded link has died');
  const g2 = (await app.api('/api/gate?key=host-secret')).body; assert.notEqual(g2.android.url, g.android.url);
  assert.equal((await app.api('/api/gate/enter?t=' + encodeURIComponent(new URL(g2.android.url).searchParams.get('t')))).status, 200);
  await app.stop();
});

test('the gate is off without a host key, and the setup check says so', async () => {
  const app = await startApp({ gate: true, hostKey: '' });
  assert.equal(app.hub.gateOn(), false);
  assert.equal((await app.api('/api/gate')).body.on, false);
  assert.equal((await app.api('/api/gate/enter')).body.off, true);
  assert.equal((await delegate(app, { name: 'V', lang: 'en', role: 'visitor' }).ready).type, 'welcome', 'visitors can enter by link when the gate is off');
  assert.ok(app.problems().some((p) => p.name === 'gate' && /HOST_KEY/.test(p.fix)));
  await app.stop();
});

test('one phone, one person: a second person cannot enter from a phone that is in use', async () => {
  const app = await startApp({ requirePhone: false });
  const as = (device, extra = {}) => delegate(app, { name: 'P' + device, lang: 'en', role: 'visitor', device, ...extra });
  const a = as('phone-1'); assert.equal((await a.ready).type, 'welcome');
  const b = as('phone-1', { name: 'Second person' }); const rb = await b.ready;
  assert.equal(rb.type, 'refused'); assert.equal(rb.code, 'device'); assert.match(rb.msg, /One phone, one person/);
  assert.equal((await as('phone-1', { phone: '9820134567' }).ready).code, 'device', 'a different number does not help');
  assert.equal((await as('phone-2').ready).type, 'welcome', 'another phone is fine');
  assert.equal(app.hub.get('naveed.main').countOnline(), 2);
  // the first person leaves: the phone is free again
  a.send({ type: 'leave' }); await a.wait((m) => m.type === 'left');
  assert.equal((await as('phone-1', { name: 'Second person' }).ready).type, 'welcome');
  await app.stop();
});

test('one phone, one person: an earlier person who is gone does not block the phone, and a page reload carries on', async () => {
  const app = await startApp({ requirePhone: false });
  const as = (device, extra = {}) => delegate(app, { name: 'P', lang: 'en', role: 'visitor', device, ...extra });
  const a = as('phone-9'); const wa = await a.ready; assert.equal(wa.type, 'welcome');
  await a.close(); await sleep(150);                       // the tab was closed: no longer online
  const b = as('phone-9', { name: 'Next' }); assert.equal((await b.ready).type, 'welcome', 'the seat of a person who left is free');
  const room = app.hub.get('naveed.main'); assert.equal([...room.people.values()].filter((p) => p.device === 'phone-9').length, 1, 'and there is only one person left on this phone');
  // the same person after a page reload (same id and token): back in, not a second person
  const c = as('phone-9', { pid: b.me.id, token: b.me.token });
  assert.equal((await c.ready).type, 'welcome'); assert.equal(c.me.id, b.me.id);
  await app.stop();
});

test('one phone, one person: the browser cookie the server sets counts too, and organisers are exempt', async () => {
  const app = await startApp({ requirePhone: false });
  let cookie = '';
  const come = (device, extra = {}) => new Promise((res) => {
    const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws?venue=naveed&space=main`, { headers: cookie ? { Cookie: cookie } : {} });
    ws.on('upgrade', (r) => { const c = r.headers['set-cookie']; if (c && !cookie) cookie = c[0].split(';')[0]; });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', role: 'visitor', name: 'V', lang: 'en', device, ...extra })));
    ws.on('message', (d) => { const m = JSON.parse(d); if (['welcome', 'refused', 'waiting'].includes(m.type)) res({ m, ws }); });
  });
  const one = await come('fresh-id-1'); assert.equal(one.m.type, 'welcome');
  const two = await come('fresh-id-2'); // new browser id (cleared storage) but the same cookie: still the same phone
  assert.equal(two.m.type, 'refused'); assert.equal(two.m.code, 'device');
  cookie = ''; const three = await come('fresh-id-3'); assert.equal(three.m.type, 'welcome', 'a different browser');
  // organisers may open several tabs
  const h1 = await delegate(app, { name: 'H1', lang: 'en', role: 'visitor', key: 'host-secret', device: 'org' }).ready, h2 = await delegate(app, { name: 'H2', lang: 'en', role: 'visitor', key: 'host-secret', device: 'org' }).ready;
  assert.equal(h1.type, 'welcome'); assert.equal(h2.type, 'welcome');
  for (const x of [one, two, three]) x.ws.terminate();
  await app.stop();
});

test('asking for a mobile number is off unless switched on', async () => {
  const app = await startApp({ requirePhone: false });
  assert.equal((await app.api('/api/config')).body.limits.requirePhone, false);
  assert.equal((await delegate(app, { name: 'NoNumber', lang: 'en', role: 'delegate', phone: '' }).ready).type, 'welcome');
  await app.stop();
});
