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
  const a = delegate(app, { name: 'Asha Verma', country: 'in', lang: 'hi' }), b = delegate(app, { name: 'Kenji', country: 'JP', lang: 'ja', role: 'guide' });
  await a.ready; await b.ready;
  const st = await a.wait((m) => m.type === 'state' && m.people?.length === 2);
  const cards = Object.fromEntries(st.people.map((p) => [p.name, p]));
  assert.deepEqual([cards['Asha Verma'].country, cards['Asha Verma'].lang, cards['Asha Verma'].role], ['IN', 'hi', 'delegate']);
  assert.deepEqual([cards.Kenji.country, cards.Kenji.lang, cards.Kenji.role], ['JP', 'ja', 'guide']);
  assert.equal(cards.Kenji.zone, 'registration', 'everyone arrives at registration'); assert.equal(cards.Kenji.token, undefined);
  assert.equal(cards.Kenji.avatar, 'flag'); assert.equal(cards['Asha Verma'].can, true);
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
  const st = await c.wait((m) => m.type === 'state' && m.rooms?.['central-vistara']?.n === 2 && m.rooms.registration.n === 1);
  assert.ok(st, 'everyone sees how many people are in which room');
  assert.ok(await a.wait((m) => m.type === 'state' && m.people?.length === 2 && m.people.every((p) => p.zone === 'central-vistara')), 'and the people of the room they are in');
  b.send({ type: 'move', zone: 'no-such-room' }); await sleep(80); assert.equal(b.of('moved').length, 4);
  await app.stop();
});

test('an exhibition domain explains itself in the visitor\'s language, and a guide can be followed live', async () => {
  const app = await startApp();
  const host = delegate(app, { name: 'Host', lang: 'en', key: 'host-secret' }), guide = delegate(app, { name: 'Guide', lang: 'hi', role: 'guide' }), v = delegate(app, { name: 'Visitor', lang: 'th', role: 'visitor' }), x = delegate(app, { name: 'X', lang: 'ja' });
  await host.ready; await guide.ready; await v.ready; await x.ready;
  assert.equal(host.me.role, 'host'); assert.equal(guide.me.role, 'guide'); assert.equal(v.me.role, 'visitor');
  assert.equal((await v.wait((m) => m.type === 'about')).id, null, 'nothing written for registration');
  // a delegate cannot set the text
  x.send({ type: 'guide', action: 'about', zone: 'domain-2', text: 'spam' }); assert.equal((await x.wait((m) => m.type === 'error')).code, 'forbidden');
  host.send({ type: 'guide', action: 'about', zone: 'domain-2', text: 'This domain shows how justice was delivered in village councils.' });
  await sleep(60);
  v.send({ type: 'move', zone: 'domain-2' });
  const first = await v.wait((m) => m.type === 'about' && m.zone === 'domain-2');
  assert.equal(first.text, 'This domain shows how justice was delivered in village councils.'); assert.equal(first.pending, true);
  const done = await v.wait((m) => m.type === 'about' && m.zone === 'domain-2' && m.tr);
  assert.equal(done.tr, '[th] This domain shows how justice was delivered in village councils.'); assert.equal(done.lang, 'th');
  // the guide explains aloud in Hindi; the Thai visitor follows
  guide.send({ type: 'guide', action: 'charge', zone: 'domain-2' }); await guide.wait((m) => m.type === 'moved' && m.zone === 'domain-2'); // taking charge of a room also walks the guide there
  guide.send({ type: 'floor', action: 'request' }); await guide.wait((m) => m.type === 'floor' && m.event === 'granted');
  guide.send({ type: 'say', text: 'यह पंचायत की परंपरा है', kind: 'voice' });
  const heard = await v.wait((m) => m.type === 'utterance');
  assert.equal(heard.tr, '[th] यह पंचायत की परंपरा है'); assert.equal(heard.role, 'guide'); assert.equal(heard.kind, 'voice');
  // a visitor arriving later in another language gets the same text in theirs; the first translation is reused
  const before = app.provider.calls.filter((c) => c.tgt === 'th' && c.text.startsWith('This domain')).length;
  const v2 = delegate(app, { name: 'V2', lang: 'th', role: 'visitor', zone: 'domain-2' }); await v2.ready;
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
  assert.ok(await a.wait((m) => m.type === 'state' && m.floors?.registration?.speaker === b.me.id));
  // a speaker who walks away frees the microphone
  b.send({ type: 'move', zone: 'rtd' });
  assert.ok(await a.wait((m) => m.type === 'state' && m.people && !m.floors.registration && !m.people.some((p) => p.id === b.me.id)), 'the room B left sees the microphone free and B gone');
  assert.ok(await a.wait((m) => m.type === 'state' && m.rooms?.rtd?.n === 1), 'and everyone sees one person in the round table room');
  await app.stop();
});

test('the organiser host key gives guide powers everywhere, plus remove and the record', async () => {
  const app = await startApp();
  const host = delegate(app, { name: 'Host', lang: 'en', key: 'host-secret' }), a = delegate(app, { name: 'A', lang: 'hi' }), fake = delegate(app, { name: 'Fake', lang: 'en', key: 'wrong' });
  await host.ready; await a.ready; await fake.ready;
  assert.equal(fake.me.role, 'delegate');
  fake.send({ type: 'guide', action: 'mute', target: a.me.id }); assert.equal((await fake.wait((m) => m.type === 'error')).code, 'forbidden');
  host.send({ type: 'guide', action: 'mute', target: a.me.id }); await a.wait((m) => m.type === 'notice' && /muted you/.test(m.msg));
  a.send({ type: 'say', text: 'hello', kind: 'text' }); assert.equal((await a.wait((m) => m.type === 'error' && m.code === 'muted')).code, 'muted');
  host.send({ type: 'guide', action: 'remove', target: a.me.id }); await a.wait((m) => m.type === 'removed');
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

test('three kinds of people: visitors walk in, delegates and guides need the pass', async () => {
  const app = await startApp();
  const v = delegate(app, { name: 'Vis', lang: 'th', role: 'visitor' }); assert.equal((await v.ready).type, 'welcome'); assert.equal(v.me.role, 'visitor');
  for (const role of ['delegate', 'guide']) {
    const bad = await delegate(app, { name: 'Bad', lang: 'hi', role, pass: 'open sesame' }).ready; assert.equal(bad.type, 'refused'); assert.equal(bad.code, 'pass');
    assert.equal((await delegate(app, { name: 'None', lang: 'hi', role, pass: '' }).ready).type, 'refused');
    const ok = delegate(app, { name: 'Ok', lang: 'hi', role, pass: '  jai   JINENDRA ' }); assert.equal((await ok.ready).type, 'welcome'); assert.equal(ok.me.role, role);
  }
  assert.equal((await delegate(app, { name: 'Odd', lang: 'hi', role: 'emperor', pass: 'Jai Jinendra' }).ready).you.role, 'visitor', 'an unknown kind is treated as a visitor');
  await app.stop();
});

test('a visitor hears and reads in their own language but cannot speak, type or raise a hand', async () => {
  const app = await startApp();
  const d = delegate(app, { name: 'Del', lang: 'hi' }), v = delegate(app, { name: 'Vis', lang: 'th', role: 'visitor' });
  await d.ready; await v.ready;
  d.send({ type: 'say', text: 'नमस्ते', kind: 'text' });
  assert.equal((await v.wait((m) => m.type === 'utterance')).tr, '[th] नमस्ते');
  v.send({ type: 'say', text: 'สวัสดี', kind: 'text' }); assert.equal((await v.wait((m) => m.type === 'error')).code, 'muted');
  v.send({ type: 'floor', action: 'request' }); await v.wait(() => v.of('error').length === 2);
  v.send({ type: 'hand', up: true }); await sleep(100);
  const st = d.of('state').at(-1), card = st.people.find((p) => p.id === v.me.id);
  assert.equal(card.can, false); assert.equal(card.hand, undefined); assert.equal(card.role, 'visitor');
  assert.equal(d.of('utterance').filter((u) => !u.self).length, 0, 'nothing from the visitor reached the room');
  v.send({ type: 'move', zone: 'domain-1' }); assert.equal((await v.wait((m) => m.type === 'moved')).zone, 'domain-1', 'a visitor can still walk anywhere');
  await app.stop();
});

test('a guide in charge: speaks first, mutes the room, sees raised hands, allows one delegate and mutes them again', async () => {
  const app = await startApp();
  const g = delegate(app, { name: 'Meena', lang: 'ta', role: 'guide', charge: 'domain-2' }); await g.ready;
  assert.equal(g.me.zone, 'domain-2', 'a guide starts in the room they are in charge of'); assert.equal(g.me.charge, 'domain-2');
  const a = delegate(app, { name: 'A', lang: 'hi', zone: 'domain-2' }), b = delegate(app, { name: 'B', lang: 'kn', zone: 'domain-2' }), v = delegate(app, { name: 'V', lang: 'ja', role: 'visitor', zone: 'domain-2' });
  await a.ready; await b.ready; await v.ready;
  // a delegate is talking; the guide taps Speak and is given the microphone at once
  a.send({ type: 'floor', action: 'request' }); await a.wait((m) => m.type === 'floor' && m.event === 'granted');
  g.send({ type: 'floor', action: 'request' });
  assert.match((await a.wait((m) => m.type === 'floor' && m.event === 'ended')).msg, /guide, is speaking/);
  await g.wait((m) => m.type === 'floor' && m.event === 'granted');
  g.send({ type: 'say', text: 'வணக்கம்', kind: 'voice' });
  assert.equal((await b.wait((m) => m.type === 'utterance')).tr, '[kn] வணக்கம்'); assert.equal((await v.wait((m) => m.type === 'utterance')).tr, '[ja] வணக்கம்');
  // mute everyone
  g.send({ type: 'guide', action: 'mute-all', on: true });
  assert.match((await b.wait((m) => m.type === 'notice')).msg, /muted the room/);
  const muted = await b.wait((m) => m.type === 'state' && m.rooms?.['domain-2']?.muteAll);
  assert.equal(muted.people.find((p) => p.id === b.me.id).can, false); assert.equal(muted.people.find((p) => p.id === g.me.id).can, true);
  b.send({ type: 'say', text: 'interrupting', kind: 'text' }); assert.equal((await b.wait((m) => m.type === 'error')).code, 'muted');
  b.send({ type: 'floor', action: 'request' }); await b.wait(() => b.of('error').length === 2);
  // B raises a hand: everyone in the venue can see it
  b.send({ type: 'hand', up: true });
  for (const who of [g, a, v]) assert.ok(await who.wait((m) => m.type === 'state' && m.people?.find((p) => p.id === b.me.id)?.hand === true));
  // the guide allows B only
  g.send({ type: 'guide', action: 'allow', target: b.me.id });
  assert.match((await b.wait((m) => m.type === 'notice' && /allowed/.test(m.msg))).msg, /Tap Speak/);
  const allowed = await a.wait((m) => m.type === 'state' && m.people?.find((p) => p.id === b.me.id)?.can === true);
  assert.equal(allowed.people.find((p) => p.id === b.me.id).hand, undefined, 'the hand goes down'); assert.equal(allowed.people.find((p) => p.id === a.me.id).can, false, 'A is still muted');
  g.send({ type: 'floor', action: 'release' });
  b.send({ type: 'floor', action: 'request' }); await b.wait((m) => m.type === 'floor' && m.event === 'granted');
  b.send({ type: 'say', text: 'ಒಂದು ಪ್ರಶ್ನೆ', kind: 'voice' }); assert.equal((await g.wait((m) => m.type === 'utterance' && !m.self)).tr, '[ta] ಒಂದು ಪ್ರಶ್ನೆ');
  // and mutes B again, mid-turn
  g.send({ type: 'guide', action: 'mute', target: b.me.id });
  assert.match((await b.wait((m) => m.type === 'floor' && m.event === 'ended')).msg, /muted you/);
  await sleep(3100); b.send({ type: 'say', text: 'still talking', kind: 'text' }); await b.wait(() => b.of('error').length === 3);
  // unmute the room: everyone can speak again and hands are cleared
  g.send({ type: 'guide', action: 'mute-all', on: false });
  await a.wait((m) => m.type === 'state' && m.rooms && !m.rooms['domain-2'].muteAll && m.people?.find((p) => p.id === a.me.id).can === true);
  a.send({ type: 'say', text: 'धन्यवाद', kind: 'text' }); assert.equal((await g.wait((m) => m.type === 'utterance' && m.from === a.me.id)).tr, '[ta] धन्यवाद');
  await app.stop();
});

test('a guide controls only their own room; a muted room opens again when its guide leaves', async () => {
  const app = await startApp();
  const g1 = delegate(app, { name: 'G1', lang: 'en', role: 'guide', charge: 'domain-1' }), g2 = delegate(app, { name: 'G2', lang: 'en', role: 'guide' }), d = delegate(app, { name: 'D', lang: 'hi', zone: 'domain-1' });
  await g1.ready; await g2.ready; await d.ready;
  assert.equal(g2.me.charge, null); assert.equal(g2.me.zone, 'registration');
  g2.send({ type: 'guide', action: 'mute-all', on: true }); assert.equal((await g2.wait((m) => m.type === 'error')).code, 'forbidden', 'no room chosen yet');
  g2.send({ type: 'guide', action: 'mute', target: d.me.id }); await g2.wait(() => g2.of('error').length === 2);
  d.send({ type: 'guide', action: 'mute-all', on: true }); assert.equal((await d.wait((m) => m.type === 'error')).code, 'forbidden');
  // G2 takes charge of the round table from where they stand
  g2.send({ type: 'guide', action: 'charge', zone: 'rtd' });
  assert.ok(await d.wait((m) => m.type === 'state' && m.rooms?.rtd?.n === 1 && m.rooms.rtd.guides?.includes('G2')), 'everyone sees the round table has a guide and one person');
  // a guide visiting another guide's room can still speak there, even when it is muted
  g1.send({ type: 'guide', action: 'mute-all', on: true }); await d.wait((m) => m.type === 'state' && m.rooms?.['domain-1']?.muteAll);
  g2.send({ type: 'move', zone: 'domain-1' }); await g2.wait((m) => m.type === 'moved' && m.zone === 'domain-1');
  g2.send({ type: 'say', text: 'hello from another guide', kind: 'text' }); assert.ok(await d.wait((m) => m.type === 'utterance'));
  // G1 leaves the venue: nobody could unmute the room, so it opens by itself
  g1.send({ type: 'leave' }); await g1.wait((m) => m.type === 'left');
  app.hub.get('naveed.main').tick(Date.now());
  assert.match((await d.wait((m) => m.type === 'notice' && /guide has left/.test(m.msg))).msg, /speak again/);
  assert.ok(await d.wait((m) => m.type === 'state' && m.rooms && !m.rooms['domain-1'].muteAll && !m.rooms['domain-1'].guides));
  await app.stop();
});

test('a visitor has three free entries a day; after that any guide can let them in, each time', async () => {
  const app = await startApp();
  const g = delegate(app, { name: 'Guide', lang: 'en', role: 'guide', charge: 'rtd' }); await g.ready;
  const come = () => delegate(app, { name: 'Vis', country: 'TH', lang: 'th', role: 'visitor', device: 'phone-1', phone: '98201 34567' });
  for (let i = 1; i <= 3; i++) { const v = come(); const w = await v.ready; assert.equal(w.type, 'welcome'); assert.deepEqual(w.visits, { used: i, free: 3 }); v.send({ type: 'leave' }); await v.wait((m) => m.type === 'left'); }
  // fourth time: held at the door, and every guide sees the request
  const v4 = come(); const hold = await v4.ready; assert.equal(hold.type, 'waiting'); assert.equal(hold.guides, 1); assert.match(hold.msg, /3 free entries/);
  const st = await g.wait((m) => m.type === 'state' && m.requests?.length === 1); assert.equal(st.requests[0].name, 'Vis'); assert.equal(st.requests[0].lang, 'th');
  assert.ok(!st.people.some((p) => p.name === 'Vis'), 'not in the venue while waiting');
  g.send({ type: 'guide', action: 'admit', request: st.requests[0].id });
  const inside = await v4.wait((m) => m.type === 'welcome'); assert.equal(inside.you.role, 'visitor');
  v4.send({ type: 'move', zone: 'rtd' }); assert.equal((await v4.wait((m) => m.type === 'moved')).zone, 'rtd', 'the admitted visitor is fully in');
  v4.send({ type: 'leave' }); await v4.wait((m) => m.type === 'left');
  // fifth time needs permission again; this time the guide says no
  const v5 = come(); assert.equal((await v5.ready).type, 'waiting');
  const st2 = await g.wait((m) => m.type === 'state' && m.requests?.length === 1 && m.requests[0].id !== st.requests[0].id);
  g.send({ type: 'guide', action: 'decline', request: st2.requests[0].id });
  assert.equal((await v5.wait((m) => m.type === 'refused')).type, 'refused');
  // another visitor's phone is not affected, a delegate is never counted, and a delegate cannot admit anyone
  assert.equal((await delegate(app, { name: 'Other', lang: 'ja', role: 'visitor', device: 'phone-2' }).ready).type, 'welcome');
  const d = delegate(app, { name: 'Del', lang: 'hi', device: 'phone-1' }); assert.equal((await d.ready).type, 'welcome');
  const v6 = come(); await v6.ready; const st3 = await g.wait((m) => m.type === 'state' && m.requests?.length === 1 && m.requests[0].id !== st2.requests[0].id);
  d.send({ type: 'guide', action: 'admit', request: st3.requests[0].id }); assert.equal((await d.wait((m) => m.type === 'error')).code, 'forbidden');
  await v6.close(); await sleep(80); assert.equal(app.hub.get('naveed.main').requests.size, 0, 'a visitor who gives up waiting is taken off the list');
  await app.stop();
});

test('leaving takes you out at once; avatars are a flag, a colour, or the language colour', async () => {
  const app = await startApp();
  const a = delegate(app, { name: 'A', country: 'IN', lang: 'hi' }), b = delegate(app, { name: 'B', country: 'JP', lang: 'ja', avatar: '#2F6FD0' }), c = delegate(app, { name: 'C', lang: 'kn', avatar: 'flag' }), e = delegate(app, { name: 'E', country: 'KE', lang: 'sw', avatar: 'javascript:alert(1)' });
  await a.ready; await b.ready; await c.ready; await e.ready;
  const st = await a.wait((m) => m.type === 'state' && m.people?.length === 4), av = Object.fromEntries(st.people.map((p) => [p.name, p.avatar]));
  assert.deepEqual(av, { A: 'flag', B: '#2f6fd0', C: 'lang', E: 'flag' });
  b.send({ type: 'prefs', avatar: 'flag' }); assert.ok(await a.wait((m) => m.type === 'state' && m.people?.find((p) => p.name === 'B')?.avatar === 'flag'));
  const seatB = st.people.find((p) => p.name === 'B').seat;
  b.send({ type: 'leave' }); await b.wait((m) => m.type === 'left');
  assert.ok(await a.wait((m) => m.type === 'state' && m.people?.length === 3 && !m.people.some((p) => p.name === 'B')));
  const f = delegate(app, { name: 'F', lang: 'ta' }); await f.ready;
  assert.deepEqual((await a.wait((m) => m.type === 'state' && m.people?.some((p) => p.name === 'F'))).people.find((p) => p.name === 'F').seat, seatB, 'the place is free for the next person');
  await app.stop();
});

test('guide state survives a restart: people come back to their seat, a muted room stays muted', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sabha-'));
  let app = await startApp({ dataDir: dir });
  const g = delegate(app, { role: 'guide', name: 'Guru', country: 'IN', lang: 'hi', charge: 'domain-2' }), d = delegate(app, { name: 'Dev', country: 'TH', lang: 'th', zone: 'domain-2' });
  await g.ready; await d.ready;
  g.send({ type: 'guide', action: 'mute-all', on: true });
  await d.wait((m) => m.type === 'state' && m.rooms && m.rooms['domain-2']?.muteAll);
  const keep = { d: d.me, g: g.me };
  await app.stop(); // flushes to disk
  app = await startApp({ dataDir: dir });
  const { WebSocket } = await import('ws'); // reconnect with the saved id and token, as the page does after a reload
  const back = (me) => new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws?venue=naveed&space=main`); setTimeout(() => rej(new Error('no welcome')), 3000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', pid: me.id, token: me.token, name: me.name })));
    ws.on('message', (b) => { const m = JSON.parse(b); if (m.type === 'welcome') res(m); });
  });
  const wg = await back(keep.g), wd = await back(keep.d);
  assert.equal(wd.you.id, keep.d.id); assert.equal(wd.you.zone, 'domain-2');
  assert.equal(wd.state.rooms['domain-2']?.muteAll, true, 'the room is still muted after the restart');
  assert.equal(wg.you.role, 'guide'); assert.equal(wg.you.charge, 'domain-2', 'the guide is still in charge of the room');
  await app.stop(); fs.rmSync(dir, { recursive: true, force: true });
});

test('the join QR code is an SVG that opens the venue or one room', async () => {
  const app = await startApp();
  const a = await app.api('/api/qr'), b = await app.api('/api/qr?room=domain-3');
  assert.equal(a.status, 200); assert.match(a.res.headers.get('content-type'), /svg/); assert.match(a.body, /<svg/);
  assert.equal(a.res.headers.get('x-join-url'), `${app.base}/`);
  assert.equal(b.res.headers.get('x-join-url'), `${app.base}/?room=domain-3`);
  assert.equal((await app.api('/join.html')).status, 200);
  await app.stop();
});

test('the microphone stays on until the speaker turns it off; it passes on only when others wait and nothing is heard for a long time', async () => {
  const app = await startApp(), room = app.hub.get('naveed.main');
  const a = delegate(app, { name: 'Asha', lang: 'hi' }), b = delegate(app, { name: 'Basava', lang: 'kn' });
  await a.ready; await b.ready;
  a.send({ type: 'floor', action: 'request' }); await a.wait((m) => m.type === 'floor' && m.event === 'granted');
  room.tick(Date.now() + 60 * 60e3); await sleep(60); // an hour of silence, nobody waiting
  assert.equal(room.floor(a.me.zone).speaker, a.me.id, 'still on');
  assert.equal(a.of('floor').filter((m) => m.event === 'ended').length, 0);
  b.send({ type: 'floor', action: 'request' }); await b.wait((m) => m.type === 'floor' && m.event === 'queued');
  room.floor(a.me.zone).last = Date.now(); room.tick(Date.now() + 60e3); await sleep(40);
  assert.equal(room.floor(a.me.zone).speaker, a.me.id, 'a one-minute pause does not turn it off even with someone waiting');
  room.tick(Date.now() + 5 * 60e3);
  await b.wait((m) => m.type === 'floor' && m.event === 'granted');
  assert.match((await a.wait((m) => m.type === 'floor' && m.event === 'ended')).msg, /waiting/);
  await app.stop();
});

test('a dropped connection does not take the microphone away: the speaker reconnects and carries on', async () => {
  const app = await startApp(), room = app.hub.get('naveed.main');
  const a = delegate(app, { name: 'Asha', lang: 'hi' }), b = delegate(app, { name: 'Basava', lang: 'kn' });
  await a.ready; await b.ready;
  a.send({ type: 'floor', action: 'request' }); await a.wait((m) => m.type === 'floor' && m.event === 'granted');
  a.ws.terminate(); await sleep(80);
  assert.equal(room.floor(a.me.zone).speaker, a.me.id, 'kept while the connection is away');
  const { WebSocket } = await import('ws');
  const back = (extra) => new Promise((res, rej) => {
    const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws?venue=naveed&space=main`), got = []; setTimeout(() => rej(new Error('no answer')), 3000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', pid: a.me.id, token: a.me.token, name: 'Asha', ...extra })));
    ws.on('message', (d) => { const m = JSON.parse(d); got.push(m); if (m.type === 'welcome') res({ ws, got }); });
  });
  const r = await back({ resume: true });
  r.ws.send(JSON.stringify({ type: 'floor', action: 'request' })); r.ws.send(JSON.stringify({ type: 'say', text: 'फिर से', kind: 'voice' }));
  assert.equal((await b.wait((m) => m.type === 'utterance')).tr, '[kn] फिर से');
  // a page reload (no resume) has no microphone on, so the room is freed
  r.ws.terminate(); await sleep(80);
  await back({}); assert.equal(room.floor(a.me.zone).speaker, null);
  // and a speaker who never comes back gives way after a short hold
  b.send({ type: 'floor', action: 'request' }); await b.wait((m) => m.type === 'floor' && m.event === 'granted');
  b.ws.terminate(); await sleep(80); room.tick(Date.now() + 30000);
  assert.equal(room.floor(b.me.zone).speaker, null);
  await app.stop();
});

test('the record of what was said survives a restart, translations included', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sabha-'));
  let app = await startApp({ dataDir: dir });
  const a = delegate(app, { name: 'Asha', country: 'IN', lang: 'hi' }), b = delegate(app, { name: 'Somchai', country: 'TH', lang: 'th' });
  await a.ready; await b.ready;
  a.send({ type: 'say', text: 'नमस्ते', kind: 'text' }); await b.wait((m) => m.type === 'utterance' && m.tr);
  await app.stop();
  app = await startApp({ dataDir: dir });
  const rec = (await app.api('/api/transcript/naveed.main?key=host-secret&format=json')).body;
  assert.match(JSON.stringify(rec), /नमस्ते/); assert.match(JSON.stringify(rec), /\[th\] नमस्ते/);
  const c = delegate(app, { name: 'Chen', lang: 'th' }); const w = await c.ready;
  assert.equal(w.history.length, 1, 'someone entering the room after the restart sees the recent line'); assert.equal(w.history[0].tr, '[th] नमस्ते');
  await app.stop(); fs.rmSync(dir, { recursive: true, force: true });
});

test('one person, one phone: a mobile number is needed, can be in the venue once, and is never stored', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sabha-')), app = await startApp({ dataDir: dir });
  const none = delegate(app, { name: 'NoPhone', phone: '' }); assert.equal((await none.ready).code, 'phone');
  const bad = delegate(app, { name: 'Bad', phone: '12ab' }); assert.equal((await bad.ready).type, 'refused');
  const a = delegate(app, { name: 'Asha', phone: '+91 98201 34567', device: 'phone-A' }); assert.equal((await a.ready).type, 'welcome');
  // the same number written differently, from another phone: refused while the first is inside
  const twin = delegate(app, { name: 'Twin', phone: '098201-34567', device: 'phone-B' }); const r = await twin.ready;
  assert.equal(r.type, 'refused'); assert.match(r.msg, /already in the venue/);
  // from the same phone (say the page was closed): the earlier entry is replaced, not doubled
  const again = delegate(app, { name: 'Asha', phone: '9820134567', device: 'phone-A' }); assert.equal((await again.ready).type, 'welcome');
  await sleep(80); assert.equal(app.hub.get('naveed.main').countOnline(), 1);
  // once she leaves, the number is free for another phone
  again.send({ type: 'leave' }); await again.wait((m) => m.type === 'left');
  const later = delegate(app, { name: 'Asha', phone: '9820134567', device: 'phone-B' }); assert.equal((await later.ready).type, 'welcome');
  await app.stop();
  const saved = fs.readFileSync(path.join(dir, 'state.json'), 'utf8'); assert.ok(!saved.includes('9820134567'), 'only a fingerprint of the number is kept'); assert.match(saved, /"phone":"ph-/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('each session lasts two and a half hours: a reminder five minutes before, then back to the welcome screen', async () => {
  const app = await startApp(), room = app.hub.get('naveed.main');
  const d = delegate(app, { name: 'Dev', lang: 'hi' }), h = delegate(app, { name: 'Host', lang: 'en', key: 'host-secret' });
  const w = await d.ready, wh = await h.ready;
  assert.ok(Math.abs(w.you.until - Date.now() - 150 * 60e3) < 5000, 'the welcome says when the session ends'); assert.equal(wh.you.until, undefined, 'organisers have no limit');
  assert.ok(w.you.left > 150 * 60e3 - 5000 && w.you.left <= 150 * 60e3, 'and how much time is left, for the countdown'); assert.equal(wh.you.left, undefined);
  room.tick(Date.now() + 146 * 60e3);
  assert.match((await d.wait((m) => m.type === 'notice')).msg, /ends in 4 minutes/);
  room.tick(Date.now() + 151 * 60e3);
  assert.match((await d.wait((m) => m.type === 'left')).msg, /2 hours 30 minutes has ended/);
  await sleep(50); assert.equal(room.people.has(d.me.id), false); assert.equal(room.people.has(h.me.id), true);
  await app.stop();
});

test('a delegate or guide can copy the whole conversation of their room, with times; a visitor cannot', async () => {
  const app = await startApp();
  const g = delegate(app, { name: 'Guru', lang: 'en', role: 'guide', charge: 'domain-1' }), d = delegate(app, { name: 'Dev', lang: 'hi', zone: 'domain-1' }), v = delegate(app, { name: 'Vis', lang: 'th', role: 'visitor', zone: 'domain-1' }), far = delegate(app, { name: 'Far', lang: 'hi' });
  await g.ready; await d.ready; await v.ready; await far.ready;
  g.send({ type: 'say', text: 'Welcome to the first domain', kind: 'text' }); await d.wait((m) => m.type === 'utterance' && m.tr);
  far.send({ type: 'say', text: 'said in another room', kind: 'text' }); await sleep(60);
  const t = (await app.api(`/api/thread/naveed.main?pid=${d.me.id}&token=${d.me.token}`)).body;
  assert.equal(t.room, 'Domain 1'); assert.equal(t.lines.length, 1);
  assert.equal(t.lines[0].tr, '[hi] Welcome to the first domain'); assert.equal(t.lines[0].text, 'Welcome to the first domain'); assert.equal(t.lines[0].name, 'Guru'); assert.ok(Math.abs(t.lines[0].ts - Date.now()) < 5000);
  assert.equal((await app.api(`/api/thread/naveed.main?pid=${v.me.id}&token=${v.me.token}`)).status, 403);
  assert.equal((await app.api(`/api/thread/naveed.main?pid=${d.me.id}&token=wrong`)).status, 403);
  await app.stop();
});

test('built for a crowd: everyone gets the numbers of every room, and the people only of their own room, at most 80 of them', async () => {
  const app = await startApp(), room = app.hub.get('naveed.main');
  const g = delegate(app, { name: 'Guru', lang: 'en', role: 'guide', charge: 'main-sabha' }), far = delegate(app, { name: 'Far', lang: 'hi' });
  await g.ready; await far.ready;
  const crowd = Array.from({ length: 95 }, (_, i) => delegate(app, { name: `V${i}`, lang: i % 2 ? 'th' : 'ja', role: 'visitor', zone: 'main-sabha' }));
  await Promise.all(crowd.map((c) => c.ready));
  const last = crowd.at(-1);
  const st = await far.wait((m) => m.type === 'state' && m.rooms?.['main-sabha']?.n === 96, 4000);
  assert.deepEqual(st.rooms['main-sabha'].guides, ['Guru']); assert.equal(st.rooms.registration.n, 1);
  assert.ok(far.of('state').every((m) => !m.people || m.people.every((p) => p.zone === 'registration')), 'someone in another room is never sent the crowd');
  const mine = last.of('welcome')[0].state;
  assert.equal(mine.people.length, 80); assert.equal(mine.people[0].name, 'Guru', 'the guide is listed first'); assert.equal(mine.you.id, last.me.id, 'and each person always gets their own card');
  // one phrase reaches all 96, translated once per language
  const calls = app.provider.calls.length;
  g.send({ type: 'say', text: 'Welcome everyone', kind: 'text' });
  await Promise.all(crowd.map((c) => c.wait((m) => m.type === 'utterance' && m.tr, 4000)));
  assert.equal(app.provider.calls.length - calls, 2, 'two languages in the room, two translations');
  // the guide mutes the hall: the list of rooms shows it to people elsewhere
  g.send({ type: 'guide', action: 'mute-all', on: true });
  assert.ok(await far.wait((m) => m.type === 'state' && m.rooms?.['main-sabha']?.muteAll));
  assert.equal(room.countOnline(), 97);
  await app.stop();
});

test('QR codes for visitors: one for Android, one for iPhone, both open the venue with Visitor chosen', async () => {
  const app = await startApp();
  const a = await app.api('/api/qr?as=visitor&d=android'), i = await app.api('/api/qr?as=visitor&d=ios'), x = await app.api('/api/qr?as=admin&d=windows');
  assert.equal(a.res.headers.get('x-join-url'), `${app.base}/?as=visitor&d=android`); assert.equal(i.res.headers.get('x-join-url'), `${app.base}/?as=visitor&d=ios`);
  assert.equal(x.res.headers.get('x-join-url'), `${app.base}/`); assert.notEqual(a.body, i.body);
  await app.stop();
});

test('a visitor cannot get past the free-entry limit by typing another number or clearing the browser', async () => {
  const app = await startApp();
  const g = delegate(app, { name: 'Guide', lang: 'en', role: 'guide', charge: 'rtd' }); await g.ready;
  const as = (device, phone) => delegate(app, { name: 'Vis', lang: 'en', role: 'visitor', device, phone });
  for (let i = 0; i < 3; i++) { const v = as('dev-A', '9820134567'); assert.equal((await v.ready).type, 'welcome'); v.send({ type: 'leave' }); await v.wait((m) => m.type === 'left'); }
  assert.equal((await as('dev-A', '9123456780').ready).type, 'waiting', 'same phone, a different number typed');
  assert.equal((await as('dev-B', '9820134567').ready).type, 'waiting', 'same number, a different browser');
  assert.equal((await as('dev-C', '9820134999').ready).type, 'welcome', 'a genuinely new visitor is still welcome');
  await app.stop();
});

test('the server gives each browser its own cookie, and counts a visitor\'s entries against it too', async () => {
  const { WebSocket } = await import('ws'); const { testPhone } = await import('../server/phone.js');
  const app = await startApp(); let cookie = '', n = 900;
  const come = () => new Promise((res) => {
    const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws?venue=naveed&space=main`, { headers: cookie ? { Cookie: cookie } : {} });
    ws.on('upgrade', (r) => { const c = r.headers['set-cookie']; if (c) cookie = c[0].split(';')[0]; });
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', role: 'visitor', name: 'Vis', lang: 'en', device: `fresh-${n}`, phone: testPhone(n++) }))); // a new browser id and a new number every time
    ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'welcome') { ws.send('{"type":"leave"}'); } if (m.type === 'left' || m.type === 'waiting' || m.type === 'refused') { res(m.type); ws.close(); } });
  });
  assert.equal(await come(), 'left'); assert.match(cookie, /^si_dev=[\w-]{8,40}$/, 'a cookie is set on the first visit');
  assert.equal(await come(), 'left'); assert.equal(await come(), 'left');
  assert.equal(await come(), 'waiting', 'fourth entry with the same cookie is held for a guide, whatever number is typed');
  cookie = ''; assert.equal(await come(), 'left', 'another browser is not affected');
  await app.stop();
});
