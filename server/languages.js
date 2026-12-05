// Language catalogue. Focus: South Asia, South-East and East Asia, and the wider Global South,
// plus the working languages of G20 / BRICS+ style meetings.
//
// id      app-wide code (also the default code sent to translation engines)
// speech  default locale for speech recognition and voices (BCP-47); locales{} refines it by country
// g / az  code overrides for Google / Azure when they differ from id
// The server checks every entry against each engine's live language list at start-up,
// so an entry an engine does not support is simply not routed to it.

const L = (id, name, native, speech, region, o = {}) => Object.assign({ id, name, native, speech, region }, o);
const IN = 'India', SA = 'South Asia', SEA = 'South-East Asia', EA = 'East Asia', WCA = 'West and Central Asia',
  AF = 'Africa', AM = 'Americas and Pacific', EU = 'Europe';

export const LANGUAGES = [
  L('en', 'English', 'English', 'en-US', IN, { locales: { IN: 'en-IN', GB: 'en-GB', AU: 'en-AU', ZA: 'en-ZA', NG: 'en-NG', KE: 'en-KE', PH: 'en-PH', SG: 'en-SG', NZ: 'en-NZ', IE: 'en-IE', GH: 'en-GH', TZ: 'en-TZ', LK: 'en-IN', BD: 'en-IN', NP: 'en-IN', PK: 'en-IN' } }),
  L('hi', 'Hindi', 'हिन्दी', 'hi-IN', IN),
  L('kn', 'Kannada', 'ಕನ್ನಡ', 'kn-IN', IN),
  L('ta', 'Tamil', 'தமிழ்', 'ta-IN', IN, { locales: { LK: 'ta-LK', SG: 'ta-SG', MY: 'ta-MY' } }),
  L('te', 'Telugu', 'తెలుగు', 'te-IN', IN),
  L('ml', 'Malayalam', 'മലയാളം', 'ml-IN', IN),
  L('mr', 'Marathi', 'मराठी', 'mr-IN', IN),
  L('gu', 'Gujarati', 'ગુજરાતી', 'gu-IN', IN),
  L('bn', 'Bengali', 'বাংলা', 'bn-IN', IN, { locales: { BD: 'bn-BD' } }),
  L('pa', 'Punjabi', 'ਪੰਜਾਬੀ', 'pa-IN', IN, { stt: 'pa-Guru-IN' }),
  L('or', 'Odia', 'ଓଡ଼ିଆ', 'or-IN', IN),
  L('as', 'Assamese', 'অসমীয়া', 'as-IN', IN),
  L('ur', 'Urdu', 'اردو', 'ur-IN', IN, { rtl: 1, locales: { PK: 'ur-PK' } }),
  L('sa', 'Sanskrit', 'संस्कृतम्', 'sa-IN', IN),
  L('kok', 'Konkani', 'कोंकणी', 'kok-IN', IN, { g: 'gom', az: 'gom' }),
  L('mai', 'Maithili', 'मैथिली', 'mai-IN', IN),
  L('sd', 'Sindhi', 'سنڌي', 'sd-IN', IN, { rtl: 1 }),
  L('ks', 'Kashmiri', 'कॉशुर', 'ks-IN', IN),
  L('doi', 'Dogri', 'डोगरी', 'doi-IN', IN),
  L('mni', 'Manipuri (Meitei)', 'ꯃꯩꯇꯩꯂꯣꯟ', 'mni-IN', IN, { g: 'mni-Mtei' }),
  L('brx', 'Bodo', 'बड़ो', 'brx-IN', IN),
  L('sat', 'Santali', 'ᱥᱟᱱᱛᱟᱲᱤ', 'sat-IN', IN, { g: 'sat-Latn' }),
  L('bho', 'Bhojpuri', 'भोजपुरी', 'bho-IN', IN),
  L('tcy', 'Tulu', 'ತುಳು', 'tcy-IN', IN),

  L('ne', 'Nepali', 'नेपाली', 'ne-NP', SA),
  L('si', 'Sinhala', 'සිංහල', 'si-LK', SA),
  L('dz', 'Dzongkha', 'རྫོང་ཁ', 'dz-BT', SA),
  L('dv', 'Dhivehi', 'ދިވެހި', 'dv-MV', SA, { rtl: 1 }),
  L('ps', 'Pashto', 'پښتو', 'ps-AF', SA, { rtl: 1 }),
  L('fa', 'Persian / Dari', 'فارسی', 'fa-IR', SA, { rtl: 1, locales: { AF: 'fa-AF' } }),

  L('id', 'Indonesian', 'Bahasa Indonesia', 'id-ID', SEA),
  L('ms', 'Malay', 'Bahasa Melayu', 'ms-MY', SEA),
  L('th', 'Thai', 'ไทย', 'th-TH', SEA),
  L('vi', 'Vietnamese', 'Tiếng Việt', 'vi-VN', SEA),
  L('fil', 'Filipino', 'Filipino', 'fil-PH', SEA, { g: 'tl' }),
  L('my', 'Burmese', 'မြန်မာ', 'my-MM', SEA),
  L('km', 'Khmer', 'ខ្មែរ', 'km-KH', SEA),
  L('lo', 'Lao', 'ລາວ', 'lo-LA', SEA),
  L('jv', 'Javanese', 'Basa Jawa', 'jv-ID', SEA, { g: 'jw' }),
  L('su', 'Sundanese', 'Basa Sunda', 'su-ID', SEA),
  L('ceb', 'Cebuano', 'Cebuano', 'ceb-PH', SEA),
  L('tet', 'Tetum', 'Tetun', 'tet-TL', SEA),

  L('zh-CN', 'Chinese (Mandarin, Simplified)', '简体中文', 'zh-CN', EA, { az: 'zh-Hans', stt: 'cmn-Hans-CN', tts: 'cmn-CN' }),
  L('zh-TW', 'Chinese (Mandarin, Traditional)', '繁體中文', 'zh-TW', EA, { az: 'zh-Hant', stt: 'cmn-Hant-TW', tts: 'cmn-TW' }),
  L('yue', 'Cantonese', '粵語', 'yue-Hant-HK', EA, { stt: 'yue-Hant-HK', tts: 'yue-HK' }),
  L('ja', 'Japanese', '日本語', 'ja-JP', EA),
  L('ko', 'Korean', '한국어', 'ko-KR', EA),
  L('mn', 'Mongolian', 'Монгол', 'mn-MN', EA, { az: 'mn-Cyrl' }),
  L('bo', 'Tibetan', 'བོད་སྐད་', 'bo-CN', EA),

  L('ar', 'Arabic', 'العربية', 'ar-SA', WCA, { rtl: 1, tts: 'ar-XA', locales: { EG: 'ar-EG', AE: 'ar-AE', MA: 'ar-MA', IQ: 'ar-IQ', JO: 'ar-JO', DZ: 'ar-DZ', TN: 'ar-TN', KW: 'ar-KW', QA: 'ar-QA', LB: 'ar-LB', OM: 'ar-OM', BH: 'ar-BH' } }),
  L('tr', 'Turkish', 'Türkçe', 'tr-TR', WCA),
  L('he', 'Hebrew', 'עברית', 'he-IL', WCA, { rtl: 1, g: 'iw' }),
  L('kk', 'Kazakh', 'Қазақша', 'kk-KZ', WCA),
  L('uz', 'Uzbek', 'Oʻzbekcha', 'uz-UZ', WCA),
  L('ky', 'Kyrgyz', 'Кыргызча', 'ky-KG', WCA),
  L('tg', 'Tajik', 'Тоҷикӣ', 'tg-TJ', WCA),
  L('tk', 'Turkmen', 'Türkmençe', 'tk-TM', WCA),
  L('az', 'Azerbaijani', 'Azərbaycanca', 'az-AZ', WCA),
  L('hy', 'Armenian', 'Հայերեն', 'hy-AM', WCA),
  L('ka', 'Georgian', 'ქართული', 'ka-GE', WCA),
  L('ku', 'Kurdish (Kurmanji)', 'Kurdî', 'ku-TR', WCA),

  L('sw', 'Swahili', 'Kiswahili', 'sw-KE', AF, { locales: { TZ: 'sw-TZ' } }),
  L('am', 'Amharic', 'አማርኛ', 'am-ET', AF),
  L('ha', 'Hausa', 'Hausa', 'ha-NG', AF),
  L('yo', 'Yoruba', 'Yorùbá', 'yo-NG', AF),
  L('ig', 'Igbo', 'Igbo', 'ig-NG', AF),
  L('zu', 'Zulu', 'isiZulu', 'zu-ZA', AF),
  L('xh', 'Xhosa', 'isiXhosa', 'xh-ZA', AF),
  L('af', 'Afrikaans', 'Afrikaans', 'af-ZA', AF),
  L('st', 'Sesotho', 'Sesotho', 'st-ZA', AF),
  L('tn', 'Setswana', 'Setswana', 'tn-ZA', AF),
  L('sn', 'Shona', 'chiShona', 'sn-ZW', AF),
  L('so', 'Somali', 'Soomaali', 'so-SO', AF),
  L('om', 'Oromo', 'Afaan Oromoo', 'om-ET', AF),
  L('ti', 'Tigrinya', 'ትግርኛ', 'ti-ET', AF),
  L('rw', 'Kinyarwanda', 'Ikinyarwanda', 'rw-RW', AF),
  L('lg', 'Luganda', 'Luganda', 'lg-UG', AF),
  L('ln', 'Lingala', 'Lingála', 'ln-CD', AF),
  L('mg', 'Malagasy', 'Malagasy', 'mg-MG', AF),
  L('ny', 'Chichewa', 'Chichewa', 'ny-MW', AF),
  L('wo', 'Wolof', 'Wolof', 'wo-SN', AF),
  L('ak', 'Twi (Akan)', 'Twi', 'ak-GH', AF),

  L('es', 'Spanish', 'Español', 'es-ES', AM, { locales: { MX: 'es-MX', AR: 'es-AR', CO: 'es-CO', CL: 'es-CL', PE: 'es-PE', VE: 'es-VE', US: 'es-US', CU: 'es-US', BO: 'es-BO', EC: 'es-EC', UY: 'es-UY', PY: 'es-PY' } }),
  L('pt', 'Portuguese', 'Português', 'pt-BR', AM, { locales: { PT: 'pt-PT', AO: 'pt-PT', MZ: 'pt-PT' } }),
  L('ht', 'Haitian Creole', 'Kreyòl ayisyen', 'ht-HT', AM),
  L('qu', 'Quechua', 'Runasimi', 'qu-PE', AM, { az: 'quz' }),
  L('gn', 'Guarani', "Avañe'ẽ", 'gn-PY', AM),
  L('ay', 'Aymara', 'Aymar aru', 'ay-BO', AM),
  L('mi', 'Māori', 'Te reo Māori', 'mi-NZ', AM),
  L('sm', 'Samoan', 'Gagana Sāmoa', 'sm-WS', AM),
  L('fj', 'Fijian', 'Vosa Vakaviti', 'fj-FJ', AM),
  L('to', 'Tongan', 'Lea fakatonga', 'to-TO', AM),

  L('fr', 'French', 'Français', 'fr-FR', EU, { locales: { CA: 'fr-CA', BE: 'fr-BE', CH: 'fr-CH' } }),
  L('ru', 'Russian', 'Русский', 'ru-RU', EU),
  L('de', 'German', 'Deutsch', 'de-DE', EU),
  L('it', 'Italian', 'Italiano', 'it-IT', EU),
  L('uk', 'Ukrainian', 'Українська', 'uk-UA', EU),
  L('pl', 'Polish', 'Polski', 'pl-PL', EU),
  L('nl', 'Dutch', 'Nederlands', 'nl-NL', EU),
  L('el', 'Greek', 'Ελληνικά', 'el-GR', EU),
  L('sr', 'Serbian', 'Српски', 'sr-RS', EU, { az: 'sr-Cyrl' }),
];

export const REGIONS = [IN, SA, SEA, EA, WCA, AF, AM, EU];
const BY_ID = new Map(LANGUAGES.map((l) => [l.id, l]));

/** Languages added at run time from an engine's own list (captions only, no curated speech data). */
const ALIASES = new Set(['zh', 'iw', 'jw', 'tl', 'no', 'mni', 'pa-Arab', 'ms-Arab', 'crh-Latn']); // other spellings of languages already listed
export function addExtraLanguage(id, name) {
  if (!id || !name || ALIASES.has(id) || BY_ID.has(id) || LANGUAGES.some((l) => l.g === id)) return;
  const l = { id, name, native: name, speech: id, region: 'More languages', extra: true };
  LANGUAGES.push(l); BY_ID.set(id, l);
}
export const lang = (id) => BY_ID.get(id);
export const isLang = (id) => BY_ID.has(id);

/** Speech locale for a language, refined by the delegate's country when we know a better match. */
export function speechLocale(id, country) {
  const l = BY_ID.get(id); if (!l) return id;
  return (l.locales && l.locales[(country || '').toUpperCase()]) || l.speech;
}
