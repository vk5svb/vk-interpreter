import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, delegate, sleep } from './helpers.mjs';
import { mockTranslate } from '../server/providers/mock.js';
import { seatSlots } from '../server/rooms.js';

const newRoom = async (app, body = {}) => (await app.api('/api/rooms', { method: 'POST', body: JSON.stringify({ name: 'Test', ...body }) })).body;

test('Hindi speaker is heard in Kannada, and the reply comes back in Hindi', async () => {
  const app = await startApp(); const { code } = await newRoom(app);
  const a = delegate(app, code, { name: 'Asha', country: 'IN', speak: 'hi', listen: 'hi' });
  const b = delegate(app, code, { name: 'Basava', country: 'IN', speak: 'kn', listen: 'kn' });
  await a.ready; await b.ready;
  a.send({ type: 'say', text: 'नमस्ते', kind: 'text' });
  const heard = await b.wait((m) => m.type === 'utterance');
  assert.equal(heard.tr, '[kn] नमस्ते'); assert.equal(heard.text, 'नमस्ते'); assert.equal(heard.src, 'hi'); assert.equal(heard.lang, 'kn');
  b.send({ type: 'say', text: 'ನಮಸ್ಕಾರ', kind: 'text' });
  const back = await a.wait((m) => m.type === 'utterance' && !m.self);
  assert.equal(back.tr, '[hi] ನಮಸ್ಕಾರ');
  const own = await a.wait((m) => m.type === 'utterance' && m.self);
  assert.equal(own.tr, null, 'the speaker sees their own words untranslated');
  await app.stop();
});

test('translation runs once per language in the room, not once per listener', async () => {
  const app = await startApp(); const { code } = await newRoom(app);
  const speaker = delegate(app, code, { name: 'S', speak: 'en', listen: 'en' });
  const langs = ['kn', 'kn', 'kn', 'ta', 'ta', 'ja', 'sw', 'en', 'en'];
  const ds = langs.map((l, i) => delegate(app, code, { name: 'D' + i, speak: l, listen: l }));
  await speaker.ready; await Promise.all(ds.map((d) => d.ready));
  speaker.send({ type: 'say', text: 'Welcome, delegates', kind: 'text' });
  const heard = await Promise.all(ds.map((d) => d.wait((m) => m.type === 'utterance')));
  assert.deepEqual(app.provider.calls.map((c) => c.tgt).sort(), ['ja', 'kn', 'sw', 'ta'], 'four languages, four calls, for nine listeners');
  heard.forEach((h, i) => assert.equal(h.tr, langs[i] === 'en' ? null : `[${langs[i]}] Welcome, delegates`));
  // the same phrase again is served from the cache
  speaker.send({ type: 'say', text: 'Welcome, delegates', kind: 'text' });
  await ds[0].wait((m) => m.type === 'utterance' && m.id !== heard[0].id);
  assert.equal(app.provider.calls.length, 4);
  await app.stop();
});

test('zones are separate channels', async () => {
  const app = await startApp(); const { code } = await newRoom(app);
  const a = delegate(app, code, { name: 'A', speak: 'hi', listen: 'hi' });
  const b = delegate(app, code, { name: 'B', speak: 'kn', listen: 'kn' });
  await a.ready; await b.ready;
  b.send({ type: 'move', zone: 'rtd' });
  const moved = await b.wait((m) => m.type === 'moved'); assert.equal(moved.zone, 'rtd');
  a.send({ type: 'say', text: 'only the main hall hears this', kind: 'text' });
  await a.wait((m) => m.type === 'utterance');
  await sleep(120);
  assert.equal(b.of('utterance').length, 0);
  assert.equal(app.provider.calls.length, 0, 'nobody needed a translation');
  await app.stop();
});

test('open floor: one speaker at a time, the next in the queue follows', async () => {
  const app = await startApp(); const { code } = await newRoom(app);
  const a = delegate(app, code, { name: 'A', speak: 'hi', listen: 'hi' }), b = delegate(app, code, { name: 'B', speak: 'kn', listen: 'kn' });
  await a.ready; await b.ready;
  b.send({ type: 'say', text: 'talking without the floor', kind: 'voice' });
  assert.equal((await b.wait((m) => m.type === 'error')).code, 'floor');
  a.send({ type: 'floor', action: 'request' });
  assert.equal((await a.wait((m) => m.type === 'floor')).event, 'granted');
  b.send({ type: 'floor', action: 'request' });
  assert.equal((await b.wait((m) => m.type === 'floor')).event, 'queued');
  a.send({ type: 'interim', text: 'नम' });
  assert.equal((await b.wait((m) => m.type === 'interim')).text, 'नम');
  a.send({ type: 'say', text: 'नमस्ते', kind: 'voice' });
  assert.equal((await b.wait((m) => m.type === 'utterance')).kind, 'voice');
  a.send({ type: 'floor', action: 'release' });
  assert.equal((await b.wait((m) => m.type === 'floor' && m.event === 'granted')).event, 'granted');
  const st = await a.wait((m) => m.type === 'state' && m.floors['main-sabha'] && m.floors['main-sabha'].speaker === b.me.id);
  assert.ok(st);
  await app.stop();
});

test('moderated room: only the moderator gives the floor; mute and remove work', async () => {
  const app = await startApp(); const { code, modKey } = await newRoom(app, { mode: 'moderated' });
  const mod = delegate(app, code, { name: 'Chair', speak: 'en', listen: 'en', key: modKey });
  const a = delegate(app, code, { name: 'A', speak: 'hi', listen: 'hi' });
  await mod.ready; await a.ready;
  assert.equal(mod.me.role, 'mod'); assert.equal(a.me.role, 'delegate');
  a.send({ type: 'floor', action: 'request' });
  assert.equal((await a.wait((m) => m.type === 'floor')).event, 'queued');
  a.send({ type: 'mod', action: 'grant', target: a.me.id });
  assert.equal((await a.wait((m) => m.type === 'error')).code, 'forbidden');
  mod.send({ type: 'mod', action: 'grant', target: a.me.id });
  assert.equal((await a.wait((m) => m.type === 'floor' && m.event === 'granted')).event, 'granted');
  mod.send({ type: 'mod', action: 'mute', target: a.me.id });
  await a.wait((m) => m.type === 'floor' && m.event === 'revoked');
  a.send({ type: 'say', text: 'hello', kind: 'text' });
  assert.equal((await a.wait((m) => m.type === 'error' && m.code === 'muted')).code, 'muted');
  mod.send({ type: 'mod', action: 'remove', target: a.me.id });
  await a.wait((m) => m.type === 'removed');
  await app.stop();
});

test('invite-only access, personal invite links are single use', async () => {
  const app = await startApp(); const { code, modKey } = await newRoom(app, { access: 'invite' });
  const mod = delegate(app, code, { name: 'Chair', speak: 'en', listen: 'en', key: modKey }); await mod.ready;
  const stranger = delegate(app, code, { name: 'X', speak: 'hi', listen: 'hi' });
  assert.equal((await stranger.ready).type, 'refused');
  mod.send({ type: 'mod', action: 'invite', name: 'H.E. Tanaka', country: 'jp', speak: 'ja' });
  const { token } = await mod.wait((m) => m.type === 'invite');
  const guest = delegate(app, code, { name: 'someone else', invite: token }); await guest.ready;
  assert.equal(guest.me.name, 'H.E. Tanaka'); assert.equal(guest.me.speak, 'ja'); assert.equal(guest.me.country, 'JP');
  const again = delegate(app, code, { name: 'copy', invite: token });
  assert.equal((await again.ready).type, 'refused');
  await app.stop();
});

test('a dropped connection can resume the same seat', async () => {
  const app = await startApp(); const { code } = await newRoom(app);
  const a = delegate(app, code, { name: 'A', speak: 'hi', listen: 'hi' }); await a.ready;
  const seat = a.got[0].state.people[0].seat;
  await a.close();
  const a2 = delegate(app, code, { name: 'A', speak: 'hi', listen: 'hi', pid: a.me.id, token: a.me.token }); await a2.ready;
  assert.equal(a2.me.id, a.me.id);
  assert.deepEqual(a2.got[0].state.people.find((p) => p.id === a.me.id).seat, seat);
  await app.stop();
});

test('a failing engine still delivers the original, marked as not translated', async () => {
  const app = await startApp({ provider: mockTranslate({ fail: (s, t) => t.id === 'ta' }) }); const { code } = await newRoom(app);
  const a = delegate(app, code, { name: 'A', speak: 'hi', listen: 'hi' }), b = delegate(app, code, { name: 'B', speak: 'ta', listen: 'ta' }), c = delegate(app, code, { name: 'C', speak: 'kn', listen: 'kn' });
  await a.ready; await b.ready; await c.ready;
  a.send({ type: 'say', text: 'नमस्ते', kind: 'text' });
  const tb = await b.wait((m) => m.type === 'utterance'), tc = await c.wait((m) => m.type === 'utterance');
  assert.equal(tb.tr, null); assert.equal(tb.failed, 'error'); assert.equal(tb.text, 'नमस्ते');
  assert.equal(tc.tr, '[kn] नमस्ते');
  await app.stop();
});

test('voice audio is made once per language and the record downloads for the moderator only', async () => {
  let made = 0;
  const fakeTts = { name: 'fake', init: async () => 1, voiceFor: (l) => (l.id === 'kn' ? { name: 'v', languageCode: 'kn-IN' } : null), synthesize: async (text) => { made++; return Buffer.from('MP3:' + text); } };
  const app = await startApp({ tts: [fakeTts] }); const { code, modKey } = await newRoom(app);
  const a = delegate(app, code, { name: 'A', speak: 'hi', listen: 'hi' }), b = delegate(app, code, { name: 'B', speak: 'kn', listen: 'kn' }), c = delegate(app, code, { name: 'C', speak: 'ta', listen: 'ta' });
  await a.ready; await b.ready; await c.ready;
  a.send({ type: 'say', text: 'नमस्ते, "दोस्तों"', kind: 'text' });
  const hb = await b.wait((m) => m.type === 'utterance'), hc = await c.wait((m) => m.type === 'utterance');
  assert.equal(hb.audio, true); assert.equal(hc.audio, false, 'no server voice for Tamil in this test');
  const [r1, r2] = await Promise.all([app.api(`/api/tts/${code}/${hb.id}/kn`), app.api(`/api/tts/${code}/${hb.id}/kn`)]);
  assert.equal(r1.status, 200); assert.equal(r1.body, 'MP3:[kn] नमस्ते, "दोस्तों"'); assert.equal(r2.body, r1.body); assert.equal(made, 1);
  assert.equal((await app.api(`/api/tts/${code}/${hb.id}/ja`)).status, 404);
  assert.equal((await app.api(`/api/rooms/${code}/transcript`)).status, 403);
  const csv = (await app.api(`/api/rooms/${code}/transcript?key=${modKey}`)).body;
  assert.match(csv, /"original","kn","ta"/); assert.match(csv, /"नमस्ते, ""दोस्तों"""/);
  assert.equal((await app.api('/api/rooms/NOPE1')).status, 404);
  assert.equal((await app.api('/../package.json')).status, 404);
  await app.stop();
});

test('seats stay inside the room and fill from the focus point', () => {
  const zone = { rect: [79.4, 23.3, 134.3, 51.6], seatRect: [86, 27.5, 116.5, 48], focus: [117.5, 37.6], spacing: 2 };
  const s = seatSlots(zone);
  assert.ok(s.length >= 150);
  assert.ok(s.every(([x, z]) => x >= 86 && x <= 116.5 && z >= 27.5 && z <= 48));
  assert.ok(s[0][0] > 114, 'first seat is at the front, near the stage');
  assert.equal(new Set(s.map((p) => p.join())).size, s.length);
});

test('a late joiner gets recent lines translated into their language', async () => {
  const app = await startApp(); const { code } = await newRoom(app);
  const a = delegate(app, code, { name: 'A', speak: 'hi', listen: 'hi' }); await a.ready;
  a.send({ type: 'say', text: 'पहला वाक्य', kind: 'text' }); await a.wait((m) => m.type === 'utterance');
  assert.equal(app.provider.calls.length, 0);
  const late = delegate(app, code, { name: 'Late', speak: 'ja', listen: 'ja' }); const w = await late.ready;
  assert.equal(w.history.length, 1); assert.equal(w.history[0].tr, null); assert.equal(w.history[0].old, true);
  const filled = await late.wait((m) => m.type === 'utterance' && m.tr);
  assert.equal(filled.tr, '[ja] पहला वाक्य'); assert.equal(filled.old, true); assert.equal(filled.id, w.history[0].id);
  await app.stop();
});
