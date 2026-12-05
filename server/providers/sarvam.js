// Sarvam AI: direct translation between Indian languages (no English pivot) and English.
import { call } from './http.js';
const CODES = { en: 'en-IN', hi: 'hi-IN', bn: 'bn-IN', gu: 'gu-IN', kn: 'kn-IN', ml: 'ml-IN', mr: 'mr-IN', or: 'od-IN', pa: 'pa-IN', ta: 'ta-IN', te: 'te-IN',
  as: 'as-IN', brx: 'brx-IN', doi: 'doi-IN', kok: 'kok-IN', ks: 'ks-IN', mai: 'mai-IN', mni: 'mni-IN', ne: 'ne-IN', sa: 'sa-IN', sat: 'sat-IN', sd: 'sd-IN', ur: 'ur-IN' };
const VOICED = new Set(['bn', 'en', 'gu', 'hi', 'kn', 'ml', 'mr', 'or', 'pa', 'ta', 'te']); // languages Sarvam's Bulbul voices speak
const MAYURA = new Set(['en', 'hi', 'bn', 'gu', 'kn', 'ml', 'mr', 'or', 'pa', 'ta', 'te']); // mayura:v1 covers these only

export function sarvamTranslate({ key, model = 'sarvam-translate:v1', fetchImpl = fetch, timeout }) {
  return {
    name: 'sarvam', mixed: 'no', // needs one named source language, so mixed-language text goes to other engines first
    async init() { return Object.keys(CODES).length; },
    supports: (l) => (model.startsWith('mayura') ? MAYURA.has(l.id) : l.id in CODES),
    async translate(text, src, tgt) {
      const j = await call(fetchImpl, 'https://api.sarvam.ai/translate', {
        method: 'POST', timeout, headers: { 'Content-Type': 'application/json', 'api-subscription-key': key },
        body: JSON.stringify({ input: text, source_language_code: CODES[src.id], target_language_code: CODES[tgt.id], model }),
      });
      return j.translated_text;
    },
  };
}

/** Sarvam voices (Bulbul) for Indian languages. */
export function sarvamTts({ key, model = 'bulbul:v3', speaker = '', fetchImpl = fetch, timeout }) {
  return {
    name: 'sarvam',
    async init() { return VOICED.size; },
    voiceFor: (l) => (VOICED.has(l.id) ? { name: speaker || 'default', languageCode: CODES[l.id] } : null),
    async synthesize(text, voice) {
      const body = { text: text.slice(0, 2400), language_code: voice.languageCode, model, output_audio_codec: 'mp3', pace: 1.05 };
      if (speaker) body.speaker = speaker;
      const j = await call(fetchImpl, 'https://api.sarvam.ai/text-to-speech', { method: 'POST', timeout: Math.max(timeout || 0, 12000), headers: { 'Content-Type': 'application/json', 'api-subscription-key': key }, body: JSON.stringify(body) });
      if (!j.audios || !j.audios.length) throw new Error('no audio in reply');
      return Buffer.concat(j.audios.map((a) => Buffer.from(a, 'base64')));
    },
  };
}
