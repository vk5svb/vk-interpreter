// What happens when an engine says "limit reached": the next one takes over, phones fall back to their own voice,
// and only guides are told.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Translator, isQuota, quotaRest } from '../server/translate.js';
import { Speech } from '../server/speech.js';
import { startApp, delegate, sleep } from './helpers.mjs';

const quiet = { info() {}, warn() {}, log() {} };
const refused = () => new Error('HTTP 429 {"error":{"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota"}}');
/** A many-languages-in-one-request engine (like Gemini) that can be switched to "limit reached". */
function limited(name = 'gemini') {
  const e = { name, calls: 0, down: true, init: async () => 1, supports: () => true,
    async translateMany(text, src, tgts) { e.calls++; if (e.down) throw refused(); return Object.fromEntries(tgts.map((t) => [t.id, `<${name}:${t.id}> ${text}`])); },
    async translate(text, src, tgt) { return (await e.translateMany(text, src, [tgt]))[tgt.id]; } };
  return e;
}
function plain(name = 'backup') {
  const e = { name, calls: 0, init: async () => 1, supports: () => true, async translate(text, src, tgt) { e.calls++; return `<${name}:${tgt.id}> ${text}`; } };
  return e;
}

test('a quota refusal is told apart from other failures', () => {
  assert.ok(isQuota(refused())); assert.ok(isQuota(new Error('HTTP 429 Too Many Requests'))); assert.ok(isQuota(new Error('Rate limit exceeded')));
  assert.ok(!isQuota(new Error('HTTP 500 boom'))); assert.ok(!isQuota(new Error('timed out after 7000 ms'))); assert.ok(!isQuota(new Error('reply was not JSON')));
});

test('the rest after a refusal grows: 1, 2, 4, 8, then 10 minutes at most', () => {
  const h = { fails: 0, until: 0 }, mins = [];
  for (let i = 0; i < 6; i++) mins.push((quotaRest(h, 0)) / 60000);
  assert.deepEqual(mins, [1, 2, 4, 8, 10, 10]);
});

test('an engine at its limit rests at once and the next engine takes over, without asking it again per language', async () => {
  const g = limited(), b = plain(), seen = [];
  const t = new Translator([g, b], { log: quiet }); t.onLimit = (name, on) => seen.push([name, on]);
  const out = t.translateMany('hello', 'en', ['hi', 'kn', 'ta']);
  const res = await Promise.all([...out.values()]);
  assert.deepEqual(res.map((r) => r.provider), ['backup', 'backup', 'backup']);
  assert.equal(g.calls, 1, 'one refused request, not one more per language');
  assert.deepEqual(seen, [['gemini', true]]); assert.ok(t.backup('gemini'));
  // while it rests, later phrases go straight to the backup
  await Promise.all([...t.translateMany('good morning', 'en', ['hi', 'kn']).values()]);
  assert.equal(g.calls, 1); assert.deepEqual(seen, [['gemini', true]], 'guides are told once, not per phrase');
  // the rest is over and the engine answers again: it is used, and the all-clear is given
  t.health.get('gemini').until = 0; g.down = false;
  const again = await Promise.all([...t.translateMany('welcome', 'en', ['hi', 'kn']).values()]);
  assert.deepEqual(again.map((r) => r.provider), ['gemini', 'gemini']);
  assert.deepEqual(seen, [['gemini', true], ['gemini', false]]);
});

test('still refused after the rest: a longer rest, and no second alarm', async () => {
  const g = limited(), seen = [];
  const t = new Translator([g], { log: quiet }); t.onLimit = (name, on) => seen.push([name, on]);
  await assert.rejects(t.translate('hello', 'en', 'hi'));
  const first = t.health.get('gemini').until - Date.now(); assert.ok(first > 55000 && first <= 60000);
  await assert.rejects(t.translate('hello again', 'en', 'hi'), /no translation engine/); assert.equal(g.calls, 1, 'not asked while resting');
  t.health.get('gemini').until = 0;
  await assert.rejects(t.translate('hello once more', 'en', 'hi'));
  const second = t.health.get('gemini').until - Date.now(); assert.ok(second > 115000 && second <= 120000);
  assert.deepEqual(seen, [['gemini', true]]); assert.ok(!t.backup('gemini'));
});

test('an ordinary failure still needs three in a row before an engine rests', async () => {
  let n = 0; const flaky = { name: 'flaky', init: async () => 1, supports: () => true, async translate() { n++; throw new Error('HTTP 500 boom'); } }, seen = [];
  const t = new Translator([flaky], { log: quiet }); t.onLimit = (...a) => seen.push(a);
  for (const w of ['a1', 'a2', 'a3']) await assert.rejects(t.translate(w, 'en', 'hi'));
  assert.equal(n, 3); assert.ok(t.health.get('flaky').until > Date.now()); assert.deepEqual(seen, []);
});

test('server voice: the next voice engine is tried, and a refused engine rests so phones use their own voice', async () => {
  const mk = (name, fn) => ({ name, calls: 0, init: async () => 1, voiceFor: (l) => (l.id === 'kn' || l.id === 'hi' ? { name: name + '-v' } : null), async synthesize(text) { this.calls++; return fn(text); } });
  const a = mk('gemini', () => { throw refused(); }), b = mk('second', (t) => Buffer.from('B:' + t)), seen = [];
  const s = new Speech({ tts: [a, b], log: quiet }); await s.init(); s.onLimit = (name, on) => seen.push([name, on]);
  assert.ok(s.hasVoice('kn')); assert.ok(s.voiceUp('kn')); assert.ok(!s.hasVoice('ta')); assert.ok(!s.voiceUp('ta'));
  assert.equal((await s.synthesize('ನಮಸ್ಕಾರ', 'kn')).toString(), 'B:ನಮಸ್ಕಾರ'); assert.equal(a.calls, 1);
  assert.equal((await s.synthesize('again', 'kn')).toString(), 'B:again'); assert.equal(a.calls, 1, 'the refused engine is not asked while it rests');
  assert.deepEqual(seen, [['gemini', true]]); assert.ok(s.voiceUp('kn'), 'the second engine still has a voice');

  const only = mk('gemini', () => { throw refused(); }), s2 = new Speech({ tts: [only], log: quiet }); await s2.init();
  await assert.rejects(s2.synthesize('hello', 'hi'));
  assert.ok(s2.hasVoice('hi'), 'the voice exists'); assert.ok(!s2.voiceUp('hi'), 'but cannot be used right now');
  await assert.rejects(s2.synthesize('hello', 'hi'), /resting/); assert.equal(only.calls, 1);
  s2.health.get('gemini').until = 0; only.synthesize = async (t) => Buffer.from('ok:' + t);
  assert.equal((await s2.synthesize('hello', 'hi')).toString(), 'ok:hello'); assert.ok(s2.voiceUp('hi'));
});

test('only guides are told that a limit was reached; listeners carry on with the backup, and with their own voice', async () => {
  const g = limited(), b = plain();
  const tts = { name: 'gemini', calls: 0, init: async () => 1, voiceFor: () => ({ name: 'v' }), async synthesize() { this.calls++; throw refused(); } };
  const app = await startApp({ providers: [g, b], tts: [tts] });
  const guide = delegate(app, { name: 'Guru', lang: 'en', role: 'guide', charge: 'd1' }), del = delegate(app, { name: 'Dev', lang: 'hi' }), vis = delegate(app, { name: 'Vee', lang: 'kn', role: 'visitor' });
  await guide.ready; await del.ready; await vis.ready;
  const zone = guide.me.zone; for (const p of [del, vis]) if (p.me.zone !== zone) { p.send({ type: 'move', zone }); }
  await sleep(150);
  guide.send({ type: 'say', text: 'Welcome', kind: 'text' });
  const hd = await del.wait((m) => m.type === 'utterance'), hv = await vis.wait((m) => m.type === 'utterance');
  assert.equal(hd.tr, '<backup:hi> Welcome'); assert.equal(hv.tr, '<backup:kn> Welcome'); assert.equal(hd.audio, true, 'the voice had not been refused yet');
  const note = await guide.wait((m) => m.type === 'engines');
  assert.equal(note.notes.length, 1); assert.match(note.notes[0], /^Translation limit reached on Gemini\. A backup engine has taken over\./);
  // the first phone to ask for the server voice finds it refused: the phone falls back to its own voice, guides get a second line
  assert.notEqual((await app.api(`/api/tts/naveed.main/${hd.id}/hi`)).status, 200);
  const note2 = await guide.wait((m) => m.type === 'engines' && m.notes.length === 2);
  assert.match(note2.notes[1], /^Server voice limit reached on Gemini\. Phones use their own voice/);
  guide.send({ type: 'say', text: 'Second phrase', kind: 'text' });
  const hd2 = await del.wait((m) => m.type === 'utterance' && m.text === 'Second phrase');
  assert.equal(hd2.tr, '<backup:hi> Second phrase'); assert.equal(hd2.audio, false, 'phones are told to use their own voice while the server voice rests');
  assert.equal(tts.calls, 1); assert.equal(g.calls, 1);
  await sleep(100);
  assert.equal(del.of('engines').length, 0, 'a delegate is not told'); assert.equal(vis.of('engines').length, 0, 'a visitor is not told');
  // a guide who arrives later is told at once
  const late = delegate(app, { name: 'Late', lang: 'en', role: 'guide', charge: 'd2' }); await late.ready;
  assert.equal((await late.wait((m) => m.type === 'engines')).notes.length, 2);
  // the engines come back: guides get the all-clear (an empty list)
  app.hub.translator.health.get('gemini').until = 0; g.down = false; app.hub.speech.health.get('gemini').until = 0; tts.synthesize = async () => Buffer.from('ok');
  guide.send({ type: 'say', text: 'Third phrase', kind: 'text' });
  const hd3 = await del.wait((m) => m.type === 'utterance' && m.text === 'Third phrase');
  assert.equal(hd3.tr, '<gemini:hi> Third phrase'); assert.equal(hd3.audio, true);
  assert.equal((await app.api(`/api/tts/naveed.main/${hd3.id}/hi`)).status, 200);
  const clear = await guide.wait((m) => m.type === 'engines' && m.notes.length === 0);
  assert.deepEqual(clear.notes, []);
  await app.stop();
});

test('with no backup at all, guides are told listeners see the original words', async () => {
  const g = limited();
  const app = await startApp({ providers: [g] });
  const guide = delegate(app, { name: 'Guru', lang: 'en', role: 'guide', charge: 'd1' }), del = delegate(app, { name: 'Dev', lang: 'hi' });
  await guide.ready; await del.ready; if (del.me.zone !== guide.me.zone) del.send({ type: 'move', zone: guide.me.zone }); await sleep(120);
  guide.send({ type: 'say', text: 'Welcome', kind: 'text' });
  const h = await del.wait((m) => m.type === 'utterance'); assert.equal(h.tr, null); assert.equal(h.failed, 'error'); assert.equal(h.text, 'Welcome');
  assert.match((await guide.wait((m) => m.type === 'engines')).notes[0], /Listeners see the original words until it recovers/);
  await app.stop();
});

test('visitors use their own phone voice by default', async () => {
  const app = await startApp();
  assert.equal((await app.api('/api/config')).body.limits.visitorVoice, 'device');
  await app.stop();
});
