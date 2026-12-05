// Google Cloud: Translation (v2), Text-to-Speech (v1), Speech-to-Text (v1). One API key for all three.
import { call } from './http.js';
const TR = 'https://translation.googleapis.com/language/translate/v2';
const TTS = 'https://texttospeech.googleapis.com/v1';
const STT = 'https://speech.googleapis.com/v1/speech:recognize';

export function googleTranslate({ key, fetchImpl = fetch, timeout }) {
  let codes = null; // filled by init(); null = list unknown, try anyway
  const code = (l) => l.g || l.id;
  return {
    name: 'google',
    /** Reads Google's own language list so we never route a language it cannot handle. Returns [{language,name}]. */
    async init() {
      const j = await call(fetchImpl, `${TR}/languages?target=en&key=${encodeURIComponent(key)}`, { timeout });
      const list = j.data.languages; codes = new Set(list.map((x) => x.language)); return list;
    },
    supports: (l) => !codes || codes.has(code(l)),
    // mixed-language text (Hinglish and the like): no source is named, so Google detects what it really is
    async translate(text, src, tgt, { mixed = false } = {}) {
      const j = await call(fetchImpl, `${TR}?key=${encodeURIComponent(key)}`, {
        method: 'POST', timeout, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: [text], ...(mixed ? {} : { source: code(src) }), target: code(tgt), format: 'text' }),
      });
      return j.data.translations[0].translatedText;
    },
  };
}

export function googleTts({ key, fetchImpl = fetch, timeout, prefer = [] }) {
  let voices = []; // [{name, languageCodes}]
  const rank = (name) => { const i = prefer.findIndex((p) => name.includes(p)); return i < 0 ? prefer.length + (/Chirp|Studio/.test(name) ? 1 : 0) : i; };
  // exact locale first, then any voice of the same base language
  const pick = (locale) => {
    const base = locale.split('-')[0].toLowerCase();
    const exact = voices.filter((v) => v.languageCodes.some((c) => c.toLowerCase() === locale.toLowerCase()));
    const pool = exact.length ? exact : voices.filter((v) => v.languageCodes.some((c) => c.split('-')[0].toLowerCase() === base));
    if (!pool.length) return null;
    const v = pool.slice().sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name))[0];
    return { name: v.name, languageCode: exact.length ? v.languageCodes.find((c) => c.toLowerCase() === locale.toLowerCase()) : v.languageCodes[0] };
  };
  return {
    name: 'google',
    async init() { const j = await call(fetchImpl, `${TTS}/voices?key=${encodeURIComponent(key)}`, { timeout }); voices = j.voices || []; return voices.length; },
    voiceFor: (l, locale) => pick(l.tts || locale || l.speech),
    async synthesize(text, voice) {
      const j = await call(fetchImpl, `${TTS}/text:synthesize?key=${encodeURIComponent(key)}`, {
        method: 'POST', timeout, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: { text }, voice: { languageCode: voice.languageCode, name: voice.name }, audioConfig: { audioEncoding: 'MP3', speakingRate: 1.05 } }),
      });
      return Buffer.from(j.audioContent, 'base64');
    },
  };
}

/** Fallback recogniser for browsers without built-in speech recognition: one short clip in, text out. */
export function googleStt({ key, fetchImpl = fetch, timeout }) {
  return {
    name: 'google',
    async recognize(audio, mime, l, locale) {
      const wav = /wav/.test(mime), encoding = wav ? 'LINEAR16' : /webm/.test(mime) ? 'WEBM_OPUS' : /ogg/.test(mime) ? 'OGG_OPUS' : null;
      if (!encoding) throw new Error(`audio format ${mime || 'unknown'} is not supported`);
      const j = await call(fetchImpl, `${STT}?key=${encodeURIComponent(key)}`, {
        method: 'POST', timeout: Math.max(timeout, 20000), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: { encoding, ...(wav ? {} : { sampleRateHertz: 48000 }), languageCode: l.stt || locale || l.speech, enableAutomaticPunctuation: true }, audio: { content: audio.toString('base64') } }),
      });
      return (j.results || []).map((r) => r.alternatives && r.alternatives[0] ? r.alternatives[0].transcript : '').join(' ').trim();
    },
  };
}
