// Small shared helpers for the pages.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** el('li', {class:'x', onclick: fn}, 'text', childNode) : builds DOM without innerHTML, so user text can never become markup. */
export function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k === 'text') n.textContent = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return n;
}

let toastTimer;
export function toast(msg, ms = 3200) {
  const t = $('#toast'); if (!t) return;
  t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
export async function copy(text, done = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { window.prompt('Copy this:', text); }
}
export async function api(path, opts) {
  const r = await fetch(path, opts), j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { status: r.status });
  return j;
}
export const store = {
  get(k, where = localStorage) { try { return JSON.parse(where.getItem(k)); } catch { return null; } },
  set(k, v, where = localStorage) { try { where.setItem(k, JSON.stringify(v)); } catch { /* storage may be blocked */ } },
  del(k, where = localStorage) { try { where.removeItem(k); } catch { /* ignore */ } },
};

// ---------------------------------------------------------------- countries (names come from the browser, in English)
const CODES = 'AF AL DZ AD AO AG AR AM AU AT AZ BS BH BD BB BY BE BZ BJ BT BO BA BW BR BN BG BF BI CV KH CM CA CF TD CL CN CO KM CG CD CR CI HR CU CY CZ DK DJ DM DO EC EG SV GQ ER EE SZ ET FJ FI FR GA GM GE DE GH GR GD GT GN GW GY HT HN HK HU IS IN ID IR IQ IE IL IT JM JP JO KZ KE KI KP KR KW KG LA LV LB LS LR LY LI LT LU MO MG MW MY MV ML MT MH MR MU MX FM MD MC MN ME MA MZ MM NA NR NP NL NZ NI NE NG MK NO OM PK PW PS PA PG PY PE PH PL PT QA RO RU RW KN LC VC WS SM ST SA SN RS SC SL SG SK SI SB SO ZA SS ES LK SD SR SE CH SY TW TJ TZ TH TL TG TO TT TN TR TM TV UG UA AE GB US UY UZ VU VA VE VN YE ZM ZW'.split(' ');
let regionNames; try { regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { regionNames = null; }
export const countryName = (cc) => { try { return (cc && regionNames && regionNames.of(cc)) || cc || ''; } catch { return cc || ''; } };
export const COUNTRIES = CODES.map((cc) => ({ cc, name: countryName(cc) })).sort((a, b) => a.name.localeCompare(b.name));
export function guessCountry() {
  const m = (navigator.language || '').match(/-([A-Z]{2})$/i); if (m) return m[1].toUpperCase();
  try { const tz = Intl.DateTimeFormat().resolvedOptions().timeZone; if (tz === 'Asia/Calcutta' || tz === 'Asia/Kolkata') return 'IN'; } catch { /* ignore */ }
  return '';
}

/** Small flag picture for a country (bundled, so it also shows on Windows, which has no flag emoji). */
export const flagUrl = (cc) => (/^[A-Za-z]{2}$/.test(cc || '') ? `flags/${cc.toLowerCase()}.png` : null);
export function flagImg(cc, cls = 'flag') {
  const url = flagUrl(cc); if (!url) return null;
  const img = el('img', { class: cls, src: url, alt: cc, title: countryName(cc), width: 20, height: 15, loading: 'lazy' });
  img.addEventListener('error', () => img.replaceWith(el('span', { class: 'cc' }, cc)));
  return img;
}
/** Colours a person can pick for their figure instead of their flag. */
export const AVATAR_COLORS = ['#c62f3d', '#e8891a', '#d4a514', '#1f8a54', '#12827c', '#2f6fd0', '#6a45c9', '#c2408f'];
export const ROLE_NAMES = { guide: 'Guide', delegate: 'Delegate', visitor: 'Visitor', host: 'Organiser' };
/** A steady id for this browser, so a visitor's free entries can be counted without an account. */
export function deviceId() {
  let id = store.get('si:device');
  if (!id) { id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()); store.set('si:device', id); }
  return id;
}

// ---------------------------------------------------------------- languages
/** A steady colour per language, used for seats on the map and the edge of transcript lines. */
export function langColor(id) {
  let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${(h * 7) % 360}, 62%, 44%)`;
}
export function fillLanguageSelect(select, cfg, value) {
  select.textContent = '';
  for (const region of cfg.regions) {
    const items = cfg.languages.filter((l) => l.region === region); if (!items.length) continue;
    const g = el('optgroup', { label: region });
    for (const l of items) g.append(el('option', { value: l.id }, l.native && l.native !== l.name ? `${l.name} · ${l.native}` : l.name));
    select.append(g);
  }
  if (value && cfg.languages.some((l) => l.id === value)) select.value = value;
}
export function guessLanguage(cfg) {
  const nav = (navigator.language || 'en').toLowerCase(), base = nav.split('-')[0];
  const exact = cfg.languages.find((l) => l.id.toLowerCase() === nav) || cfg.languages.find((l) => l.id === base) || (base === 'zh' && cfg.languages.find((l) => l.id === 'zh-CN'));
  return exact ? exact.id : 'en';
}
export const firstName = (name) => { const w = String(name || '').trim().split(/\s+/); return (w[0].length <= 4 && w[1] && /\.$/.test(w[0]) ? w.slice(0, 2).join(' ') : w[0]).slice(0, 14); };
export const speechLocale = (l, country) => (l && ((l.locales && l.locales[(country || '').toUpperCase()]) || l.speech)) || 'en-US';
export const timeOf = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
