// All settings come from environment variables (or a local .env file). No key is ever written in code.
try { process.loadEnvFile(); } catch { /* no .env file: fine */ }
const e = process.env, num = (v, d) => (Number.isFinite(+v) && v !== '' && v != null ? +v : d);

export const cfg = {
  port: num(e.PORT, 3000),
  appName: e.APP_NAME || 'Sabha Interpreter',
  adminKey: e.ADMIN_KEY || '',                    // if set, creating a room needs this key
  defaultVenue: e.DEFAULT_VENUE || 'naveed',

  googleKey: e.GOOGLE_API_KEY || '',              // Cloud Translation + Text-to-Speech + Speech-to-Text
  googleTtsPrefer: (e.GOOGLE_TTS_PREFER || 'Wavenet,Neural2,Standard').split(',').map((s) => s.trim()).filter(Boolean),
  azureKey: e.AZURE_TRANSLATOR_KEY || '',
  azureRegion: e.AZURE_TRANSLATOR_REGION || '',
  azureSpeechKey: e.AZURE_SPEECH_KEY || '',
  azureSpeechRegion: e.AZURE_SPEECH_REGION || '',
  sarvamKey: e.SARVAM_API_KEY || '',
  sarvamModel: e.SARVAM_MODEL || 'sarvam-translate:v1',
  mymemoryEmail: e.MYMEMORY_EMAIL || '',
  freeFallback: (e.FREE_FALLBACK || 'on') !== 'off', // keyless MyMemory engine, for first tests only
  mock: e.MOCK_TRANSLATE === '1',                 // offline test engine: "[kn] text"
  translateOrder: (e.TRANSLATE_ORDER || 'sarvam,google,azure,mymemory').split(',').map((s) => s.trim()).filter(Boolean),

  maxPeople: num(e.MAX_PEOPLE, 60),
  maxText: num(e.MAX_TEXT, 600),                  // characters per spoken phrase or typed message
  roomCharBudget: num(e.ROOM_CHAR_BUDGET, 400000), // translated characters per room before it falls back to originals
  floorIdleMs: num(e.FLOOR_IDLE_MS, 25000),
  roomTtlMs: num(e.ROOM_TTL_HOURS, 12) * 3600e3,
  providerTimeoutMs: num(e.PROVIDER_TIMEOUT_MS, 7000),
};
