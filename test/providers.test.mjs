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

test('Gemini: picks the newest fast model, one request for many languages, key kept out of the address', async () => {
  const { geminiTranslate, pickModel } = await import('../server/providers/gemini.js');
  const models = [{ name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.1-flash-lite', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-3.1-flash-image', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-4.0-flash-lite-preview', supportedGenerationMethods: ['generateContent'] }, { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] }];
  assert.equal(pickModel(models), 'gemini-3.5-flash-lite'); assert.equal(pickModel(models.slice(0, 1)), 'gemini-3.6-flash'); assert.equal(pickModel([]), null);
  const f = recorder((url) => url.includes(':generateContent') ? { body: { candidates: [{ content: { parts: [{ text: '```json\n{"kn":"ನಮಸ್ಕಾರ","th":"สวัสดี"}\n```' }] } }] } } : { body: { models } });
  const g = geminiTranslate({ key: 'AIza-secret', fetchImpl: f }); assert.equal(await g.init(), 'gemini-3.5-flash-lite');
  assert.deepEqual(await g.translateMany('नमस्ते', lang('hi'), [lang('kn'), lang('th')]), { kn: 'ನಮಸ್ಕಾರ', th: 'สวัสดี' });
  const c = f.calls.at(-1); assert.match(c.url, /models\/gemini-3\.5-flash-lite:generateContent$/); assert.ok(!c.url.includes('AIza')); assert.equal(c.headers['x-goog-api-key'], 'AIza-secret');
  assert.deepEqual(JSON.parse(c.json.contents[0].parts[0].text), { spoken_in: 'Hindi', translate_into: { kn: 'Kannada', th: 'Thai' }, text: 'नमस्ते' });
  assert.equal(c.json.generationConfig.responseMimeType, 'application/json');
  assert.equal(await g.translate('नमस्ते', lang('hi'), lang('kn')), 'ನಮಸ್ಕಾರ');
  const bad = geminiTranslate({ key: 'k', fetchImpl: recorder(() => ({ status: 403, body: { error: { message: 'API key not valid' } } })) });
  await assert.rejects(bad.init(), /HTTP 403/);
});

test('router: a batch engine gets one call for all languages; a language missing from its reply falls back', async () => {
  const batchCalls = [];
  const gem = { name: 'gemini', init: async () => 0, supports: () => true, translate: async (t, s, tg) => `g1:${tg.id}:${t}`,
    translateMany: async (t, s, tgts) => { batchCalls.push(tgts.map((x) => x.id)); return Object.fromEntries(tgts.filter((x) => x.id !== 'sw').map((x) => [x.id, `g:${x.id}:${t}`])); } };
  const tr = new Translator([gem], { log: quiet }); await tr.init();
  const out = tr.translateMany('hello', 'en', ['kn', 'th', 'sw', 'en', 'kn']);
  const res = Object.fromEntries(await Promise.all([...out].map(async ([k, v]) => [k, (await v).text])));
  assert.deepEqual(res, { kn: 'g:kn:hello', th: 'g:th:hello', sw: 'g1:sw:hello', en: 'hello' });
  assert.deepEqual(batchCalls, [['kn', 'th', 'sw']]);
  await Promise.all([...tr.translateMany('hello', 'en', ['kn', 'th'])].map(([, v]) => v)); assert.equal(batchCalls.length, 1, 'second time comes from the cache');
  const single = tr.translateMany('solo', 'en', ['ja']); assert.equal((await single.get('ja')).text, 'g1:ja:solo'); assert.equal(batchCalls.length, 1, 'one language needs no batch');
});

test('Sarvam voices: request format and which languages they cover', async () => {
  const { sarvamTts } = await import('../server/providers/sarvam.js');
  const f = recorder(() => ({ body: { request_id: 'r', audios: [Buffer.from('AB').toString('base64'), Buffer.from('CD').toString('base64')] } }));
  const t = sarvamTts({ key: 'sk', fetchImpl: f });
  assert.deepEqual(t.voiceFor(lang('kn')), { name: 'default', languageCode: 'kn-IN' }); assert.equal(t.voiceFor(lang('or')).languageCode, 'od-IN'); assert.equal(t.voiceFor(lang('th')), null);
  assert.equal((await t.synthesize('ನಮಸ್ಕಾರ', t.voiceFor(lang('kn')))).toString(), 'ABCD');
  const c = f.calls[0]; assert.equal(c.url, 'https://api.sarvam.ai/text-to-speech'); assert.equal(c.headers['api-subscription-key'], 'sk');
  assert.deepEqual(c.json, { text: 'ನಮಸ್ಕಾರ', language_code: 'kn-IN', model: 'bulbul:v3', output_audio_codec: 'mp3', pace: 1.05 });
});

test('a rejected Google key is reported with the reason and a fix, not silently replaced', async () => {
  const { createApp } = await import('../server/index.js'); const { Speech } = await import('../server/speech.js');
  const denied = async () => { throw new Error('HTTP 403 {"error":{"message":"Cloud Translation API has not been used in project 123 before or it is disabled."}}'); };
  const mk = (name) => ({ name, init: denied, supports: () => true, translate: async () => 'x' });
  const free = { name: 'mymemory', init: async () => 0, supports: () => true, translate: async () => 'x' };
  const ttsBad = { name: 'google', init: denied, voiceFor: () => null, synthesize: async () => Buffer.from('') };
  // the Google key is rejected by both Cloud Translation and Gemini: one clear problem, plus "no working engine" and "no voices"
  let app = await createApp({ engines: { translator: new Translator([mk('google'), mk('gemini'), free], { log: quiet }), speech: new Speech({ tts: [ttsBad], log: quiet }) }, log: quiet, borrowedGeminiKey: true });
  let p = app.problems(); app.hub.close();
  assert.deepEqual(p.map((x) => `${x.kind}:${x.name}`), ['translate:none', 'translate:google', 'voice:google', 'voice:none', 'gate:gate']); // the last: no HOST_KEY here, so the visitors' gate cannot be on
  assert.match(p[1].fix, /enable "Cloud Translation API"/); assert.match(p[2].fix, /Cloud Text-to-Speech API/); assert.match(p[1].reason, /disabled/);
  // the same key works as a Gemini key: Cloud Translation being off is then not a fault
  const gemOk = { name: 'gemini', model: 'gemini-3.5-flash-lite', init: async () => 'm', supports: () => true, translate: async () => 'x' };
  app = await createApp({ engines: { translator: new Translator([mk('google'), gemOk, free], { log: quiet }), speech: new Speech({ tts: [], log: quiet }) }, log: quiet, borrowedGeminiKey: true });
  p = app.problems(); app.hub.close();
  assert.deepEqual(p.map((x) => `${x.kind}:${x.name}`), ['voice:none', 'gate:gate']);
});

test('Gemini voices: picks the speech model, returns playable WAV', async () => {
  const { geminiTts, pickTtsModel, pcmToWav } = await import('../server/providers/gemini.js');
  const models = [{ name: 'models/gemini-3.1-flash-tts-preview' }, { name: 'models/gemini-2.5-flash-preview-tts' }, { name: 'models/gemini-3.5-flash-lite' }, { name: 'models/gemini-2.5-pro-preview-tts' }];
  assert.equal(pickTtsModel(models), 'gemini-3.1-flash-tts-preview'); assert.equal(pickTtsModel(models.slice(1)), 'gemini-2.5-flash-preview-tts'); assert.equal(pickTtsModel(models.slice(2, 3)), null);
  const pcm = Buffer.from([1, 2, 3, 4, 5, 6]);
  const f = recorder((url) => url.includes(':generateContent') ? { body: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }] } }] } } : { body: { models } });
  const t = geminiTts({ key: 'AIza', fetchImpl: f }); assert.equal(await t.init(), 'gemini-3.1-flash-tts-preview');
  assert.deepEqual(t.voiceFor(lang('kn')), { name: 'Kore', languageCode: 'kn-IN' }); assert.ok(t.voiceFor(lang('th')));
  const wav = await t.synthesize('ನಮಸ್ಕಾರ', t.voiceFor(lang('kn')));
  assert.equal(wav.mime, 'audio/wav'); assert.equal(wav.toString('ascii', 0, 4), 'RIFF'); assert.equal(wav.toString('ascii', 8, 12), 'WAVE'); assert.equal(wav.readUInt32LE(24), 24000); assert.equal(wav.readUInt32LE(40), 6); assert.deepEqual([...wav.subarray(44)], [...pcm]);
  const c = f.calls.at(-1); assert.match(c.url, /gemini-3\.1-flash-tts-preview:generateContent$/); assert.deepEqual(c.json.generationConfig, { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } } });
  assert.equal(c.json.contents[0].parts[0].text, 'ನಮಸ್ಕಾರ'); assert.equal(pcmToWav(Buffer.alloc(0), 16000).readUInt32LE(24), 16000);
  await assert.rejects(geminiTts({ key: 'k', fetchImpl: recorder(() => ({ body: { models: models.slice(2, 3) } })) }).init(), /no Gemini speech model/);
});

test('mixed languages (Hinglish, Kanglish, English from someone who chose Kannada) go to the engine that understands them', async () => {
  const { looksMixed } = await import('../server/translate.js');
  assert.equal(looksMixed('मुझे यह बहुत अच्छा लगा', lang('hi')), false, 'plain Hindi');
  assert.equal(looksMixed('mujhe yeh exhibition bahut accha laga', lang('hi')), true, 'Hindi typed in Latin letters with English words');
  assert.equal(looksMixed('यह presentation बहुत interesting थी', lang('hi')), true, 'Hindi with English words');
  assert.equal(looksMixed('This is very nice', lang('kn')), true, 'English from someone who chose Kannada');
  assert.equal(looksMixed('This is very nice', lang('en')), false, 'plain English');
  assert.equal(looksMixed('यह बहुत अच्छा है', lang('en')), true, 'Hindi from someone who chose English');
  const seen = [];
  const engine = (name, mixed) => ({ name, mixed, async init() {}, supports: () => true, async translate(text, src, tgt, o) { seen.push([name, !!(o && o.mixed)]); return `${name}:${tgt.id}`; } });
  const t = new Translator([engine('sarvam', 'no'), engine('google'), engine('gemini', 'good')], { log: quiet }); await t.init();
  assert.equal((await t.translate('मुझे यह बहुत अच्छा लगा', 'hi', 'kn')).provider, 'sarvam', 'pure Hindi keeps the usual order');
  assert.equal((await t.translate('mujhe yeh exhibition bahut accha laga', 'hi', 'kn')).provider, 'gemini', 'Hinglish goes to Gemini first');
  assert.deepEqual(seen.at(-1), ['gemini', true]);
  // without Gemini, Google is used and is not told a source language, so it detects the real one
  const f = recorder(() => ({ body: { data: { translations: [{ translatedText: 'ok' }] } } }));
  const g = googleTranslate({ key: 'k', fetchImpl: f });
  await g.translate('naanu office ge hogta idini', lang('kn'), lang('hi'), { mixed: true });
  assert.deepEqual(f.calls.at(-1).json, { q: ['naanu office ge hogta idini'], target: 'hi', format: 'text' });
  const t2 = new Translator([engine('sarvam', 'no'), engine('google')], { log: quiet }); await t2.init();
  assert.equal((await t2.translate('naanu office ge hogta idini', 'kn', 'hi')).provider, 'google');
});

test('Gemini listens for browsers that have no recogniser (iPhone browsers other than Safari): WAV in, words out', async () => {
  const { geminiStt } = await import('../server/providers/gemini.js');
  const f = recorder((url) => url.includes('/models?') ? { body: { models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }] } } : { body: { candidates: [{ content: { parts: [{ text: '"नमस्ते everyone"' }] } }] } });
  const s = geminiStt({ key: 'k', fetchImpl: f });
  assert.equal(await s.recognize(Buffer.from('RIFFdata'), 'audio/wav', lang('hi')), 'नमस्ते everyone');
  const c = f.calls.at(-1); assert.match(c.url, /gemini-2\.5-flash:generateContent$/); assert.equal(c.headers['x-goog-api-key'], 'k');
  assert.equal(c.json.contents[0].parts[1].inlineData.mimeType, 'audio/wav'); assert.match(c.json.contents[0].parts[0].text, /Hindi/);
  await assert.rejects(s.recognize(Buffer.from('x'), 'video/quicktime', lang('hi')), /not supported/);
});
