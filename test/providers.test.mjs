// Checks the exact requests sent to each engine and how replies are read, with the network replaced by a recorder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { googleTranslate, googleTts, googleStt } from '../server/providers/google.js';
import { azureTranslate, azureTts } from '../server/providers/azure.js';
import { sarvamTranslate } from '../server/providers/sarvam.js';
import { mymemoryTranslate, chunk } from '../server/providers/mymemory.js';
import { Translator } from '../server/translate.js';
import { lang, LANGUAGES, speechLocale } from '../server/languages.js';

const recorder = (reply) => { const calls = []; const f = async (url, opts = {}) => { calls.push({ url: String(url), ...opts, json: opts.body && String(opts.body).startsWith('{') || String(opts.body || '').startsWith('[') ? JSON.parse(opts.body) : undefined }); const r = reply(String(url), opts); return { ok: r.status ? r.status < 400 : true, status: r.status || 200, json: async () => r.body, text: async () => JSON.stringify(r.body), arrayBuffer: async () => r.bytes || new ArrayBuffer(0) }; }; f.calls = calls; return f; };
const quiet = { info() {}, warn() {} };

test('Google: translate, language list, voice choice, speech', async () => {
  const f = recorder((url) => url.includes('/languages') ? { body: { data: { languages: [{ language: 'hi', name: 'Hindi' }, { language: 'kn', name: 'Kannada' }, { language: 'tl', name: 'Filipino' }, { language: 'zh-CN', name: 'Chinese' }] } } }
    : url.includes('/voices') ? { body: { voices: [{ name: 'kn-IN-Standard-A', languageCodes: ['kn-IN'] }, { name: 'kn-IN-Wavenet-A', languageCodes: ['kn-IN'] }, { name: 'kn-IN-Chirp3-HD-X', languageCodes: ['kn-IN'] }, { name: 'cmn-CN-Wavenet-A', languageCodes: ['cmn-CN'] }, { name: 'en-GB-Neural2-A', languageCodes: ['en-GB'] }] } }
    : url.includes('text:synthesize') ? { body: { audioContent: Buffer.from('mp3').toString('base64') } }
    : url.includes('speech:recognize') ? { body: { results: [{ alternatives: [{ transcript: 'ನಮಸ್ಕಾರ' }] }, { alternatives: [{ transcript: 'ಎಲ್ಲರಿಗೂ' }] }] } }
    : { body: { data: { translations: [{ translatedText: 'ನಮಸ್ಕಾರ' }] } } });
  const g = googleTranslate({ key: 'K E+Y', fetchImpl: f }); await g.init();
  assert.equal(g.supports(lang('hi')), true); assert.equal(g.supports(lang('fil')), true, 'Filipino is sent as tl'); assert.equal(g.supports(lang('si')), false);
  assert.equal(await g.translate('नमस्ते', lang('hi'), lang('kn')), 'ನಮಸ್ಕಾರ');
  const c = f.calls.at(-1); assert.match(c.url, /translate\/v2\?key=K%20E%2BY$/); assert.deepEqual(c.json, { q: ['नमस्ते'], source: 'hi', target: 'kn', format: 'text' });
  const t = googleTts({ key: 'k', fetchImpl: f, prefer: ['Wavenet', 'Neural2', 'Standard'] }); assert.equal(await t.init(), 5);
  assert.deepEqual(t.voiceFor(lang('kn')), { name: 'kn-IN-Wavenet-A', languageCode: 'kn-IN' });
  assert.deepEqual(t.voiceFor(lang('zh-CN')), { name: 'cmn-CN-Wavenet-A', languageCode: 'cmn-CN' });
  assert.deepEqual(t.voiceFor(lang('en')), { name: 'en-GB-Neural2-A', languageCode: 'en-GB' }, 'falls back to another voice of the same language');
  assert.equal(t.voiceFor(lang('ne')), null);
  assert.equal((await t.synthesize('ನಮಸ್ಕಾರ', t.voiceFor(lang('kn')))).toString(), 'mp3');
  assert.deepEqual(f.calls.at(-1).json.voice, { languageCode: 'kn-IN', name: 'kn-IN-Wavenet-A' });
  const s = googleStt({ key: 'k', fetchImpl: f });
  assert.equal(await s.recognize(Buffer.from('audio'), 'audio/webm;codecs=opus', lang('kn'), 'kn-IN'), 'ನಮಸ್ಕಾರ ಎಲ್ಲರಿಗೂ');
  assert.equal(f.calls.at(-1).json.config.encoding, 'WEBM_OPUS'); assert.equal(f.calls.at(-1).json.config.languageCode, 'kn-IN');
  await assert.rejects(s.recognize(Buffer.from('a'), 'audio/mp4', lang('kn'), 'kn-IN'), /not supported/);
});

test('Azure: translate with region header and its own codes; voices', async () => {
  const f = recorder((url) => url.includes('/languages') ? { body: { translation: { hi: {}, 'zh-Hans': {}, 'mn-Cyrl': {} } } } : url.includes('voices/list') ? { body: [{ ShortName: 'ne-NP-HemkalaNeural', Locale: 'ne-NP' }] } : url.includes('/v1') ? { bytes: new TextEncoder().encode('MP3').buffer } : { body: [{ translations: [{ text: '你好', to: 'zh-Hans' }] }] });
  const a = azureTranslate({ key: 'k', region: 'centralindia', fetchImpl: f }); await a.init();
  assert.equal(a.supports(lang('zh-CN')), true); assert.equal(a.supports(lang('mn')), true); assert.equal(a.supports(lang('kn')), false);
  assert.equal(await a.translate('नमस्ते', lang('hi'), lang('zh-CN')), '你好');
  const c = f.calls.at(-1); assert.match(c.url, /from=hi&to=zh-Hans/); assert.equal(c.headers['Ocp-Apim-Subscription-Region'], 'centralindia'); assert.deepEqual(c.json, [{ Text: 'नमस्ते' }]);
  const t = azureTts({ key: 'k', region: 'centralindia', fetchImpl: f }); await t.init();
  const v = t.voiceFor(lang('ne')); assert.deepEqual(v, { name: 'ne-NP-HemkalaNeural', languageCode: 'ne-NP' });
  assert.equal((await t.synthesize('a < b & "c"', v)).toString(), 'MP3');
  assert.match(f.calls.at(-1).body, /a &lt; b &amp; &quot;c&quot;/); assert.match(f.calls.at(-1).url, /^https:\/\/centralindia\.tts\.speech\.microsoft\.com/);
});

test('Sarvam: direct Indian-language pairs with its codes', async () => {
  const f = recorder(() => ({ body: { translated_text: 'ನಮಸ್ಕಾರ' } }));
  const s = sarvamTranslate({ key: 'sk', fetchImpl: f });
  assert.equal(s.supports(lang('or')), true); assert.equal(s.supports(lang('ja')), false);
  assert.equal(await s.translate('नमस्ते', lang('hi'), lang('kn')), 'ನಮಸ್ಕಾರ');
  const c = f.calls[0]; assert.equal(c.url, 'https://api.sarvam.ai/translate'); assert.equal(c.headers['api-subscription-key'], 'sk');
  assert.deepEqual(c.json, { input: 'नमस्ते', source_language_code: 'hi-IN', target_language_code: 'kn-IN', model: 'sarvam-translate:v1' });
  assert.equal(sarvamTranslate({ key: 'k', model: 'mayura:v1' }).supports(lang('as')), false);
});

test('MyMemory: long text is split under its size limit', async () => {
  const f = recorder((url) => ({ body: { responseStatus: 200, responseData: { translatedText: 'T(' + new URL(url).searchParams.get('q').length + ')' } } }));
  const m = mymemoryTranslate({ fetchImpl: f });
  const long = Array.from({ length: 40 }, (_, i) => `यह वाक्य संख्या ${i} है।`).join(' ');
  const out = await m.translate(long, lang('hi'), lang('kn'));
  assert.ok(f.calls.length > 1); assert.equal(out.split(' ').length, f.calls.length);
  assert.ok(chunk(long).every((p) => Buffer.byteLength(p) <= 450)); assert.equal(chunk(long).join(' '), long);
  assert.equal(new URL(f.calls[0].url).searchParams.get('langpair'), 'hi|kn');
});

test('router: Indian pairs go to Sarvam, others to Google, and a failing engine falls back', async () => {
  const mk = (name, ok, sup) => ({ name, n: 0, init: async () => 0, supports: sup, translate: async function (t) { this.n++; if (!ok()) throw new Error('down'); return `${name}:${t}`; } });
  let sarvamUp = true;
  const sarvam = mk('sarvam', () => sarvamUp, (l) => ['hi', 'kn', 'en'].includes(l.id)), google = mk('google', () => true, () => true);
  const tr = new Translator([sarvam, google], { log: quiet }); await tr.init();
  assert.equal((await tr.translate('a', 'hi', 'kn')).provider, 'sarvam');
  assert.equal((await tr.translate('a', 'hi', 'ja')).provider, 'google');
  sarvamUp = false;
  assert.deepEqual(await tr.translate('b', 'hi', 'kn'), { text: 'google:b', provider: 'google' });
  const before = google.n; await tr.translate('b', 'hi', 'kn'); assert.equal(google.n, before, 'second time comes from the cache');
  await Promise.all([tr.translate('c', 'hi', 'kn'), tr.translate('c', 'hi', 'kn')]);
  assert.equal(google.n, before + 1, 'two listeners asking at once share one call');
  await assert.rejects(tr.translate('x', 'hi', 'xx'), /unknown language/);
});

test('an engine whose key is rejected is switched off at start-up', async () => {
  const bad = { name: 'google', init: async () => { throw new Error('HTTP 403 API key not valid'); }, supports: () => true, translate: async () => 'x' };
  const good = { name: 'azure', init: async () => 1, supports: () => true, translate: async () => 'ok' };
  const tr = new Translator([bad, good], { log: quiet }); await tr.init();
  assert.deepEqual(tr.status().map((s) => s.name), ['azure']);
});

test('language catalogue is consistent', () => {
  const ids = LANGUAGES.map((l) => l.id); assert.equal(new Set(ids).size, ids.length, 'no duplicate ids');
  for (const l of LANGUAGES) { assert.ok(l.name && l.native && l.speech && l.region, l.id); assert.match(l.speech, /^[a-z]{2,3}(-[A-Za-z]{2,4})*$/); }
  assert.equal(speechLocale('en', 'IN'), 'en-IN'); assert.equal(speechLocale('pt', 'PT'), 'pt-PT'); assert.equal(speechLocale('kn', 'US'), 'kn-IN'); assert.equal(speechLocale('bn', 'bd'), 'bn-BD');
  assert.ok(ids.length >= 95);
});
