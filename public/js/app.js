// The app: one welcome question, then the venue. You stand in a room, see who else is there,
// read and hear them in your language, and speak in yours. Walk to any other room at any time.
import { $, $$, el, toast, api, store, COUNTRIES, countryName, guessCountry, langColor, fillLanguageSelect, guessLanguage, speechLocale, timeOf } from './util.js';
import { createMap } from './map.js';
import { Mic, Voice } from './speech.js';

const params = new URLSearchParams(location.search);
const HOST_KEY = params.get('host') || store.get('si:host', sessionStorage) || '';
if (params.get('host')) store.set('si:host', params.get('host'), sessionStorage);
const SPACE = (params.get('space') || 'main').toLowerCase();
const S = { cfg: null, venue: null, venueId: null, code: null, me: null, people: [], floors: {}, about: null, talk: 'idle', queuePos: 0, seen: new Map(), mine: new Map(), viewKind: 'zone', closed: false, retry: 0 };
const prefs = Object.assign({ sound: true, same: false, orig: true }, store.get('si:prefs') || {});
const voice = new Voice();
let map = null, mic = null, lastInterim = 0, liveTimer = null;

const L = (id) => S.cfg.languages.find((l) => l.id === id);
const langName = (id) => { const l = L(id); return l ? l.native || l.name : id; };
const langEnglish = (id) => { const l = L(id); return l ? l.name : id; };
const person = (id) => S.people.find((p) => p.id === id);
const zoneOf = (id) => S.venue.zones.find((z) => z.id === id);
const myZone = () => zoneOf(S.me && S.me.zone);
const send = (o) => { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(o)); };
const sessionKey = () => `si:${S.venueId}.${SPACE}`;
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function gone(title, msg) {
  S.closed = true; stopTalking(true); voice.stop();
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
      const text = p ? `${p.name} · ${[countryName(p.country), langName(p.lang)].filter(Boolean).join(' · ')}` : (z ? (S.me && z.id === S.me.zone ? `${z.name} · you are here` : `Walk to ${z.name}`) : '');
      tip.hidden = !text || !e; if (text && e) { tip.textContent = text; tip.style.left = e.clientX + 'px'; tip.style.top = e.clientY + 'px'; }
    },
  });
  map.update({ people: [], me: null, floors: {} });
  // tell the map which part of the window the panel covers, so it keeps the venue in the free part
  const insets = () => map.setInsets(window.innerWidth > 860 ? { right: $('#panel').offsetWidth + 12, bottom: 0 } : { right: 0, bottom: 0 });
  insets(); window.addEventListener('resize', () => { insets(); map.view(S.viewKind, S.me && S.me.zone); });
  map.view('venue');

  if (S.cfg.engines.test) setupNote('Test mode: translations are placeholders like "[kn] text", not real.');
  else if (!S.cfg.ok.translate) setupNote('Translation is not set up on this server yet, so most words will appear as they were spoken.', true);

  setupJoin(); setupUi();
  const saved = store.get(sessionKey(), sessionStorage);
  if (saved && saved.pid) connect(saved); else $('#join').showModal();
})();
function setupNote(text, link) { const n = $('#setup-note'); n.hidden = false; n.textContent = text + ' '; if (link) n.append(el('a', { href: 'setup.html', target: '_blank', rel: 'noopener' }, 'Organisers: open the setup check.')); }

// ---------------------------------------------------------------- welcome
function setupJoin() {
  const profile = store.get('si:profile') || {}, country = $('#j-country');
  country.append(el('option', { value: '' }, 'Prefer not to say'), ...COUNTRIES.map((c) => el('option', { value: c.cc }, c.name)));
  country.value = profile.country ?? guessCountry();
  fillLanguageSelect($('#j-lang'), S.cfg, profile.lang || guessLanguage(S.cfg));
  $('#j-name').value = profile.name || ''; $('#j-guide').checked = !!profile.guide;
  $('#join').addEventListener('cancel', (e) => e.preventDefault());
  $('#test-sound').addEventListener('click', () => testSound($('#j-lang').value, country.value, $('#test-result'), $('#test-sound')));
  $('#j-lang').addEventListener('change', () => { $('#test-result').textContent = ''; });
  $('#join-form').addEventListener('submit', (e) => {
    e.preventDefault(); voice.unlock();
    const j = { name: $('#j-name').value.trim(), country: country.value, lang: $('#j-lang').value, guide: $('#j-guide').checked };
    if (!j.name) { $('#join-err').textContent = 'Please enter your name.'; return; }
    store.set('si:profile', j);
    $('#join-err').textContent = ''; $('#join-go').disabled = true; $('#join-go').textContent = 'Entering…';
    connect(j);
  });
}
/** Plays a sample sentence in a language, the same way other people will be voiced, and says plainly what happened. */
async function testSound(langId, country, out, btn) {
  const l = L(langId); btn.disabled = true; out.textContent = 'Playing…';
  try {
    const s = await api(`/api/sample/${encodeURIComponent(langId)}`);
    out.textContent = s.text;
    const how = await voice.test({ url: s.audio ? `/api/sample/${encodeURIComponent(langId)}/audio` : null, text: s.text, locale: speechLocale(l, country) });
    out.textContent = how ? `"${s.text}"` : `This device has no ${l.name} voice. You will read other people in ${l.name}, but not hear them.`;
    if (how && !s.translated) out.textContent += ' (Translation is not set up yet, so this was in English.)';
  } catch (err) { out.textContent = `Could not play the test: ${err.message}`; }
  btn.disabled = false;
}

function connect(join) {
  if (S.closed) return;
  S.join = join;
  const ws = S.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?venue=${encodeURIComponent(S.venueId)}&space=${encodeURIComponent(SPACE)}`);
  ws.onopen = () => { ws.send(JSON.stringify({ type: 'join', ...join, key: HOST_KEY || undefined, zone: S.me ? S.me.zone : (join.zone || params.get('room') || undefined) })); };
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } const h = on[m.type]; if (h) h(m); };
  ws.onclose = () => {
    if (S.ws !== ws) return;
    stopTalking(true); if (S.me) $('#room-sub').textContent = 'Reconnecting…';
    if (S.closed) return;
    S.retry = Math.min(S.retry + 1, 6);
    setTimeout(() => connect(S.me ? { ...S.join, pid: S.me.id, token: S.me.token } : S.join), Math.min(8000, 600 * 2 ** (S.retry - 1)));
  };
  clearInterval(S.pinger); S.pinger = setInterval(() => send({ type: 'ping' }), 20000);
}

// ---------------------------------------------------------------- messages from the server
const on = {
  welcome(m) {
    const first = !S.me; S.me = { ...m.you, muted: false }; S.code = m.space; S.retry = 0;
    store.set(sessionKey(), { ...S.join, pid: m.you.id, token: m.you.token, zone: m.you.zone }, sessionStorage);
    if ($('#join').open) $('#join').close();
    $('#join-go').disabled = false; $('#join-go').textContent = 'Enter the venue';
    on.state(m.state);
    if (first) { for (const u of m.history) addUtterance(u); map.view('zone', S.me.zone); pressView('zone'); }
    renderMe();
  },
  refused(m) {
    store.del(sessionKey(), sessionStorage); const ws = S.ws; S.ws = null; try { ws.close(); } catch { /* ignore */ }
    $('#join-err').textContent = m.msg; $('#join-go').disabled = false; $('#join-go').textContent = 'Enter the venue';
    if (!$('#join').open) $('#join').showModal();
  },
  state(m) {
    S.people = m.people; S.floors = m.floors;
    const meNow = person(S.me && S.me.id); if (meNow) Object.assign(S.me, { zone: meNow.zone, muted: !!meNow.muted, lang: meNow.lang, role: meNow.role });
    map.update({ people: S.people.map((p) => ({ ...p, langName: langName(p.lang) })), me: S.me && S.me.id, floors: S.floors });
    renderRoom(); renderFloor(); if ($('#rooms-dialog').open) renderRooms();
  },
  utterance(m) { addUtterance(m); },
  interim(m) { const p = person(m.from); if (!p) return; showLive(p.name, m.text === '…' ? '' : m.text); map.caption(m.from, p.name, m.text, true); },
  floor(m) {
    if (m.event === 'granted') startTalking();
    else if (m.event === 'queued') { setTalk('asking'); S.queuePos = m.position; renderFloor(); }
    else { stopTalking(true); if (m.msg) toast(m.msg, 4500); }
  },
  moved(m) {
    S.me.zone = m.zone; stopTalking(true); voice.stop(); hideLive();
    const saved = store.get(sessionKey(), sessionStorage); if (saved) store.set(sessionKey(), { ...saved, zone: m.zone }, sessionStorage);
    $('#log').textContent = ''; S.seen.clear(); $('#empty').hidden = false;
    for (const u of m.history) addUtterance(u);
    renderRoom(); renderFloor(); map.view('zone', m.zone); pressView('zone');
    if ($('#rooms-dialog').open) $('#rooms-dialog').close();
  },
  about(m) { if (!S.about || !m.id || S.about.id !== m.id) $('#about').classList.remove('open'); S.about = m.id ? m : null; renderAbout(); },
  error(m) { toast(m.msg, 4200); if (m.code === 'floor' || m.code === 'muted') stopTalking(true); },
  removed(m) { store.del(sessionKey(), sessionStorage); gone('You have left the venue', m.msg); },
  ended(m) { store.del(sessionKey(), sessionStorage); gone('This space is closed', m.msg); },
  pong() {},
};

// ---------------------------------------------------------------- the conversation
function scrollLog(force) { const box = $('#scroll'); if (force || box.scrollHeight - box.scrollTop - box.clientHeight < 180) box.scrollTop = box.scrollHeight; }
function roleBadge(role) { return role === 'guide' ? el('span', { class: 'badge' }, 'Guide') : role === 'host' ? el('span', { class: 'badge' }, 'Host') : null; }

function addUtterance(u) {
  const src = L(u.src), mine = L(u.lang), shown = u.tr ?? u.text, translated = u.tr != null, prev = S.seen.get(u.id);
  const li = el('li', { class: u.self ? 'self' : '', style: `--lc:${langColor(u.src)}` },
    el('div', { class: 'who' },
      el('b', {}, u.self ? 'You' : u.name), u.country ? el('span', { class: 'cc', title: countryName(u.country) }, u.country) : null, roleBadge(u.role),
      el('span', {}, translated ? `${langName(u.src)} → ${langName(u.lang)}` : langName(u.src)), el('time', {}, timeOf(u.ts)),
      !u.self ? el('button', { class: 'replay', title: 'Play this aloud', onclick: () => speak(u, true) }, '▶ Play') : null),
    el('p', { class: 'tr', dir: (translated ? mine : src)?.rtl ? 'rtl' : 'auto', lang: translated ? u.lang : u.src }, shown),
    translated ? el('p', { class: 'orig', dir: 'auto', lang: u.src }, u.text) : null,
    u.failed === 'error' ? el('p', { class: 'flag' }, `Could not be translated into ${langEnglish(u.lang)}. These are the original words.`) : null,
    u.failed === 'budget' ? el('p', { class: 'flag' }, "Today's translation allowance is used up. These are the original words.") : null);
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
  voice.say({ url: u.audio ? `/api/tts/${S.code}/${u.id}/${encodeURIComponent(u.lang)}` : null, text: u.tr ?? u.text, locale: speechLocale(L(u.lang), S.me.country) });
}
function showLive(name, text) {
  const box = $('#live'); box.hidden = false; box.querySelector('b').textContent = `${name} is speaking…`; box.querySelector('span').textContent = text;
  scrollLog(); clearTimeout(liveTimer); liveTimer = setTimeout(hideLive, 6000);
}
function hideLive() { $('#live').hidden = true; clearTimeout(liveTimer); }

function renderAbout() {
  const a = S.about, z = myZone(), host = S.me && S.me.role === 'host', box = $('#about');
  box.hidden = !a && !host; if (box.hidden) return;
  $('#about-title').textContent = z && z.kind === 'exhibit' ? 'About this domain' : 'About this place';
  $('#about-edit').hidden = !host; $('#about-edit').textContent = a ? 'Edit' : 'Write';
  $('#about-text').textContent = a ? (a.tr ?? a.text) : 'No explanation has been written for this place yet.';
  $('#about-listen').hidden = !a;
  const text = $('#about-text'); $('#about-more').hidden = !a || (text.scrollHeight <= text.clientHeight + 4 && !box.classList.contains('open')); $('#about-more').textContent = box.classList.contains('open') ? 'Show less' : 'Read all';
  $('#about-note').textContent = !a ? '' : a.pending ? `Translating into ${langEnglish(S.me.lang)}…` : (a.tr != null ? `Translated from ${langEnglish(a.src)}` : (a.src !== S.me.lang ? `Shown in ${langEnglish(a.src)}` : ''));
}

// ---------------------------------------------------------------- speaking
function setTalk(state) {
  S.talk = state; const b = $('#talk'); b.dataset.state = state;
  $('#talk-label').textContent = state === 'live' ? 'Stop' : state === 'asking' ? 'Waiting' : 'Speak';
  $('#talk-sub').textContent = state === 'live' ? 'Listening to you' : state === 'asking' ? 'Tap to cancel' : (S.me ? `in ${langName(S.me.lang)}` : '');
  b.setAttribute('aria-label', state === 'live' ? 'Stop speaking' : state === 'asking' ? 'Cancel waiting to speak' : 'Speak');
}
async function startTalking() {
  if (S.talk === 'live') return;
  if (!mic) mic = new Mic({
    onInterim: (t) => { const now = Date.now(); if (now - lastInterim > 350) { lastInterim = now; send({ type: 'interim', text: t }); } },
    onFinal: (t) => send({ type: 'say', text: t, kind: 'voice' }),
    onError: (msg, fatal) => { toast(msg, 5000); if (fatal) stopTalking(); },
    upload: async (blob) => (await api(`/api/stt/${S.code}?pid=${S.me.id}&token=${S.me.token}`, { method: 'POST', headers: { 'Content-Type': blob.type }, body: blob })).text,
  });
  voice.pause(true);
  try { await mic.start(speechLocale(L(S.me.lang), S.me.country), { serverStt: S.cfg.engines.serverStt }); setTalk('live'); renderFloor(); }
  catch (err) { voice.pause(false); toast(err.message, 6000); send({ type: 'floor', action: 'release' }); setTalk('idle'); renderFloor(); }
}
/** Stops the microphone. quiet = the server already knows, so nothing is sent. */
function stopTalking(quiet = false) {
  const was = S.talk; if (mic) mic.stop(); voice.pause(false);
  if (!quiet && (was === 'live' || was === 'asking')) setTimeout(() => send({ type: 'floor', action: 'release' }), was === 'live' ? 900 : 0); // let the last words arrive first
  setTalk('idle'); if (S.me) renderFloor();
}
function toggleTalk() {
  voice.unlock(); if (!S.me) return;
  if (S.talk !== 'idle') return stopTalking();
  if (!Mic.hasNative && !(S.cfg.engines.serverStt && Mic.canRecord)) return toast('This browser cannot turn speech into text. Use Chrome or Edge, or type your message.', 6000);
  setTalk('asking'); S.queuePos = 0; send({ type: 'floor', action: 'request' }); renderFloor();
}
function goTo(zoneId) {
  if (!S.me) return;
  if (zoneId === S.me.zone) { map.view('zone', zoneId); pressView('zone'); if ($('#rooms-dialog').open) $('#rooms-dialog').close(); return; }
  if (S.talk !== 'idle') stopTalking();
  send({ type: 'move', zone: zoneId });
}

// ---------------------------------------------------------------- drawing the room
function renderMe() {
  if (!S.me) return;
  $('#me-name').textContent = `${S.me.name} · ${langName(S.me.lang)}`; $('#me-dot').style.setProperty('--lc', langColor(S.me.lang));
  $('#text').placeholder = `Type in ${langName(S.me.lang)}`;
  renderSound(); setTalk(S.talk);
}
function renderSound() {
  if (!S.me) return;
  const l = L(S.me.lang), how = voice.how(l, speechLocale(l, S.me.country)), line = $('#sound-line');
  line.classList.toggle('warn', prefs.sound && !how);
  $('#sound-text').textContent = !prefs.sound ? 'Sound is off: text only.' : how ? `Sound is on: you hear others in ${l.name}.` : `No ${l.name} voice on this device: text only.`;
  $('#sound-toggle').textContent = prefs.sound ? 'Turn sound off' : 'Turn sound on';
}
function renderRoom() {
  const z = myZone(); if (!z) return;
  const here = S.people.filter((p) => p.zone === z.id), langs = new Set(here.map((p) => p.lang)), f = S.floors[z.id] || {};
  $('#where-name').textContent = z.name; $('#room-name').textContent = z.name;
  $('#room-sub').textContent = (z.sub ? z.sub + ' · ' : '') + (here.length <= 1 ? 'You are the only one here right now.' : `${count(here.length, 'person', 'people')} here, speaking ${count(langs.size, 'language', 'languages')}`);
  const box = $('#here'); box.textContent = '';
  for (const p of here.sort((a, b) => (b.id === S.me.id) - (a.id === S.me.id) || (b.id === f.speaker) - (a.id === f.speaker) || a.name.localeCompare(b.name))) {
    box.append(el('button', { class: 'person' + (p.id === f.speaker ? ' speaking' : ''), title: `${p.name} · ${countryName(p.country)} · ${langEnglish(p.lang)}`, onclick: () => (p.id === S.me.id ? openMe() : showPerson(p.id)) },
      el('span', { class: 'dot', style: `--lc:${langColor(p.lang)}` }), el('b', {}, p.id === S.me.id ? 'You' : p.name), p.country ? el('span', { class: 'cc' }, p.country) : null, el('span', { class: 'lg' }, langName(p.lang)), roleBadge(p.role)));
  }
  const more = $('#here-more'); more.hidden = box.scrollHeight <= box.clientHeight + 4 && !box.classList.contains('open');
  more.textContent = box.classList.contains('open') ? 'Show fewer' : `Show all ${here.length} people`;
  renderAbout();
}
function renderFloor() {
  if (!S.me) return;
  const f = S.floors[S.me.zone] || { speaker: null, queue: [] }, sp = person(f.speaker), line = $('#floor-line'); line.textContent = '';
  const pos = f.queue.indexOf(S.me.id) + 1;
  if (S.me.muted) line.append('A host has muted you.');
  else if (S.talk === 'live') line.append(el('b', {}, 'Speak now.'), ' Short sentences, with a pause between them.');
  else if (pos) line.append(el('b', {}, pos === 1 ? 'You are next.' : `You are number ${pos} in line.`), sp ? ` ${sp.name} is speaking.` : '');
  else if (sp) line.append(el('b', {}, sp.name), ` is speaking in ${langName(sp.lang)}.`);
  else line.append('One person speaks at a time. Tap Speak to talk.');
  if (S.talk === 'idle') setTalk('idle');
}
function renderRooms() {
  const box = $('#rooms'); box.textContent = '';
  const groups = S.venue.groups || [...new Set(S.venue.zones.map((z) => z.group || 'Rooms'))];
  for (const g of groups) {
    const zs = S.venue.zones.filter((z) => (z.group || 'Rooms') === g); if (!zs.length) continue;
    const ul = el('ul', { class: 'roomlist' });
    for (const z of zs) {
      const here = S.people.filter((p) => p.zone === z.id), f = S.floors[z.id], sp = f && person(f.speaker), mine = S.me && S.me.zone === z.id;
      const names = here.filter((p) => p.id !== S.me?.id).slice(0, 4).map((p) => p.name).join(', ') + (here.length > 5 ? ` and ${here.length - 4} more` : '');
      ul.append(el('li', { class: mine ? 'here' : '' },
        el('span', { class: 'name' }, z.sub ? `${z.name} · ${z.sub}` : z.name),
        mine ? el('span', { class: 'go badge' }, 'You are here') : el('button', { class: 'btn tiny go', onclick: () => goTo(z.id) }, 'Go'),
        el('span', { class: 'who' }, !here.length ? 'Empty' : `${count(here.length, 'person', 'people')}${names ? ': ' + names : ''}${sp ? ` · ${sp.name} is speaking` : ''}`)));
    }
    box.append(el('h3', {}, g), ul);
  }
}
function pressView(kind) { S.viewKind = kind; for (const b of $$('#views [data-view]')) b.setAttribute('aria-pressed', b.dataset.view === kind); }

function showPerson(id) {
  const p = person(id); if (!p) return; if (S.me && id === S.me.id) return openMe();
  const z = zoneOf(p.zone), host = S.me && S.me.role === 'host', speaking = (S.floors[p.zone] || {}).speaker === p.id, acts = $('#pc-acts');
  $('#pc-name').textContent = ''; $('#pc-name').append(p.name, ' ', roleBadge(p.role) || '');
  $('#pc-country').textContent = countryName(p.country) || 'Not given'; $('#pc-lang').textContent = `${langEnglish(p.lang)}${langName(p.lang) !== langEnglish(p.lang) ? ' · ' + langName(p.lang) : ''}`; $('#pc-room').textContent = z ? z.name : '';
  acts.textContent = ''; const close = () => $('#person-card').close();
  if (S.me && p.zone !== S.me.zone) acts.append(el('button', { class: 'btn primary', onclick: () => { close(); goTo(p.zone); } }, `Go to ${z ? z.name : 'their room'} to talk`));
  else acts.append(el('span', { class: 'muted small' }, `You are in the same room. Tap Speak, and ${p.name.split(' ')[0]} hears you in ${langEnglish(p.lang)}.`));
  if (host) {
    if (speaking) acts.append(el('button', { class: 'btn tiny', onclick: () => { send({ type: 'host', action: 'end-turn', target: id }); close(); } }, 'End their turn'));
    if (p.role !== 'host') acts.append(el('button', { class: 'btn tiny', onclick: () => { send({ type: 'host', action: p.muted ? 'unmute' : 'mute', target: id }); close(); } }, p.muted ? 'Unmute' : 'Mute'),
      el('button', { class: 'btn tiny danger', onclick: () => { if (confirm(`Remove ${p.name} from the venue?`)) { send({ type: 'host', action: 'remove', target: id }); close(); } } }, 'Remove'));
  }
  $('#person-card').showModal();
}
function openMe() {
  if (!S.me) return;
  $('#me-title').textContent = S.me.name; $('#me-sub').textContent = [countryName(S.me.country), 'visible to everyone in the venue'].filter(Boolean).join(' · ');
  fillLanguageSelect($('#m-lang'), S.cfg, S.me.lang);
  $('#m-sound').checked = !!prefs.sound; $('#m-same').checked = !!prefs.same; $('#m-orig').checked = !!prefs.orig; $('#m-guide').checked = S.me.role === 'guide';
  $('#m-guide').closest('label').hidden = S.me.role === 'host'; $('#me-test-result').textContent = '';
  $('#host-box').hidden = S.me.role !== 'host'; if (S.me.role === 'host') $('#dl-record').href = `/api/transcript/${S.code}?key=${encodeURIComponent(HOST_KEY)}`;
  $('#me-dialog').returnValue = ''; $('#me-dialog').showModal();
}

// ---------------------------------------------------------------- buttons and forms
function setupUi() {
  $('#talk').addEventListener('click', toggleTalk);
  $('#say').addEventListener('submit', (e) => { e.preventDefault(); voice.unlock(); const t = $('#text').value.trim(); if (!t || !S.me) return; send({ type: 'say', text: t, kind: 'text' }); $('#text').value = ''; });
  $('#open-rooms').addEventListener('click', () => { renderRooms(); $('#rooms-dialog').showModal(); });
  $('#me-chip').addEventListener('click', openMe);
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
  $('#about-dialog').addEventListener('close', (e) => { if (e.target.returnValue === 'save') send({ type: 'host', action: 'about', zone: S.me.zone, text: $('#ad-text').value }); });

  $('#me-test').addEventListener('click', () => testSound($('#m-lang').value, S.me.country, $('#me-test-result'), $('#me-test')));
  $('#me-dialog').addEventListener('close', (e) => {
    if (e.target.returnValue !== 'save' || !S.me) return;
    voice.unlock();
    prefs.sound = $('#m-sound').checked; prefs.same = $('#m-same').checked; prefs.orig = $('#m-orig').checked; store.set('si:prefs', prefs);
    document.body.classList.toggle('hide-orig', !prefs.orig); if (!prefs.sound) voice.stop();
    const lang = $('#m-lang').value, guide = $('#m-guide').checked, changed = lang !== S.me.lang;
    if (changed && S.talk !== 'idle') stopTalking();
    if (changed || (S.me.role !== 'host' && guide !== (S.me.role === 'guide'))) {
      S.me.lang = lang; Object.assign(S.join, { lang, guide }); store.set('si:profile', { ...(store.get('si:profile') || {}), lang, guide });
      const saved = store.get(sessionKey(), sessionStorage); if (saved) store.set(sessionKey(), { ...saved, lang, guide }, sessionStorage);
      send({ type: 'prefs', lang, guide });
      if (changed) toast(`You now speak, hear and read in ${langEnglish(lang)}.`);
    }
    renderMe();
  });
  $('#leave').addEventListener('click', () => { store.del(sessionKey(), sessionStorage); S.closed = true; try { S.ws.close(); } catch { /* ignore */ } location.href = location.pathname + location.search; });
  $('#save-mine').addEventListener('click', () => {
    if (!S.mine.size) return toast('There is nothing to save yet.');
    const lines = [`${S.venue.name}`, 'AI interpretation. Not an official record.', '', ...[...S.mine.values()].map((u) => `[${timeOf(u.ts)}] ${u.room || ''} · ${u.name} (${langEnglish(u.src)}): ${u.tr ?? u.text}${u.tr != null ? `\n    original: ${u.text}` : ''}`)];
    const a = el('a', { href: URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/plain;charset=utf-8' })), download: 'my-transcript.txt' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  window.addEventListener('keydown', (e) => { if (e.code === 'Space' && e.ctrlKey) { e.preventDefault(); toggleTalk(); } });
}
