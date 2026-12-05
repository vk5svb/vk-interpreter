import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, delegate, sleep } from './helpers.mjs';
import { mockTranslate } from '../server/providers/mock.js';
import { seatSlots } from '../server/rooms.js';

test('Hindi speaker is read in Kannada, and the reply comes back in Hindi', async () => {
  const app = await startApp();
  const a = delegate(app, { name: 'Asha', country: 'IN', lang: 'hi' }), b = delegate(app, { name: 'Basava', country: 'IN', lang: 'kn' });
  await a.ready; await b.ready;
  a.send({ type: 'say', text: 'नमस्ते', kind: 'text' });
  const heard = await b.wait((m) => m.type === 'utterance');
  assert.equal(heard.tr, '[kn] नमस्ते'); assert.equal(heard.text, 'नमस्ते'); assert.equal(heard.src, 'hi'); assert.equal(heard.lang, 'kn');
  b.send({ type: 'say', text: 'ನಮಸ್ಕಾರ', kind: 'text' });
  assert.equal((await a.wait((m) => m.type === 'utterance' && !m.self)).tr, '[hi] ನಮಸ್ಕಾರ');
  assert.equal((await a.wait((m) => m.type === 'utterance' && m.self)).tr, null, 'the speaker sees their own words untranslated');
  await app.stop();
});

test('a Thai delegate meeting six people who all speak different languages reads every one of them in Thai', async () => {
  const app = await startApp();
  const thai = delegate(app, { name: 'Somchai', country: 'TH', lang: 'th' });
  const others = ['hi', 'kn', 'ja', 'sw', 'ar', 'pt'].map((l, i) => delegate(app, { name: 'P' + i, lang: l }));
  await thai.ready; await Promise.all(others.map((o) => o.ready));
  for (const [i, o] of others.entries()) o.send({ type: 'say', text: 'line ' + i, kind: 'text' });
  await thai.wait(() => thai.of('utterance').length === 6);
  assert.deepEqual(thai.of('utterance').map((u) => u.tr).sort(), [0, 1, 2, 3, 4, 5].map((i) => `[th] line ${i}`));
  assert.deepEqual([...new Set(thai.of('utterance').map((u) => u.src))].sort(), ['ar', 'hi', 'ja', 'kn', 'pt', 'sw']);
  // and when the Thai delegate answers, each of the six gets it in their own language
  thai.send({ type: 'say', text: 'สวัสดี', kind: 'text' });
  const got = await Promise.all(others.map((o) => o.wait((m) => m.type === 'utterance' && m.src === 'th')));
  assert.deepEqual(got.map((g) => g.tr), ['hi', 'kn', 'ja', 'sw', 'ar', 'pt'].map((l) => `[${l}] สวัสดี`));
  await app.stop();
});

test('everyone can see each delegate\'s name, country and language', async () => {
  const app = await startApp();
  const a = delegate(app, { name: 'Asha Verma', country: 'in', lang: 'hi' }), b = delegate(app, { name: 'Kenji', country: 'JP', lang: 'ja', guide: true });
  await a.ready; await b.ready;
  const st = await a.wait((m) => m.type === 'state' && m.people.length === 2);
  const cards = Object.fromEntries(st.people.map((p) => [p.name, p]));
  assert.deepEqual([cards['Asha Verma'].country, cards['Asha Verma'].lang, cards['Asha Verma'].role], ['IN', 'hi', 'delegate']);
  assert.deepEqual([cards.Kenji.country, cards.Kenji.lang, cards.Kenji.role], ['JP', 'ja', 'guide']);
  assert.equal(cards.Kenji.zone, 'registration', 'everyone arrives at registration'); assert.equal(cards.Kenji.token, undefined);
  assert.equal((await delegate(app, { name: '  ', lang: 'hi' }).ready).type, 'refused');
  await app.stop();
});

test('translation runs once per language in the room, not once per listener', async () => {
  const app = await startApp();
  const speaker = delegate(app, { name: 'S', lang: 'en' });
  const langs = ['kn', 'kn', 'kn', 'ta', 'ta', 'ja', 'sw', 'en', 'en'];
  const ds = langs.map((l, i) => delegate(app, { name: 'D' + i, lang: l }));
  await speaker.ready; await Promise.all(ds.map((d) => d.ready));
  speaker.send({ type: 'say', text: 'Welcome, delegates', kind: 'text' });
  const heard = await Promise.all(ds.map((d) => d.wait((m) => m.type === 'utterance')));
  assert.deepEqual(app.provider.calls.map((c) => c.tgt).sort(), ['ja', 'kn', 'sw', 'ta'], 'four languages, four calls, for nine listeners');
  heard.forEach((h, i) => assert.equal(h.tr, langs[i] === 'en' ? null : `[${langs[i]}] Welcome, delegates`));
  speaker.send({ type: 'say', text: 'Welcome, delegates', kind: 'text' }); // the same phrase again is served from the cache
  await ds[0].wait((m) => m.type === 'utterance' && m.id !== heard[0].id);
  assert.equal(app.provider.calls.length, 4);
  await app.stop();
});

test('any room can be entered; you hear the room you are in and can talk to whoever is there', async () => {
  const app = await startApp();
  const a = delegate(app, { name: 'A', lang: 'hi' }), b = delegate(app, { name: 'B', lang: 'kn' }), c = delegate(app, { name: 'C', lang: 'ja' });
  await a.ready; await b.ready; await c.ready;
  for (const room of ['domain-3', 'rtd', 'main-sabha', 'central-vistara']) { b.send({ type: 'move', zone: room }); assert.equal((await b.wait((m) => m.type === 'moved' && m.zone === room)).zone, room); }
  a.send({ type: 'say', text: 'only registration hears this', kind: 'text' });
  await c.wait((m) => m.type === 'utterance'); await sleep(100);
  assert.equal(b.of('utterance').length, 0, 'B is in another room');
  // A walks over to B and they talk
  a.send({ type: 'move', zone: 'central-vistara' }); await a.wait((m) => m.type === 'moved');
  a.send({ type: 'say', text: 'मिलकर खुशी हुई', kind: 'text' });
  assert.equal((await b.wait((m) => m.type === 'utterance')).tr, '[kn] मिलकर खुशी हुई');
  await sleep(100); assert.equal(c.of('utterance').length, 1, 'C stayed behind and does not get it');
  const st = await c.wait((m) => m.type === 'state' && m.people.filter((p) => p.zone === 'central-vistara').length === 2);
  assert.ok(st, 'everyone sees who is in which room');
  b.send({ type: 'move', zone: 'no-such-room' }); await sleep(80); assert.equal(b.of('moved').length, 4);
  await app.stop();
});

test('an exhibition domain explains itself in the visitor\'s language, and a guide can be followed live', async () => {
  const app = await startApp();
  const host = delegate(app, { name: 'Host', lang: 'en', key: 'host-secret' }), guide = delegate(app, { name: 'Guide', lang: 'hi', guide: true }), v = delegate(app, { name: 'Visitor', lang: 'th' }), x = delegate(app, { name: 'X', lang: 'ja' });
  await host.ready; await guide.ready; await v.ready; await x.ready;
  assert.equal(host.me.role, 'host'); assert.equal(guide.me.role, 'guide'); assert.equal(v.me.role, 'delegate');
  assert.equal((await v.wait((m) => m.type === 'about')).id, null, 'nothing written for registration');
  // a delegate cannot set the text
  x.send({ type: 'host', action: 'about', zone: 'domain-2', text: 'spam' }); assert.equal((await x.wait((m) => m.type === 'error')).code, 'forbidden');
  host.send({ type: 'host', action: 'about', zone: 'domain-2', text: 'This domain shows how justice was delivered in village councils.' });
  await sleep(60);
  v.send({ type: 'move', zone: 'domain-2' });
  const first = await v.wait((m) => m.type === 'about' && m.zone === 'domain-2');
  assert.equal(first.text, 'This domain shows how justice was delivered in village councils.'); assert.equal(first.pending, true);
  const done = await v.wait((m) => m.type === 'about' && m.zone === 'domain-2' && m.tr);
  assert.equal(done.tr, '[th] This domain shows how justice was delivered in village councils.'); assert.equal(done.lang, 'th');
  // the guide explains aloud in Hindi; the Thai visitor follows
  guide.send({ type: 'move', zone: 'domain-2' }); await guide.wait((m) => m.type === 'moved');
  guide.send({ type: 'floor', action: 'request' }); await guide.wait((m) => m.type === 'floor' && m.event === 'granted');
  guide.send({ type: 'say', text: 'यह पंचायत की परंपरा है', kind: 'voice' });
  const heard = await v.wait((m) => m.type === 'utterance');
  assert.equal(heard.tr, '[th] यह पंचायत की परंपरा है'); assert.equal(heard.role, 'guide'); assert.equal(heard.kind, 'voice');
  // a visitor arriving later in another language gets the same text in theirs; the first translation is reused
  const before = app.provider.calls.filter((c) => c.tgt === 'th' && c.text.startsWith('This domain')).length;
  const v2 = delegate(app, { name: 'V2', lang: 'th', zone: 'domain-2' }); await v2.ready;
  assert.equal((await v2.wait((m) => m.type === 'about' && m.zone === 'domain-2')).tr, done.tr);
  assert.equal(app.provider.calls.filter((c) => c.tgt === 'th' && c.text.startsWith('This domain')).length, before);
  await app.stop();
});

test('one speaker at a time in a room; the next in line follows', async () => {
  const app = await startApp();
  const a = delegate(app, { name: 'A', lang: 'hi' }), b = delegate(app, { name: 'B', lang: 'kn' });
  await a.ready; await b.ready;
  b.send({ type: 'say', text: 'talking with the microphone off', kind: 'voice' });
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
  assert.ok(await a.wait((m) => m.type === 'state' && m.floors.registration && m.floors.registration.speaker === b.me.id));
  // a speaker who walks away frees the microphone
  b.send({ type: 'move', zone: 'rtd' });
  assert.ok(await a.wait((m) => m.type === 'state' && !m.floors.registration && m.people.some((p) => p.zone === 'rtd')));
  await app.stop();
});

test('host tools need the host key; mute and remove work', async () => {
  const app = await startApp();
  const host = delegate(app, { name: 'Host', lang: 'en', key: 'host-secret' }), a = delegate(app, { name: 'A', lang: 'hi' }), fake = delegate(app, { name: 'Fake', lang: 'en', key: 'wrong' });
  await host.ready; await a.ready; await fake.ready;
  assert.equal(fake.me.role, 'delegate');
  fake.send({ type: 'host', action: 'mute', target: a.me.id }); assert.equal((await fake.wait((m) => m.type === 'error')).code, 'forbidden');
  host.send({ type: 'host', action: 'mute', target: a.me.id }); await a.wait((m) => m.type === 'floor' && m.event === 'ended');
  a.send({ type: 'say', text: 'hello', kind: 'text' }); assert.equal((await a.wait((m) => m.type === 'error' && m.code === 'muted')).code, 'muted');
  host.send({ type: 'host', action: 'remove', target: a.me.id }); await a.wait((m) => m.type === 'removed');
  assert.equal((await app.api('/api/transcript/naveed.main')).status, 403);
  assert.equal((await app.api('/api/transcript/naveed.main?key=host-secret')).status, 200);
  await app.stop();
  const open = await startApp({ hostKey: '' }); // with no host key set, nobody can become a host
  const nobody = delegate(open, { name: 'N', lang: 'en', key: '' }); await nobody.ready; assert.equal(nobody.me.role, 'delegate');
  assert.equal((await open.api('/api/transcript/naveed.main?key=')).status, 403);
  await open.stop();
});

test('a dropped connection resumes the same seat; a private space is separate from the main venue', async () => {
  const app = await startApp();
  const a = delegate(app, { name: 'A', lang: 'hi' }); await a.ready;
  const seat = a.got[0].state.people[0].seat;
  await a.close();
  const a2 = delegate(app, { name: 'A', lang: 'hi', pid: a.me.id, token: a.me.token }); await a2.ready;
  assert.equal(a2.me.id, a.me.id);
  assert.deepEqual(a2.got[0].state.people.find((p) => p.id === a.me.id).seat, seat);
  const r = delegate(app, { name: 'R', lang: 'kn' }, 'rehearsal'); const w = await r.ready;
  assert.equal(w.space, 'naveed.rehearsal'); assert.equal(w.state.people.length, 1);
  await app.stop();
});

test('a failing engine still delivers the original, marked as not translated', async () => {
  const app = await startApp({ provider: mockTranslate({ fail: (s, t) => t.id === 'ta' }) });
  const a = delegate(app, { name: 'A', lang: 'hi' }), b = delegate(app, { name: 'B', lang: 'ta' }), c = delegate(app, { name: 'C', lang: 'kn' });
  await a.ready; await b.ready; await c.ready;
  a.send({ type: 'say', text: 'नमस्ते', kind: 'text' });
  const tb = await b.wait((m) => m.type === 'utterance'), tc = await c.wait((m) => m.type === 'utterance');
  assert.equal(tb.tr, null); assert.equal(tb.failed, 'error'); assert.equal(tb.text, 'नमस्ते');
  assert.equal(tc.tr, '[kn] नमस्ते');
  await app.stop();
});

test('voice audio is made once per language; sample sound and record work', async () => {
  let made = 0;
  const fakeTts = { name: 'fake', init: async () => 1, voiceFor: (l) => (l.id === 'kn' ? { name: 'v', languageCode: 'kn-IN' } : null), synthesize: async (text) => { made++; return Buffer.from('MP3:' + text); } };
  const app = await startApp({ tts: [fakeTts] });
  const a = delegate(app, { name: 'A', lang: 'hi' }), b = delegate(app, { name: 'B', lang: 'kn' }), c = delegate(app, { name: 'C', lang: 'ta' });
  await a.ready; await b.ready; await c.ready;
  a.send({ type: 'say', text: 'नमस्ते, "दोस्तों"', kind: 'text' });
  const hb = await b.wait((m) => m.type === 'utterance'), hc = await c.wait((m) => m.type === 'utterance');
  assert.equal(hb.audio, true); assert.equal(hc.audio, false, 'no server voice for Tamil in this test');
  const [r1, r2] = await Promise.all([app.api(`/api/tts/naveed.main/${hb.id}/kn`), app.api(`/api/tts/naveed.main/${hb.id}/kn`)]);
  assert.equal(r1.status, 200); assert.equal(r1.body, 'MP3:[kn] नमस्ते, "दोस्तों"'); assert.equal(r2.body, r1.body); assert.equal(made, 1);
  assert.equal((await app.api(`/api/tts/naveed.main/${hb.id}/ja`)).status, 404);
  const s = (await app.api('/api/sample/kn')).body; assert.equal(s.audio, true); assert.match(s.text, /^\[kn\] Welcome/);
  assert.match((await app.api('/api/sample/kn/audio')).body, /^MP3:\[kn\] Welcome/);
  assert.equal((await app.api('/api/sample/ta/audio')).status, 404); assert.equal((await app.api('/api/sample/ta')).body.audio, false);
  const csv = (await app.api('/api/transcript/naveed.main?key=host-secret')).body;
  assert.match(csv, /"original","kn","ta"/); assert.match(csv, /"नमस्ते, ""दोस्तों"""/);
  assert.equal((await app.api('/../package.json')).status, 404);
  await app.stop();
});

test('a late arrival gets recent lines translated into their language', async () => {
  const app = await startApp();
  const a = delegate(app, { name: 'A', lang: 'hi' }); await a.ready;
  a.send({ type: 'say', text: 'पहला वाक्य', kind: 'text' }); await a.wait((m) => m.type === 'utterance');
  assert.equal(app.provider.calls.length, 0);
  const late = delegate(app, { name: 'Late', lang: 'ja' }); const w = await late.ready;
  assert.equal(w.history.length, 1); assert.equal(w.history[0].tr, null); assert.equal(w.history[0].old, true);
  const filled = await late.wait((m) => m.type === 'utterance' && m.tr);
  assert.equal(filled.tr, '[ja] पहला वाक्य'); assert.equal(filled.old, true); assert.equal(filled.id, w.history[0].id);
  // changing language later re-translates what is on screen
  late.send({ type: 'prefs', lang: 'th' });
  assert.equal((await late.wait((m) => m.type === 'utterance' && m.lang === 'th')).tr, '[th] पहला वाक्य');
  await app.stop();
});

test('the setup check reports engines, problems and live test translations', async () => {
  const app = await startApp();
  assert.equal((await app.api('/api/check', { method: 'POST', body: '{}' })).status, 403);
  const r = (await app.api('/api/check', { method: 'POST', body: JSON.stringify({ key: 'host-secret' }) })).body;
  assert.equal(r.tests.length, 5); assert.equal(r.tests[1].out, '[kn] नमस्ते, आप कैसे हैं?'); assert.equal(r.tests[1].engine, 'mock');
  assert.ok(r.voices.every((v) => v.engine === null)); assert.ok(Array.isArray(r.problems));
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
