// The app: one welcome screen, then the venue. You stand in a room, see who else is there,
// read and hear them in your language. Delegates and guides also speak; a guide looks after a room.
import { $, $$, el, toast, api, store, COUNTRIES, countryName, guessCountry, langColor, fillLanguageSelect, guessLanguage, speechLocale, timeOf, flagImg, flagUrl, AVATAR_COLORS, ROLE_NAMES, deviceId } from './util.js';
import { createMap } from './map.js';
import { Mic, Voice, isIOS, isAndroid } from './speech.js';

const params = new URLSearchParams(location.search);
const HOST_KEY = params.get('host') || store.get('si:host', sessionStorage) || '';
if (params.get('host')) store.set('si:host', params.get('host'), sessionStorage);
const SPACE = (params.get('space') || 'main').toLowerCase();
const S = { cfg: null, venue: null, venueId: null, code: null, me: null, people: [], floors: {}, rooms: {}, requests: [], about: null, talk: 'idle', seen: new Map(), mine: new Map(), viewKind: 'zone', closed: false, retry: 0 };
const prefs = Object.assign({ sound: true, same: false, orig: true }, store.get('si:prefs') || {});
const voice = new Voice();
let map = null, mic = null, lastInterim = 0, liveTimer = null, joinAvatar = null, meAvatar = null;

const L = (id) => S.cfg.languages.find((l) => l.id === id);
const langName = (id) => { const l = L(id); return l ? l.native || l.name : id; };
const langEnglish = (id) => { const l = L(id); return l ? l.name : id; };
const person = (id) => S.people.find((p) => p.id === id);
const zoneOf = (id) => S.venue.zones.find((z) => z.id === id);
const myZone = () => zoneOf(S.me && S.me.zone);
const send = (o) => { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(o)); };
const sessionKey = () => `si:${S.venueId}.${SPACE}`;
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const isGuide = (p) => !!p && (p.role === 'guide' || p.role === 'host');
/** Am I the guide of this room? (An organiser is, in every room.) */
const inCharge = (zoneId) => !!S.me && (S.me.role === 'host' || (S.me.role === 'guide' && S.me.charge === zoneId));
const mayTalk = () => { const c = person(S.me && S.me.id); return !!c && c.can; };
const room = (id) => S.rooms[id] || {};
const MIC_SVG = '<path d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 0 0-7 0v6A3.5 3.5 0 0 0 12 15zm6.5-3.5a1 1 0 0 0-2 0 4.5 4.5 0 0 1-9 0 1 1 0 0 0-2 0 6.5 6.5 0 0 0 5.5 6.4V20H8.5a1 1 0 0 0 0 2h7a1 1 0 0 0 0-2H13v-2.1a6.5 6.5 0 0 0 5.5-6.4z"/><line class="slash" x1="4" y1="3" x2="20" y2="21"/>';
function micIcon() { const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('class', 'mic on'); svg.setAttribute('role', 'img'); svg.innerHTML = MIC_SVG; return svg; }
/** The next room on the route after the one you are in (step 1), or the one before it (step -1). */
const nearZone = (step) => { const zs = S.venue.zones, i = zs.findIndex((z) => z.id === (S.me && S.me.zone)); return (i >= 0 && zs[i + step]) || null; };
const nextZone = () => nearZone(1), prevZone = () => nearZone(-1);

// ---------------------------------------------------------------- time left in this visit: a countdown that is always on screen
/** 9000000 ms -> "2:30:00". */
export const clock = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)), p = (n) => String(n).padStart(2, '0'); return `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`; };
function tickTimer() {
  const box = $('#timer'), end = S.me && S.endAt;
  if (!end) { box.hidden = true; return; }
  const left = end - Date.now();
  box.hidden = false; $('#timer-left').textContent = clock(left);
  box.classList.toggle('soon', left <= 15 * 60e3 && left > 5 * 60e3); box.classList.toggle('last', left <= 5 * 60e3);
}
setInterval(tickTimer, 1000);
const wide = () => window.innerWidth > 860;

/** True when this part of the screen already shows exactly this data. The venue sends an update whenever anything
 *  changes in any room; redrawing only on a real change keeps buttons from being replaced under someone's finger. */
function unchanged(node, data) { const sig = JSON.stringify(data); if (node.dataset.sig === sig) return true; node.dataset.sig = sig; return false; }

function gone(title, msg) {
  S.closed = true; S.endAt = 0; stopTalking(true); voice.stop();
  $('#gone-title').textContent = title; $('#gone-msg').textContent = msg; $('#gone').hidden = false;
  for (const d of $$('dialog[open]')) d.close();
}

// ---------------------------------------------------------------- start
(async function boot() {
  try { S.cfg = await api('/api/config'); } catch (err) { return gone('Could not connect', err.message); }
  S.venueId = S.cfg.venues.some((v) => v.id === params.get('venue')) ? params.get('venue') : S.cfg.defaultVenue;
  const base = `venues/${S.venueId}/`;
  try { S.venue = await api(base + 'venue.json'); } catch { return gone('Venue not found', 'This venue is not installed on the server.'); }
  document.title = `${S.venue.name} · ${S.cfg.app}`;
  document.body.classList.toggle('hide-orig', !prefs.orig);
  $('#join-title').textContent = `Welcome to ${S.venue.name.split(/[,(]/)[0].trim()}`;

  map = createMap($('#view'), S.venue, base, {
    onStatus: (t) => { $('#map-status').hidden = !t; $('#map-status').textContent = t; },
    onZone: (id) => goTo(id),
    onPerson: (id) => showPerson(id),
    onHover: (hit, e) => {
      const tip = $('#map-tip'), z = hit.zone && zoneOf(hit.zone), p = hit.person && person(hit.person);
      const text = p ? `${p.name} · ${[ROLE_NAMES[p.role], countryName(p.country), langName(p.lang)].filter(Boolean).join(' · ')}` : (z ? (S.me && z.id === S.me.zone ? `${z.name} · you are here` : `Walk to ${z.name}`) : '');
      tip.hidden = !text || !e; if (text && e) { tip.textContent = text; tip.style.left = e.clientX + 'px'; tip.style.top = e.clientY + 'px'; }
    },
  });
  map.update({ people: [], me: null, floors: {}, rooms: {} });
  // tell the map which parts of the window the panels cover, so it keeps the venue in the free part
  const insets = () => map.setInsets(wide() ? { right: $('#panel').offsetWidth + 12, left: $('#rooms-card').classList.contains('folded') ? 0 : $('#rooms-card').offsetWidth + 12 } : {});
  S.insets = insets; insets(); window.addEventListener('resize', () => { insets(); map.view(S.viewKind, S.me && S.me.zone); });
  map.view('venue');

  if (S.cfg.engines.test) setupNote('Test mode: translations are placeholders like "[kn] text", not real.');
  else if (!S.cfg.ok.translate) setupNote('Translation is not set up on this server yet, so most words will appear as they were spoken.', true);

  setupJoin(); setupUi();
  const saved = store.get(sessionKey(), sessionStorage);
  if (saved && saved.pid) connect(saved); else $('#join').showModal();
})();
function setupNote(text, link) { const n = $('#setup-note'); n.hidden = false; n.textContent = text + ' '; if (link) n.append(el('a', { href: 'setup.html', target: '_blank', rel: 'noopener' }, 'Organisers: open the setup check.')); }

// ---------------------------------------------------------------- welcome
/** The row of figure choices: the country's flag, or one of a few colours. */
function avatarPicker(box, country, value) {
  const api2 = { value: value || 'flag', country, draw() {
    box.textContent = ''; const url = flagUrl(api2.country);
    const flag = el('button', { type: 'button', class: 'av flag', 'aria-pressed': api2.value === 'flag', title: url ? `Flag of ${countryName(api2.country)}` : 'Choose a country to use its flag', disabled: !url, onclick: () => { api2.value = 'flag'; api2.draw(); } }, url ? el('img', { src: url, alt: '' }) : 'Flag');
    box.append(flag, ...AVATAR_COLORS.map((c) => el('button', { type: 'button', class: 'av', style: `--c:${c}`, 'aria-pressed': api2.value === c, 'aria-label': `Colour ${c}`, onclick: () => { api2.value = c; api2.draw(); } })));
    if (api2.value === 'flag' && !url) flag.setAttribute('aria-pressed', 'false');
  } };
  api2.draw(); return api2;
}
function fillRoomSelect(select, value, none) {
  select.textContent = ''; select.append(el('option', { value: '' }, none));
  for (const g of S.venue.groups || ['Rooms']) { const og = el('optgroup', { label: g }); for (const z of S.venue.zones.filter((q) => (q.group || 'Rooms') === g)) og.append(el('option', { value: z.id }, z.sub ? `${z.name} · ${z.sub}` : z.name)); if (og.children.length) select.append(og); }
  select.value = value && zoneOf(value) ? value : '';
}
/** Visitors enter by scanning the live code at the entrance. The scanned code is swapped for a ticket that lives only in this tab. */
const GATE_MSG = 'Visitors enter by scanning the QR code on the screen at the entrance. Please scan it with your phone camera.';
const ticketOk = (t) => /^\d{10,16}\./.test(t || '') && Number(String(t).split('.')[0]) > Date.now();
function gateSetup(on) {
  const g = { on, ticket: '', note: '', ready: Promise.resolve() };
  if (!on) return g;
  const saved = store.get('si:gate', sessionStorage); if (ticketOk(saved)) g.ticket = saved;
  const t = params.get('t');
  if (t) {
    g.ready = api(`/api/gate/enter?t=${encodeURIComponent(t)}`).then((r) => { g.ticket = r.ticket || ''; store.set('si:gate', g.ticket, sessionStorage); g.note = ''; })
      .catch((err) => { g.note = err.message; })
      .finally(() => { try { const u = new URL(location.href); u.searchParams.delete('t'); history.replaceState(null, '', u); } catch { /* ignore */ } }); // the code is not left in the address bar
  }
  return g;
}
function setupJoin() {
  const profile = store.get('si:profile') || {}, country = $('#j-country'), free = S.cfg.limits.visitorFreeEntries;
  country.append(el('option', { value: '' }, 'Prefer not to say'), ...COUNTRIES.map((c) => el('option', { value: c.cc }, c.name)));
  country.value = profile.country ?? guessCountry();
  fillLanguageSelect($('#j-lang'), S.cfg, profile.lang || guessLanguage(S.cfg));
  fillRoomSelect($('#j-charge'), profile.charge, 'I will choose inside');
  $('#j-name').value = profile.name || '';
  const gate = S.gate = gateSetup(!!S.cfg.limits.visitorGate && !HOST_KEY);
  const needPhone = S.cfg.limits.requirePhone && !HOST_KEY; $('#f-phone').hidden = !needPhone; $('#j-phone').value = profile.phone || '';
  // a plain tip for the phone in hand (the QR codes for Android and iPhone lead here too)
  const tip = $('#j-tip'), d = isIOS ? 'ios' : isAndroid ? 'android' : params.get('d'), safari = isIOS && !/CriOS|FxiOS|EdgiOS|OPiOS|FBAN|FBAV|Instagram|Line\//i.test(navigator.userAgent);
  if (d === 'ios') { tip.hidden = false; tip.textContent = (safari || !isIOS ? 'iPhone and iPad: ' : 'iPhone and iPad: this works best in Safari (open this page there). ') + 'tap Test sound once before entering. If you hear nothing, switch off silent mode (the switch on the side) and turn the volume up. Earphones are best in the hall.'; }
  else if (d === 'android') { tip.hidden = false; tip.textContent = 'Android: use Chrome. Tap Test sound once before entering, and allow the microphone when asked.'; }
  joinAvatar = avatarPicker($('#j-avatar'), country.value, profile.avatar);
  country.addEventListener('change', () => { joinAvatar.country = country.value; joinAvatar.draw(); });
  const HINTS = {
    visitor: `${gate.on ? 'Scan the QR code at the entrance to come in. ' : ''}No pass needed. You listen and read in your own language. ${free} free entries a day; after that a guide lets you in.${S.cfg.limits.sessionMinutes ? ` Each visit lasts up to ${S.cfg.limits.sessionMinutes / 60} hours.` : ''}`,
    delegate: 'You listen, speak and type, in your own language. Enter the pass for delegates.',
    guide: 'You look after one room: you can always speak, mute the room, and let delegates speak. Enter the pass for guides.',
  };
  let role = HOST_KEY ? 'delegate' : (params.get('as') === 'visitor' ? 'visitor' : (profile.role in HINTS ? profile.role : 'visitor'));
  const setRole = (r) => {
    role = r; for (const b of $$('#j-role button')) b.setAttribute('aria-checked', b.dataset.v === r);
    $('#j-role-hint').textContent = HOST_KEY ? 'You opened the organiser link: you will enter with the controls of a guide in every room.' : HINTS[r];
    $('#f-pass').hidden = r === 'visitor' || !!HOST_KEY; $('#f-charge').hidden = r !== 'guide' || !!HOST_KEY; $('#join-err').textContent = '';
    gateNote();
  };
  // the "scan the code" note: shown when a visitor has no ticket, and taken away again once the scanned code has been accepted
  let settled = !params.get('t'), noted = false; // with a code in the address we wait for the answer before saying anything
  const gateNote = () => {
    const need = gate.on && role === 'visitor' && !gate.ticket, err = $('#join-err');
    if (need && settled) { err.textContent = gate.note || GATE_MSG; noted = true; } else if (!need && noted) { err.textContent = ''; noted = false; }
  };
  gate.ready.then(() => { settled = true; gateNote(); });
  for (const b of $$('#j-role button')) b.addEventListener('click', () => setRole(b.dataset.v));
  setRole(role);
  $('#join').addEventListener('cancel', (e) => e.preventDefault());
  $('#test-sound').addEventListener('click', () => testSound($('#j-lang').value, country.value, $('#test-result'), $('#test-sound')));
  $('#j-lang').addEventListener('change', () => { $('#test-result').textContent = ''; });
  $('#join-form').addEventListener('submit', async (e) => {
    e.preventDefault(); voice.unlock();
    const j = { role, name: $('#j-name').value.trim(), country: country.value, lang: $('#j-lang').value, avatar: joinAvatar.value, charge: role === 'guide' ? $('#j-charge').value || undefined : undefined, device: deviceId(), phone: needPhone ? $('#j-phone').value.trim() : undefined };
    if (!j.name) { $('#join-err').textContent = 'Please enter your name.'; return; }
    if (needPhone) { const bad = phoneProblem(j.phone); if (bad) { $('#join-err').textContent = bad; $('#j-phone').focus(); return; } }
    if (role !== 'visitor' && !HOST_KEY && !$('#j-pass').value.trim()) { $('#join-err').textContent = 'Please enter the pass.'; $('#j-pass').focus(); return; }
    if (role === 'visitor' && gate.on) { await gate.ready; if (!ticketOk(gate.ticket)) { gate.ticket = ''; $('#join-err').textContent = gate.note || GATE_MSG; return; } }
    store.set('si:profile', j); // the pass itself is kept only for this browser tab
    $('#join-err').textContent = ''; $('#join-go').disabled = true; $('#join-go').textContent = 'Entering…';
    connect({ ...j, pass: role === 'visitor' ? undefined : $('#j-pass').value, ticket: role === 'visitor' && gate.on ? gate.ticket : undefined });
  });
  $('#waiting-cancel').addEventListener('click', () => { send({ type: 'cancel' }); dropSocket(); showJoin(''); });
}
/** Back to the welcome form (after leaving, a refusal, or cancelling a wait). */
function showJoin(err) {
  $('#waiting').hidden = true; $('#join-form').hidden = false; $('#join-err').textContent = err || '';
  $('#join-go').disabled = false; $('#join-go').textContent = 'Enter the venue';
  if (!$('#join').open) $('#join').showModal();
}
function dropSocket() { const ws = S.ws; S.ws = null; clearInterval(S.pinger); if (ws) { try { ws.close(); } catch { /* ignore */ } } }
/** Visitors hear through their own phone's voice first (it costs nothing); the server's voice is the way out where a phone has none. */
function ownVoice(role) { return role === 'visitor' && ((S.cfg && S.cfg.limits) || {}).visitorVoice !== 'server'; }
const roleNow = () => { const b = $('#j-role [aria-checked="true"]'); return b ? b.dataset.v : null; };
/** Only guides are sent this: an engine has reached its limit, or is back. */
function renderEngines(notes) { const n = $('#engine-note'); n.hidden = !(notes && notes.length); n.textContent = ''; for (const t of notes || []) n.append(el('p', {}, t)); }
/** Plays a sample sentence in a language, the same way other people will be voiced, and says plainly what happened. */
async function testSound(langId, country, out, btn) {
  const l = L(langId); btn.disabled = true; out.textContent = 'Playing…';
  try {
    const s = await api(`/api/sample/${encodeURIComponent(langId)}`);
    out.textContent = s.text;
    const how = await voice.test({ url: s.audio ? `/api/sample/${encodeURIComponent(langId)}/audio` : null, text: s.text, locale: speechLocale(l, country), own: ownVoice(S.me ? S.me.role : roleNow()) });
    out.textContent = how ? `"${s.text}"` : `This device has no ${l.name} voice. You will read other people in ${l.name}, but not hear them.`;
    if (how && !s.translated) out.textContent += ' (Translation is not set up yet, so this was in English.)';
  } catch (err) { out.textContent = `Could not play the test: ${err.message}`; }
  btn.disabled = false;
}

function connect(join) {
  if (S.closed) return;
  S.join = join;
  const ws = S.ws = new WebSocket(`${S.cfg.liveUrl || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`}/ws?venue=${encodeURIComponent(S.venueId)}&space=${encodeURIComponent(SPACE)}`);
  ws.onopen = () => { ws.send(JSON.stringify({ type: 'join', ...join, resume: S.resume || undefined, key: HOST_KEY || undefined, zone: S.me ? S.me.zone : (join.zone || params.get('room') || undefined) })); };
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } const h = on[m.type]; if (h) h(m); };
  ws.onclose = () => {
    if (S.ws !== ws) return; // we closed it ourselves
    // a dropped connection must not turn the microphone off: it stays on, what is said meanwhile is held and sent once we are back
    if (S.talk === 'live') S.resume = true; else stopTalking(true);
    if (S.me) $('#room-sub').textContent = 'Reconnecting…';
    if (S.closed) return;
    S.retry = Math.min(S.retry + 1, 6);
    setTimeout(() => { if (S.ws === ws) connect(S.me ? { ...S.join, pid: S.me.id, token: S.me.token } : S.join); }, Math.min(8000, 600 * 2 ** (S.retry - 1)));
  };
  clearInterval(S.pinger); S.pinger = setInterval(() => send({ type: 'ping' }), 20000);
}

/** A first check of the mobile number on the phone itself, so obvious slips are caught at once. The server makes the real check. */
export function phoneProblem(typed) {
  const t = String(typed || '').trim(), d = t.replace(/\D/g, '');
  if (!d) return 'Please enter your mobile number.';
  if (/[^\d\s+().-]/.test(t)) return 'A mobile number has only digits.';
  if (d.length < 7) return 'That mobile number is too short.';
  if (d.length > 15) return 'That mobile number is too long.';
  return '';
}

// ---------------------------------------------------------------- messages from the server
const on = {
  welcome(m) {
    const first = !S.me; S.me = { ...m.you }; S.code = m.space; S.retry = 0;
    S.endAt = m.you.left != null ? Date.now() + m.you.left : 0; tickTimer();
    store.set(sessionKey(), { ...S.join, pid: m.you.id, token: m.you.token, zone: m.you.zone }, sessionStorage);
    if ($('#join').open) $('#join').close();
    $('#waiting').hidden = true; $('#join-form').hidden = false; $('#join-go').disabled = false; $('#join-go').textContent = 'Enter the venue';
    on.state(m.state);
    if (first) {
      for (const u of m.history) addUtterance(u);
      if (m.visits) addSystem(`You are a visitor: entry ${m.visits.used} of ${m.visits.free} free entries today.`);
      map.view('zone', S.me.zone); pressView('zone');
    }
    if (S.resume) { if (S.talk === 'live') send({ type: 'floor', action: 'request' }); else S.resume = false; } // carry on speaking after a reconnect; the answer arrives as a floor message
    renderMe();
  },
  waiting(m) {
    $('#join-form').hidden = true; $('#waiting').hidden = false; $('#waiting-msg').textContent = m.msg;
    $('#waiting-guides').textContent = m.guides ? 'Keep this page open. You will enter as soon as a guide agrees.' : 'No guide is online right now. Keep this page open, or ask at the registration desk.';
    if (!$('#join').open) $('#join').showModal();
  },
  refused(m) { store.del(sessionKey(), sessionStorage); dropSocket(); S.me = null; if (m.code === 'gate') { store.del('si:gate', sessionStorage); if (S.gate) S.gate.ticket = ''; } showJoin(m.msg); if (m.code === 'pass') $('#j-pass').select(); if (m.code === 'phone') $('#j-phone').select(); },
  // The server sends only what changed: the people of my room, the numbers of every room, my own card, visitors waiting (guides).
  state(m) {
    if (m.people) S.people = m.people;                        // the whole room (on arriving or walking in)
    if (m.gone) S.people = S.people.filter((p) => !m.gone.includes(p.id)); // afterwards only who went…
    if (m.up) for (const c of m.up) { const i = S.people.findIndex((p) => p.id === c.id); if (i >= 0) S.people[i] = c; else S.people.push(c); } // …and who came or changed
    if (m.floors) S.floors = m.floors;
    if (m.rooms) S.rooms = m.rooms;
    if (m.requests) S.requests = m.requests;
    if (m.you) { // in a very full room not everyone is listed, but I always am
      const i = S.people.findIndex((p) => p.id === m.you.id); if (i >= 0) S.people[i] = m.you; else S.people.push(m.you);
      if (S.me) Object.assign(S.me, { zone: m.you.zone, lang: m.you.lang, role: m.you.role, charge: m.you.charge || null, avatar: m.you.avatar });
    }
    if (S.me) S.people = S.people.filter((p) => p.zone === S.me.zone);
    map.update({ people: S.people.map((p) => ({ ...p, langName: langName(p.lang), roleName: p.role === 'delegate' ? '' : ROLE_NAMES[p.role] })), me: S.me && S.me.id, floors: S.floors, rooms: S.rooms });
    renderRoom(); renderGuide(); renderComposer(); renderRooms();
  },
  utterance(m) { addUtterance(m); },
  interim(m) { const name = m.name || (person(m.from) || {}).name; if (!name) return; showLive(name, m.text === '…' ? '' : m.text); map.caption(m.from, name, m.text, true); },
  floor(m) {
    S.resume = false;
    if (m.event === 'granted') { if (S.talk === 'live') flushHeld(); else startTalking(); }
    else if (m.event === 'queued') { if (S.talk === 'live') { if (mic) mic.stop(); voice.pause(false); awake(false); held.length = 0; } setTalk('asking'); renderComposer(); }
    else { stopTalking(true); if (m.msg) toast(m.msg, 4500); }
  },
  moved(m) {
    S.me.zone = m.zone; stopTalking(true); voice.stop(); hideLive();
    const saved = store.get(sessionKey(), sessionStorage); if (saved) store.set(sessionKey(), { ...saved, zone: m.zone }, sessionStorage);
    $('#log').textContent = ''; S.seen.clear(); $('#empty').hidden = false;
    for (const u of m.history) addUtterance(u);
    S.people = S.people.filter((p) => p.id === S.me.id); S.floors = {}; // the new room's people follow in the next message
    renderRoom(); renderGuide(); renderComposer(); renderRooms(); map.view('zone', m.zone); pressView('zone');
    closeRooms();
  },
  about(m) { if (!S.about || !m.id || S.about.id !== m.id) $('#about').classList.remove('open'); S.about = m.id ? m : null; renderAbout(); },
  notice(m) { toast(m.msg, 5500); },
  engines(m) { renderEngines(m.notes); },
  error(m) { if (m.code === 'floor' && S.talk !== 'live') return; toast(m.msg, 4200); if (m.code === 'floor' || m.code === 'muted') stopTalking(true); },
  left(m) { backToWelcome(m && m.msg); },
  removed(m) { store.del(sessionKey(), sessionStorage); gone('You have left the venue', m.msg); },
  ended(m) { store.del(sessionKey(), sessionStorage); gone('This space is closed', m.msg); },
  pong() {},
};
/** After Leave: forget this visit and show the welcome screen again. */
function backToWelcome(msg) {
  store.del(sessionKey(), sessionStorage); stopTalking(true); voice.stop(); hideLive(); dropSocket();
  S.me = null; S.endAt = 0; tickTimer(); S.people = []; S.floors = {}; S.rooms = {}; S.requests = []; S.about = null; S.seen.clear();
  $('#log').textContent = ''; $('#empty').hidden = false; $('#here').textContent = ''; delete $('#here').dataset.sig; delete $('#guide-bar').dataset.sig; $('#guide-bar').hidden = true; renderEngines(null); $('#room-note').hidden = true; $('#about').hidden = true;
  $('#room-name').textContent = '…'; $('#room-sub').textContent = 'You have left the venue.'; $('#where-name').textContent = '…'; $('#me-name').textContent = 'Me';
  for (const d of $$('dialog[open]')) d.close();
  map.update({ people: [], me: null, floors: {}, rooms: {} }); map.view('venue'); pressView('venue'); renderRooms(); closeRooms();
  $('#copy-chat').hidden = true; $('#next-room').hidden = true; $('#prev-room').hidden = true;
  showJoin(msg || '');
}

// ---------------------------------------------------------------- the conversation
function scrollLog(force) { const box = $('#scroll'); if (force || box.scrollHeight - box.scrollTop - box.clientHeight < 180) box.scrollTop = box.scrollHeight; }
function roleBadge(role) { return role === 'guide' ? el('span', { class: 'badge' }, 'Guide') : role === 'host' ? el('span', { class: 'badge' }, 'Organiser') : role === 'visitor' ? el('span', { class: 'badge quiet' }, 'Visitor') : null; }
function addSystem(text) { $('#empty').hidden = true; $('#log').append(el('li', { class: 'sys' }, text)); scrollLog(true); }

function addUtterance(u) {
  const src = L(u.src), mine = L(u.lang), shown = u.tr ?? u.text, translated = u.tr != null, prev = S.seen.get(u.id);
  const li = el('li', { class: (u.self ? 'self' : '') + (u.role === 'guide' || u.role === 'host' ? ' guide' : ''), style: `--lc:${langColor(u.src)}` },
    el('div', { class: 'who' },
      el('b', {}, u.self ? 'You' : u.name), flagImg(u.country), roleBadge(u.role === 'visitor' ? null : u.role),
      el('span', {}, translated ? `${langName(u.src)} → ${langName(u.lang)}` : langName(u.src)), el('time', {}, timeOf(u.ts)),
      !u.self ? el('button', { class: 'replay', title: 'Play this aloud', onclick: () => speak(u, true) }, '▶ Play') : null),
    el('p', { class: 'tr', dir: (translated ? mine : src)?.rtl ? 'rtl' : 'auto', lang: translated ? u.lang : u.src }, shown),
    translated ? el('p', { class: 'orig', dir: 'auto', lang: u.src }, u.text) : null,
    u.failed === 'error' ? el('p', { class: 'flag-note' }, `Could not be translated into ${langEnglish(u.lang)}. These are the original words.`) : null,
    u.failed === 'budget' ? el('p', { class: 'flag-note' }, "Today's translation allowance is used up. These are the original words.") : null);
  if (prev && prev.isConnected) prev.replaceWith(li); else { $('#log').append(li); while ($('#log').children.length > 300) $('#log').firstChild.remove(); }
  S.seen.set(u.id, li); if (S.seen.size > 400) S.seen.delete(S.seen.keys().next().value);
  S.mine.set(u.id, { ts: u.ts, name: u.name, room: (zoneOf(u.zone) || {}).name, src: u.src, text: u.text, tr: u.tr });
  $('#empty').hidden = true; scrollLog(u.self);
  if (u.old) return;
  hideLive();
  if (u.self) { if (u.kind === 'voice') map.caption(u.from, 'You', u.text); return; }
  map.caption(u.from, u.name, shown);
  speak(u, false);
}
/** Reads a phrase aloud in the listener's language: the server's voice if there is one, else this device's own. */
function speak(u, forced) {
  const translated = u.tr != null;
  if (!forced) { if (!prefs.sound || S.talk === 'live') return; if (!translated && !(prefs.same && u.lang === u.src)) return; }
  voice.unlock();
  voice.say({ url: u.audio ? `/api/tts/${S.code}/${u.id}/${encodeURIComponent(u.lang)}` : null, text: u.tr ?? u.text, locale: speechLocale(L(u.lang), S.me.country), own: ownVoice(S.me.role) });
}
function showLive(name, text) {
  const box = $('#live'); box.hidden = false; box.querySelector('b').textContent = `${name} is speaking…`; box.querySelector('span').textContent = text;
  scrollLog(); clearTimeout(liveTimer); liveTimer = setTimeout(hideLive, 6000);
}
function hideLive() { $('#live').hidden = true; clearTimeout(liveTimer); }

function renderAbout() {
  const a = S.about, z = myZone(), mayEdit = z && inCharge(z.id), box = $('#about');
  box.hidden = !a && !mayEdit; if (box.hidden) return;
  $('#about-title').textContent = z && z.kind === 'exhibit' ? 'About this domain' : 'About this place';
  $('#about-edit').hidden = !mayEdit; $('#about-edit').textContent = a ? 'Edit' : 'Write';
  $('#about-text').textContent = a ? (a.tr ?? a.text) : 'No explanation has been written for this place yet.';
  $('#about-listen').hidden = !a;
  const text = $('#about-text'); $('#about-more').hidden = !a || (text.scrollHeight <= text.clientHeight + 4 && !box.classList.contains('open')); $('#about-more').textContent = box.classList.contains('open') ? 'Show less' : 'Read all';
  $('#about-note').textContent = !a ? '' : a.pending ? `Translating into ${langEnglish(S.me.lang)}…` : (a.tr != null ? `Translated from ${langEnglish(a.src)}` : (a.src !== S.me.lang ? `Shown in ${langEnglish(a.src)}` : ''));
}

// ---------------------------------------------------------------- speaking
// The microphone stays on until the speaker taps Stop. (A guide can still take over, mute, or end a turn.)
function setTalk(state) { S.talk = state; }
const held = []; // phrases said while the connection was down
function flushHeld() { const now = Date.now(); for (const h of held.splice(0)) if (now - h.at < 30000) send({ type: 'say', text: h.t, kind: 'voice' }); }
let wakeLock = null; // keeps the phone's screen on while speaking: a locked screen stops the microphone
async function awake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock && document.visibilityState === 'visible') { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    else if (!on && wakeLock) { const w = wakeLock; wakeLock = null; await w.release(); }
  } catch { /* not allowed or not supported: fine */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.talk === 'live') { awake(true); if (mic) mic.wake(); } });
async function startTalking() {
  if (S.talk === 'live') return;
  if (!mic) mic = new Mic({
    onInterim: (t) => { const now = Date.now(); if (now - lastInterim > 350) { lastInterim = now; send({ type: 'interim', text: t }); } },
    onFinal: (t) => { if (S.ws && S.ws.readyState === 1 && !S.resume) send({ type: 'say', text: t, kind: 'voice' }); else if (held.length < 20) held.push({ t, at: Date.now() }); },
    onError: (msg, fatal) => { toast(msg, 5000); if (fatal) stopTalking(); },
    upload: async (blob) => (await api(`/api/stt/${S.code}?pid=${S.me.id}&token=${S.me.token}`, { method: 'POST', headers: { 'Content-Type': blob.type }, body: blob })).text,
  });
  voice.pause(true);
  try { await mic.start(speechLocale(L(S.me.lang), S.me.country), { serverStt: S.cfg.engines.serverStt }); setTalk('live'); awake(true); renderComposer(); }
  catch (err) { voice.pause(false); toast(err.message, 6000); send({ type: 'floor', action: 'release' }); setTalk('idle'); renderComposer(); }
}
/** Stops the microphone. quiet = the server already knows, so nothing is sent. */
function stopTalking(quiet = false) {
  const was = S.talk; if (mic) mic.stop(); voice.pause(false); awake(false); S.resume = false; held.length = 0;
  if (!quiet && (was === 'live' || was === 'asking')) setTimeout(() => send({ type: 'floor', action: 'release' }), was === 'live' ? 900 : 0); // let the last words arrive first
  setTalk('idle'); if (S.me) renderComposer();
}
/** The big button: Speak or Stop for people who may talk, Raise hand for a delegate in a muted room. */
function pressTalk() {
  voice.unlock(); if (!S.me || S.me.role === 'visitor') return;
  Mic.prime(); // iPhones: sound machinery may only be started from a tap
  if (S.talk !== 'idle') return stopTalking();
  if (!mayTalk()) { const c = person(S.me.id); return send({ type: 'hand', up: !(c && c.hand) }); }
  if (!Mic.hasNative && !(S.cfg.engines.serverStt && Mic.canRecord)) return toast(isIOS ? 'This browser cannot turn speech into text. Open this page in Safari, or type your message.' : 'This browser cannot turn speech into text. Use Chrome or Edge, or type your message.', 6000);
  setTalk('asking'); send({ type: 'floor', action: 'request' }); renderComposer();
}
function goTo(zoneId) {
  if (!S.me) return;
  if (zoneId === S.me.zone) { map.view('zone', zoneId); pressView('zone'); closeRooms(); return; }
  if (S.talk !== 'idle') stopTalking();
  send({ type: 'move', zone: zoneId });
}

// ---------------------------------------------------------------- drawing the room
function renderMe() {
  if (!S.me) return;
  $('#me-name').textContent = `${S.me.name} · ${langName(S.me.lang)}`; $('#me-dot').style.setProperty('--lc', S.me.avatar && S.me.avatar[0] === '#' ? S.me.avatar : langColor(S.me.lang));
  renderSound(); renderComposer();
}
function renderSound() {
  if (!S.me) return;
  const l = L(S.me.lang), how = voice.how(l, speechLocale(l, S.me.country), ownVoice(S.me.role)), line = $('#sound-line');
  line.classList.toggle('warn', prefs.sound && !how);
  $('#sound-text').textContent = !prefs.sound ? 'Sound is off: text only.' : how ? `Sound is on: you hear others in ${l.name}.` : `No ${l.name} voice on this device: text only.`;
  $('#sound-toggle').textContent = prefs.sound ? 'Turn sound off' : 'Turn sound on';
}
function personChip(p, speakerId) {
  const me = p.id === S.me.id, lone = p.role === 'delegate' && !p.can && !room(p.zone).muteAll; // muted individually
  return el('button', { class: 'person' + (p.id === speakerId ? ' speaking' : '') + (p.hand ? ' hand' : '') + (p.role === 'visitor' ? ' visitor' : ''), title: `${p.name} · ${[ROLE_NAMES[p.role], countryName(p.country), langEnglish(p.lang)].filter(Boolean).join(' · ')}`, onclick: () => (me ? openMe() : showPerson(p.id)) },
    p.hand ? el('span', { class: 'hand-up', title: 'Hand raised' }, '✋') : null,
    flagImg(p.country) || el('span', { class: 'dot', style: `--lc:${langColor(p.lang)}` }), el('b', {}, me ? 'You' : p.name), el('span', { class: 'lg' }, langName(p.lang)), roleBadge(p.role), lone ? el('span', { class: 'badge quiet' }, 'Muted') : null);
}
function renderRoom() {
  const z = myZone(); if (!z) return;
  const here = S.people.filter((p) => p.zone === z.id), langs = new Set(here.map((p) => p.lang)), f = S.floors[z.id] || {}, total = Math.max(here.length, room(z.id).n || 0), extra = total - here.length;
  $('#where-name').textContent = z.name; $('#room-name').textContent = `${S.venue.zones.indexOf(z) + 1}. ${z.name}`;
  $('#room-sub').textContent = (z.sub ? z.sub + ' · ' : '') + (total <= 1 ? 'You are the only one here right now.' : `${count(total, 'person', 'people')} here` + (extra ? '' : `, speaking ${count(langs.size, 'language', 'languages')}`));
  const nx = nextZone(), nb = $('#next-room'); nb.hidden = !nx; if (nx) { nb.textContent = `Next: ${nx.name} ▶`; nb.onclick = () => goTo(nx.id); }
  const pv = prevZone(), pb = $('#prev-room'); pb.hidden = !pv; if (pv) { pb.title = `Previous: ${pv.name}`; pb.setAttribute('aria-label', `Go back to the previous room: ${pv.name}`); pb.onclick = () => goTo(pv.id); }
  $('#copy-chat').hidden = S.me.role === 'visitor';
  const order = (p) => (p.id === S.me.id ? 16 : 0) + (p.id === f.speaker ? 8 : 0) + (p.hand ? 4 : 0) + (isGuide(p) ? 2 : 0) + (p.role === 'delegate' ? 1 : 0);
  const box = $('#here'), mutedNow = !!room(z.id).muteAll;
  here.sort((a, b) => order(b) - order(a) || a.name.localeCompare(b.name));
  if (!unchanged(box, [S.me.id, f.speaker, mutedNow, extra, box.classList.contains('open'), here.map((p) => [p.id, p.name, p.country, p.lang, p.role, p.hand, p.can])])) {
    box.textContent = ''; for (const p of here) box.append(personChip(p, f.speaker));
    if (extra > 0) box.append(el('span', { class: 'person visitor', style: 'cursor:default' }, `and ${extra} more`));
  }
  const more = $('#here-more'); more.hidden = box.scrollHeight <= box.clientHeight + 4 && !box.classList.contains('open');
  more.textContent = box.classList.contains('open') ? 'Show fewer' : (extra > 0 ? 'Show more people' : `Show all ${here.length} people`);
  // one line everyone sees: who the guide is, and whether the room is muted
  const guides = room(z.id).guides || [], muted = !!room(z.id).muteAll, note = $('#room-note'), iGuide = S.me.role === 'guide' && S.me.charge === z.id;
  note.hidden = !guides.length && !muted; note.classList.toggle('muted-room', muted); note.textContent = '';
  if (guides.length) { const others = guides.slice(); if (iGuide) { const i = others.indexOf(S.me.name); if (i >= 0) others.splice(i, 1); others.unshift('you'); } note.append(el('b', {}, guides.length === 1 ? 'Guide: ' : 'Guides: '), others.join(', '), '. '); }
  if (muted) note.append('The room is muted: only the guide speaks. Delegates can raise a hand.');
  renderAbout();
}
/** The guide's own controls: mute the room, answer raised hands, let waiting visitors in. */
function renderGuide() {
  const bar = $('#guide-bar'), z = myZone(); bar.hidden = !isGuide(S.me) || !z; if (bar.hidden) return;
  const mine = inCharge(z.id), muted = !!room(z.id).muteAll, here = S.people.filter((p) => p.zone === z.id), act = $('#gb-action');
  if (unchanged(bar, [z.id, mine, muted, S.me.charge, S.requests.map((r) => r.id), here.filter((q) => q.role === 'delegate').map((q) => [q.id, q.name, q.lang, q.hand, q.can])])) return;
  if (mine) {
    $('#gb-text').textContent = muted ? 'You are the guide here. The room is muted.' : 'You are the guide here. Everyone can speak.';
    act.textContent = muted ? 'Let everyone speak' : 'Mute everyone'; act.className = 'btn tiny' + (muted ? '' : ' primary');
    act.onclick = () => send({ type: 'guide', action: 'mute-all', on: !muted, zone: z.id });
  } else {
    const c = zoneOf(S.me.charge);
    $('#gb-text').textContent = c ? `You are the guide of ${c.name}, not of this room.` : 'You have not chosen your room yet.';
    act.textContent = 'Be the guide of this room'; act.className = 'btn tiny primary'; act.onclick = () => send({ type: 'guide', action: 'charge', zone: z.id });
  }
  const hands = $('#gb-hands'); hands.textContent = '';
  if (mine) {
    for (const p of here.filter((q) => q.hand)) hands.append(el('li', {}, el('span', {}, '✋ ', el('b', {}, p.name), ` has a question (${langName(p.lang)})`), el('button', { class: 'btn tiny primary', onclick: () => send({ type: 'guide', action: 'allow', target: p.id }) }, 'Allow to speak')));
    if (muted) for (const p of here.filter((q) => q.role === 'delegate' && q.can)) hands.append(el('li', {}, el('span', {}, el('b', {}, p.name), ' may speak'), el('button', { class: 'btn tiny', onclick: () => send({ type: 'guide', action: 'mute', target: p.id }) }, 'Mute again')));
  }
  const reqs = $('#gb-requests'); reqs.textContent = '';
  for (const r of S.requests) reqs.append(el('li', {}, el('span', {}, flagImg(r.country), ' ', el('b', {}, r.name), ` (visitor, ${langName(r.lang)}) asks to come back in`),
    el('span', { class: 'row' }, el('button', { class: 'btn tiny primary', onclick: () => send({ type: 'guide', action: 'admit', request: r.id }) }, 'Let in'), el('button', { class: 'btn tiny', onclick: () => send({ type: 'guide', action: 'decline', request: r.id }) }, 'No'))));
}
/** The bottom of the panel: Speak for those who may, Raise hand for a muted delegate, a plain note for a visitor. */
function renderComposer() {
  if (!S.me) return;
  const z = S.me.zone, f = S.floors[z] || { speaker: null, queue: [] }, sp = person(f.speaker), card = person(S.me.id) || {}, can = !!card.can, visitor = S.me.role === 'visitor';
  const b = $('#talk'), line = $('#floor-line'), pos = f.queue.indexOf(S.me.id) + 1, muted = !!room(z).muteAll;
  document.body.classList.toggle('is-visitor', visitor);
  $('#empty').textContent = visitor ? 'Nobody has spoken here yet. What is said here will appear in your language.' : 'Nobody has spoken here yet. Tap Speak and talk in your own language, or type below.';
  line.textContent = '';
  if (visitor) { line.append(el('b', {}, 'You are a visitor: you listen and read.'), sp ? ` ${sp.name} is speaking in ${langName(sp.lang)}.` : ' Delegates and guides can speak.'); return; }
  const state = !can ? (card.hand ? 'hand-up' : 'hand') : S.talk; b.dataset.state = state;
  $('#talk-label').textContent = { live: 'Stop', asking: 'Waiting', hand: 'Raise hand', 'hand-up': 'Hand is up' }[state] || 'Speak';
  $('#talk-sub').textContent = { live: 'Listening to you', asking: 'Tap to cancel', hand: 'to ask to speak', 'hand-up': 'Tap to lower' }[state] || `in ${langName(S.me.lang)}`;
  $('#text').disabled = !can; $('#send').disabled = !can; $('#text').placeholder = can ? `Type in ${langName(S.me.lang)}` : 'Muted by the guide';
  if (!can) line.append(el('b', {}, muted ? 'The guide has muted the room.' : 'The guide has muted you.'), card.hand ? ' Your hand is up; the guide can see it.' : ' Raise your hand to ask to speak.');
  else if (S.talk === 'live') line.append(el('b', {}, 'Speak now.'), ' Your microphone stays on until you tap Stop.');
  else if (pos) line.append(el('b', {}, pos === 1 ? 'You are next.' : `You are number ${pos} in line.`), sp ? ` ${sp.name} is speaking.` : '');
  else if (sp) line.append(el('b', {}, sp.name), ` is speaking in ${langName(sp.lang)}.`, isGuide(S.me) && !isGuide(sp) ? ' Tap Speak to take over.' : '');
  else line.append(muted && !isGuide(S.me) ? 'The guide has allowed you to speak. Tap Speak.' : 'One person speaks at a time. Tap Speak to talk.');
}
const roomRows = new Map(); // room id -> the parts of its row in the list
/** The list of rooms, in walking order: number, name, a microphone that shows open / someone speaking / muted, and how many people. */
function renderRooms() {
  const box = $('#rooms'); if (!S.venue) return;
  if (!roomRows.size) {
    S.venue.zones.forEach((z, i) => {
      const mic = micIcon(), info = el('span', { class: 'info' }), cnt = el('span', { class: 'cnt none' }, '0');
      const btn = el('button', { class: 'room-row', type: 'button', onclick: () => goTo(z.id) }, el('span', { class: 'num' }, String(i + 1)), el('span', { class: 'name' }, z.name), mic, cnt, info);
      roomRows.set(z.id, { btn, mic, info, cnt }); box.append(el('li', {}, btn));
    });
  }
  let total = 0;
  for (const z of S.venue.zones) {
    const row = roomRows.get(z.id), r = room(z.id), n = r.n || 0, mine = !!S.me && S.me.zone === z.id; total += n;
    const state = r.muteAll ? 'off' : r.speaking ? 'live' : 'on', say = r.muteAll ? 'Muted by the guide' : r.speaking ? `${r.speaking} is speaking` : 'Open: delegates can speak';
    if (row.mic.dataset.s !== state) { row.mic.dataset.s = state; row.mic.setAttribute('class', `mic ${state}`); }
    row.mic.setAttribute('aria-label', say); row.btn.title = `${z.name}: ${count(n, 'person', 'people')}. ${say}.`;
    const text = [mine ? 'You are here' : '', r.guides && r.guides.length ? `Guide: ${r.guides.join(', ')}` : '', r.muteAll ? 'muted' : (r.speaking ? `${r.speaking} is speaking` : ''), z.sub || ''].filter(Boolean).join(' · ');
    if (row.info.textContent !== text) row.info.textContent = text;
    const c = n > 999 ? `${(n / 1000).toFixed(1)}k` : String(n); if (row.cnt.textContent !== c) { row.cnt.textContent = c; row.cnt.classList.toggle('none', !n); }
    row.btn.classList.toggle('here', mine);
  }
  $('#rooms-total').textContent = S.me ? `· ${count(total, 'person', 'people')} in the venue` : '';
}
function openRooms() { renderRooms(); $('#rooms-card').classList.add('open'); const here = $('#rooms .here'); if (here) here.scrollIntoView({ block: 'center' }); }
function closeRooms() { $('#rooms-card').classList.remove('open'); }
/** Everything said in this room, with times, onto the clipboard (or into a box to copy by hand where the device refuses). */
async function copyChat() {
  if (!S.me) return;
  const stamp = (ts) => new Date(ts).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const text = (async () => {
    const t = await api(`/api/thread/${S.code}?pid=${S.me.id}&token=${S.me.token}`);
    if (!t.lines.length) return '';
    return [`${S.venue.name} · ${t.room}`, `Copied ${stamp(Date.now())} · read in ${langEnglish(t.lang)} · AI interpretation, not an official record`, '',
      ...t.lines.map((u) => `[${stamp(u.ts)}] ${u.name}${u.role === 'guide' || u.role === 'host' ? ' (guide)' : ''} · ${langEnglish(u.src)}: ${u.tr ?? u.text}${u.tr != null ? `\n    original: ${u.text}` : ''}`)].join('\n');
  })();
  text.catch(() => {});
  try {
    // handing the clipboard a promise keeps the tap's permission while the text is fetched (needed on iPhones)
    if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t || ' '], { type: 'text/plain' })) })]);
    else await navigator.clipboard.writeText(await text);
    const t = await text; toast(t ? `Copied ${count(t.split('\n').filter((l) => l.startsWith('[')).length, 'line', 'lines')} with times.` : 'Nothing has been said in this room yet.');
  } catch {
    let t = ''; try { t = await text; } catch (err) { return toast(err.message, 5000); }
    if (!t) return toast('Nothing has been said in this room yet.');
    $('#copy-text').value = t; $('#copy-dialog').showModal(); $('#copy-text').focus(); $('#copy-text').select();
  }
}
function pressView(kind) { S.viewKind = kind; for (const b of $$('#views [data-view]')) b.setAttribute('aria-pressed', b.dataset.view === kind); }

function showPerson(id) {
  if (S.me && id === S.me.id) return openMe(); const p = person(id); if (!p) return;
  const z = zoneOf(p.zone), speaking = (S.floors[p.zone] || {}).speaker === p.id, acts = $('#pc-acts'), c = zoneOf(p.charge), first = p.name.split(' ')[0];
  $('#pc-name').textContent = ''; $('#pc-name').append(flagImg(p.country, 'flag big') || '', ' ', p.name);
  $('#pc-country').textContent = countryName(p.country) || 'Not given'; $('#pc-lang').textContent = `${langEnglish(p.lang)}${langName(p.lang) !== langEnglish(p.lang) ? ' · ' + langName(p.lang) : ''}`; $('#pc-room').textContent = z ? z.name : '';
  $('#pc-status').textContent = p.role === 'visitor' ? 'Visitor: listens and reads' : p.role === 'host' ? 'Organiser' : p.role === 'guide' ? (c ? `Guide of ${c.name}` : 'Guide') : `Delegate${p.hand ? ', hand raised' : ''}${p.can ? '' : ', muted'}`;
  acts.textContent = ''; const close = () => $('#person-card').close();
  if (S.me && p.zone !== S.me.zone) acts.append(el('button', { class: 'btn primary', onclick: () => { close(); goTo(p.zone); } }, `Go to ${z ? z.name : 'their room'}`));
  else if (S.me && S.me.role !== 'visitor' && p.role !== 'visitor') acts.append(el('span', { class: 'muted small' }, `You are in the same room. When you speak, ${first} hears you in ${langEnglish(p.lang)}.`));
  if (inCharge(p.zone) && p.role === 'delegate') {
    acts.append(p.can ? el('button', { class: 'btn tiny', onclick: () => { send({ type: 'guide', action: 'mute', target: id }); close(); } }, 'Mute')
      : el('button', { class: 'btn tiny primary', onclick: () => { send({ type: 'guide', action: 'allow', target: id }); close(); } }, 'Allow to speak'));
    if (speaking) acts.append(el('button', { class: 'btn tiny', onclick: () => { send({ type: 'guide', action: 'end-turn', target: id }); close(); } }, 'End their turn'));
  }
  if (S.me && S.me.role === 'host' && p.role !== 'host') acts.append(el('button', { class: 'btn tiny danger', onclick: () => { if (confirm(`Remove ${p.name} from the venue?`)) { send({ type: 'guide', action: 'remove', target: id }); close(); } } }, 'Remove'));
  $('#person-card').showModal();
}
function openMe() {
  if (!S.me) return;
  const c = zoneOf(S.me.charge);
  $('#me-title').textContent = S.me.name; $('#me-sub').textContent = [ROLE_NAMES[S.me.role] + (c ? ` of ${c.name}` : ''), countryName(S.me.country), S.endAt ? `session ends at ${timeOf(S.endAt)}` : ''].filter(Boolean).join(' · ');
  fillLanguageSelect($('#m-lang'), S.cfg, S.me.lang);
  $('#mf-charge').hidden = S.me.role !== 'guide'; fillRoomSelect($('#m-charge'), S.me.charge, 'No room');
  meAvatar = avatarPicker($('#m-avatar'), S.me.country, S.me.avatar === 'lang' ? (S.me.country ? 'flag' : AVATAR_COLORS[5]) : S.me.avatar);
  $('#m-sound').checked = !!prefs.sound; $('#m-same').checked = !!prefs.same; $('#m-orig').checked = !!prefs.orig; $('#me-test-result').textContent = '';
  $('#host-box').hidden = S.me.role !== 'host'; if (S.me.role === 'host') $('#dl-record').href = `/api/transcript/${S.code}?key=${encodeURIComponent(HOST_KEY)}`;
  $('#me-dialog').returnValue = ''; $('#me-dialog').showModal();
}

// ---------------------------------------------------------------- buttons and forms
function setupUi() {
  $('#talk').addEventListener('click', pressTalk);
  $('#say').addEventListener('submit', (e) => { e.preventDefault(); voice.unlock(); const t = $('#text').value.trim(); if (!t || !S.me || !mayTalk()) return; send({ type: 'say', text: t, kind: 'text' }); $('#text').value = ''; });
  $('#open-rooms').addEventListener('click', () => { if (S.me) openRooms(); });
  $('#rooms-close').addEventListener('click', closeRooms);
  $('#rooms-fold').addEventListener('click', () => { const c = $('#rooms-card'), f = c.classList.toggle('folded'); $('#rooms-fold').textContent = f ? 'Show' : 'Hide'; $('#rooms-fold').setAttribute('aria-expanded', String(!f)); S.insets(); map.view(S.viewKind, S.me && S.me.zone); });
  $('#zoom-in').addEventListener('click', () => map.zoom(0.72)); $('#zoom-out').addEventListener('click', () => map.zoom(1.38));
  $('#copy-chat').addEventListener('click', copyChat);
  renderRooms();
  $('#me-chip').addEventListener('click', openMe);
  $('#leave').addEventListener('click', () => { if (!S.me) return; if (confirm('Leave the venue?')) { stopTalking(); send({ type: 'leave' }); setTimeout(() => { if (S.me) backToWelcome(); }, 1500); } });
  $('#here-more').addEventListener('click', () => { $('#here').classList.toggle('open'); renderRoom(); });
  for (const b of $$('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());
  for (const d of $$('dialog')) d.addEventListener('click', (e) => { if (e.target === d && d.id !== 'join') d.close(); }); // click outside closes
  for (const b of $$('#views [data-view]')) b.addEventListener('click', () => { map.view(b.dataset.view, S.me && S.me.zone); pressView(b.dataset.view); });
  $('#sound-toggle').addEventListener('click', () => { prefs.sound = !prefs.sound; store.set('si:prefs', prefs); if (prefs.sound) voice.unlock(); else voice.stop(); renderSound(); });
  if (window.speechSynthesis) speechSynthesis.addEventListener?.('voiceschanged', renderSound);

  $('#about-more').addEventListener('click', () => { $('#about').classList.toggle('open'); renderAbout(); });
  $('#about-listen').addEventListener('click', () => { const a = S.about; if (a) speak({ id: a.id, tr: a.tr, text: a.text, lang: a.lang, audio: a.audio }, true); });
  $('#about-edit').addEventListener('click', () => {
    const z = myZone(); $('#ad-sub').textContent = `${z.name}. Write it in ${langEnglish(S.me.lang)}; each visitor gets it in their own language. Leave empty to remove it. This is kept until the server restarts; to keep it for good, put it in the venue file.`;
    $('#ad-text').value = S.about && S.about.src === S.me.lang ? S.about.text : (S.about ? S.about.tr ?? S.about.text : ''); $('#about-dialog').returnValue = ''; $('#about-dialog').showModal();
  });
  $('#about-dialog').addEventListener('close', (e) => { if (e.target.returnValue === 'save') send({ type: 'guide', action: 'about', zone: S.me.zone, text: $('#ad-text').value }); });

  $('#me-test').addEventListener('click', () => testSound($('#m-lang').value, S.me.country, $('#me-test-result'), $('#me-test')));
  $('#me-dialog').addEventListener('close', (e) => {
    if (e.target.returnValue !== 'save' || !S.me) return;
    voice.unlock();
    prefs.sound = $('#m-sound').checked; prefs.same = $('#m-same').checked; prefs.orig = $('#m-orig').checked; store.set('si:prefs', prefs);
    document.body.classList.toggle('hide-orig', !prefs.orig); if (!prefs.sound) voice.stop();
    const lang = $('#m-lang').value, avatar = meAvatar.value, changed = lang !== S.me.lang;
    if (changed && S.talk !== 'idle') stopTalking();
    if (changed || avatar !== S.me.avatar) {
      S.me.lang = lang; Object.assign(S.join, { lang, avatar }); store.set('si:profile', { ...(store.get('si:profile') || {}), lang, avatar });
      const saved = store.get(sessionKey(), sessionStorage); if (saved) store.set(sessionKey(), { ...saved, lang, avatar }, sessionStorage);
      send({ type: 'prefs', lang, avatar });
      if (changed) toast(`You now hear and read in ${langEnglish(lang)}.`);
    }
    if (S.me.role === 'guide' && ($('#m-charge').value || null) !== (S.me.charge || null)) send({ type: 'guide', action: 'charge', zone: $('#m-charge').value || null });
    renderMe();
  });
  $('#save-mine').addEventListener('click', () => {
    if (!S.mine.size) return toast('There is nothing to save yet.');
    const lines = [`${S.venue.name}`, 'AI interpretation. Not an official record.', '', ...[...S.mine.values()].map((u) => `[${timeOf(u.ts)}] ${u.room || ''} · ${u.name} (${langEnglish(u.src)}): ${u.tr ?? u.text}${u.tr != null ? `\n    original: ${u.text}` : ''}`)];
    const a = el('a', { href: URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/plain;charset=utf-8' })), download: 'my-transcript.txt' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  window.addEventListener('keydown', (e) => { if (e.code === 'Space' && e.ctrlKey) { e.preventDefault(); pressTalk(); } });
}
