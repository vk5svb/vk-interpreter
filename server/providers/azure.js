// Microsoft Azure: Translator (text) and Speech (voices). Separate keys, both optional.
import { call } from './http.js';
const BASE = 'https://api.cognitive.microsofttranslator.com';

export function azureTranslate({ key, region, fetchImpl = fetch, timeout }) {
  let codes = null;
  const code = (l) => l.az || l.id;
  const headers = { 'Content-Type': 'application/json', 'Ocp-Apim-Subscription-Key': key };
  if (region) headers['Ocp-Apim-Subscription-Region'] = region;
  return {
    name: 'azure',
    async init() { const j = await call(fetchImpl, `${BASE}/languages?api-version=3.0&scope=translation`, { timeout }); codes = new Set(Object.keys(j.translation)); return codes.size; },
    supports: (l) => !codes || codes.has(code(l)),
    async translate(text, src, tgt, { mixed = false } = {}) {
      const q = new URLSearchParams({ 'api-version': '3.0', ...(mixed ? {} : { from: code(src) }), to: code(tgt) }); // mixed-language text: Azure detects the language itself
      const j = await call(fetchImpl, `${BASE}/translate?${q}`, { method: 'POST', timeout, headers, body: JSON.stringify([{ Text: text }]) });
      return j[0].translations[0].text;
    },
  };
}

const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function azureTts({ key, region, fetchImpl = fetch, timeout }) {
  let voices = []; // [{ShortName, Locale}]
  const host = `https://${region}.tts.speech.microsoft.com/cognitiveservices`;
  const pick = (locale) => {
    const base = locale.split('-')[0].toLowerCase();
    const v = voices.find((x) => x.Locale.toLowerCase() === locale.toLowerCase()) || voices.find((x) => x.Locale.split('-')[0].toLowerCase() === base);
    return v ? { name: v.ShortName, languageCode: v.Locale } : null;
  };
  return {
    name: 'azure',
    async init() { voices = await call(fetchImpl, `${host}/voices/list`, { timeout, headers: { 'Ocp-Apim-Subscription-Key': key } }); return voices.length; },
    voiceFor: (l, locale) => pick(locale || l.speech),
    synthesize: (text, voice) => call(fetchImpl, `${host}/v1`, {
      method: 'POST', timeout, raw: true,
      headers: { 'Ocp-Apim-Subscription-Key': key, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3', 'User-Agent': 'sabha-interpreter' },
      body: `<speak version='1.0' xml:lang='${voice.languageCode}'><voice name='${voice.name}'><prosody rate='+5%'>${xml(text)}</prosody></voice></speak>`,
    }),
  };
}
