// All settings come from environment variables (or a local .env file). No key is ever written in code.
try { process.loadEnvFile(); } catch { /* no .env file: fine */ }
const e = process.env, num = (v, d) => (Number.isFinite(+v) && v !== '' && v != null ? +v : d);

export const cfg = {
  port: num(e.PORT, 3000),
  appName: e.APP_NAME || 'Sabha Interpreter',
  defaultVenue: e.DEFAULT_VENUE || 'naveed',

  googleKey: e.GOOGLE_API_KEY || '',              // Cloud Translation + Text-to-Speech + Speech-to-Text
  geminiKey: e.GEMINI_API_KEY || e.GOOGLE_API_KEY || '', // a Gemini (AI Studio) key; the Google key is tried here too
  geminiModel: e.GEMINI_MODEL || '',              // empty = newest fast model on the account
  sarvamTtsModel: e.SARVAM_TTS_MODEL || 'bulbul:v3',
  sarvamSpeaker: e.SARVAM_SPEAKER || '',
  geminiTtsModel: e.GEMINI_TTS_MODEL || '',       // empty = newest Gemini speech model on the account
  geminiVoice: e.GEMINI_VOICE || 'Kore',
  geminiTts: (e.GEMINI_TTS || 'on') !== 'off',
  delegatePass: e.DELEGATE_PASS || 'Jai Jinendra', // what delegates type to enter
  guidePass: e.GUIDE_PASS || e.DELEGATE_PASS || 'Jai Jinendra', // what guides type to enter
  visitorIpEntries: num(e.VISITOR_IP_ENTRIES, 0), // optional cap per network address a day (0 = off; shared Wi-Fi makes a low cap unfair)
  visitorFreeEntries: num(e.VISITOR_FREE_ENTRIES, 3), // times a day a visitor may enter before a guide must let them in
  hostKey: e.HOST_KEY || e.ADMIN_KEY || '',       // organisers open the app with ?host=<this> for host tools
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
  translateOrder: (e.TRANSLATE_ORDER || 'sarvam,google,gemini,azure,mymemory').split(',').map((s) => s.trim()).filter(Boolean),

  dataDir: e.DATA_DIR === undefined ? 'data' : e.DATA_DIR, // where lasting state is kept; set DATA_DIR= (empty) to keep nothing
  liveUrl: (e.LIVE_URL || '').replace(/\/+$/, '').replace(/^http/, 'ws'), // only when the pages are served from another address than this server (Firebase Hosting in front): where the live connection goes, e.g. wss://sabha-xxxx.a.run.app
  publicUrl: (e.PUBLIC_URL || '').replace(/\/+$/, ''),     // the address printed in QR codes; empty = the address the page was opened on
  maxPeople: num(e.MAX_PEOPLE, 5000),             // people in one space at the same time
  phoneRegion: (e.PHONE_REGION || 'IN').toUpperCase(), // a number typed without + is read as a number of this country first
  phoneStrict: (e.PHONE_STRICT || 'on') !== 'off',   // also refuse made-up numbers such as 9999999999 or 1234567890
  requirePhone: (e.REQUIRE_PHONE || 'off') === 'on', // asking for a mobile number is off by default: the venue gate and the one-phone lock do that job
  visitorGate: (e.VISITOR_GATE || 'on') !== 'off',   // visitors can only enter by scanning the live code on the gate screen (needs HOST_KEY)
  gateSeconds: num(e.GATE_SECONDS, 30),             // how often the code on the gate screen changes
  oneDevice: (e.ONE_DEVICE || 'on') !== 'off',       // one person at a time on one phone
  visitorVoice: e.VISITOR_VOICE === 'server' ? 'server' : 'device', // visitors hear through their phone's own (free) voice; the server voice only where a phone has none
  sessionMinutes: num(e.SESSION_MINUTES, 150),     // each person's time in the venue before they are returned to the welcome screen; 0 = no limit
  serverVoiceMax: num(e.SERVER_VOICE_MAX, 150),    // above this many people in one room, listeners there use their device's own voice
  maxText: num(e.MAX_TEXT, 600),                  // characters per spoken phrase or typed message
  roomCharBudget: num(e.DAILY_CHAR_BUDGET || e.ROOM_CHAR_BUDGET, 1000000), // translated characters per day before it falls back to originals
  floorIdleMs: num(e.FLOOR_IDLE_MS, 120000),       // only when others are waiting to speak: silence after which the microphone passes on. 0 = never
  roomTtlMs: num(e.ROOM_TTL_HOURS, 12) * 3600e3,
  providerTimeoutMs: num(e.PROVIDER_TIMEOUT_MS, 7000),
};
