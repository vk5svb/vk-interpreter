// The session page: joins the room, keeps the map, transcript and floor in step with the server,
// sends what you say and plays what others say in your language.
import { $, $$, el, toast, copy, api, store, COUNTRIES, countryName, guessCountry, langColor, fillLanguageSelect, guessLanguage, speechLocale, timeOf } from './util.js';
import { createMap } from './map.js';
import { Mic, Voice } from './speech.js';

const params = new URLSearchParams(location.search);
const CODE = (params.get('code') || '').toUpperCase(), MOD_KEY = params.get('k') || '', INVITE = params.get('i') || '';
const S = { cfg: null, venue: null, me: null, people: [], floors: {}, room: {}, ws: null, retry: 0, closed: false, talk: 'idle', seen: new Map(), mine: new Map() };
const prefs = Object.assign({ same: false, orig: true }, store.get('si:prefs') || {});
const voice = new Voice();
let map = null, mic = null, lastInterim = 0, liveTimer = null;

const L = (id) => S.cfg.languages.find((l) => l.id === id);
const langName = (id) => { const l = L(id); return l ? l.native || l.name : id; };
const person = (id) => S.people.find((p) => p.id === id);
const myZone = () => S.venue.zones.find((z) => z.id === (S.me && S.me.zone));
const send = (o) => { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(o)); };
const joinLink = () => `${location.origin}/r/${CODE}`;

function gone(title, msg) {
  S.closed = true; stopTalking(); voice.stop();
  $('#gone-title').textContent = title; $('#gone-msg').textContent = msg; $('#gone').hidden = false;
  for (const d of $$('dialog[open]')) d.close();
}

// ---------------------------------------------------------------- start
(async function boot() {
  if (!CODE) return gone('No session code', 'Open the link you were sent, or enter the code on the start page.');
  $('#code').textContent = CODE;
  let info;
  try { [S.cfg, info] = await Promise.all([api('/api/config'), api(`/api/rooms/${CODE}`)]); }
  catch (err) { return gone(err.status === 404 ? 'Session not found' : 'Could not connect', err.message); }
  const base = `venues/${info.venue}/`;
  S.venue = await api(base + 'venue.json'); S.room = info;
  document.title = `${info.name} · ${S.cfg.app}`; $('#brand').textContent = S.cfg.app; $('#room-name').textContent = info.name;
  document.body.classList.toggle('hide-orig', !prefs.orig);
  if (S.cfg.engines.test) banner('Test mode: placeholder translations');

  map = createMap($('#view'), S.venue, base, {
    onStatus: (t) => { $('#map-status').hidden = !t; $('#map-status').textContent = t; },
    onZone: (id) => goTo(id),
    onPerson: (id) => { const p = person(id); if (p) toast(`${p.name}${p.country ? ' · ' + countryName(p.country) : ''} · speaks ${langName(p.speak)}, hears ${langName(p.listen)}`); },
    onHover: (hit, e) => {
      const tip = $('#map-tip'), z = hit.zone && S.venue.zones.find((q) => q.id === hit.zone), p = hit.person && person(hit.person);
      const text = p ? `${p.name} · ${langName(p.speak)}` : (z ? (S.me && z.id === S.me.zone ? `${z.name} · you are here` : `Go to ${z.name}`) : '');
      tip.hidden = !text || !e; if (text && e) { tip.textContent = text; tip.style.left = e.clientX + 'px'; tip.style.top = e.clientY + 'px'; }
    },
  });
  map.update({ people: [], me: null, floors: {} });
  // tell the map which part of the window the panels cover, so it keeps the venue in the free part
  const insets = () => { const wide = window.innerWidth > 860; map.setInsets(wide ? { right: $('#panel').offsetWidth + 12, bottom: $('#dock').offsetHeight + 12 } : { right: 0, bottom: 0 }); };
  insets(); window.addEventListener('resize', () => { insets(); map.view(S.viewKind || 'venue', S.me && S.me.zone); });
  map.view('venue');

  setupJoin(); setupUi();
  const saved = store.get(`si:${CODE}`, sessionStorage);
  if (saved && saved.pid) connect(saved); else $('#join').showModal();
})();

// ---------------------------------------------------------------- joining
function setupJoin() {
  const profile = store.get('si:profile') || {}, country = $('#j-country');
  country.append(el('option', { value: '' }, 'Prefer not to say'), ...COUNTRIES.map((c) => el('option', { value: c.cc }, c.name)));
  country.value = profile.country ?? guessCountry();
  fillLanguageSelect($('#j-speak'), S.cfg, profile.speak || guessLanguage(S.cfg));
  fillLanguageSelect($('#j-listen'), S.cfg, profile.listen || $('#j-speak').value);
  $('#j-name').value = profile.name || ''; $('#j-voice').checked = profile.voice !== false;
  let touched = !!profile.listen && profile.listen !== profile.speak;
  $('#j-listen').addEventListener('change', () => { touched = true; });
  $('#j-speak').addEventListener('change', () => { if (!touched) $('#j-listen').value = $('#j-speak').value; });
  if (MOD_KEY) { $('#join-title').textContent = 'Join as moderator'; $('#join-sub').textContent = 'You can give the floor, invite delegates and download the record.'; }
  if (INVITE) { $('#f-name').hidden = true; $('#j-name').required = false; $('#join-sub').textContent = 'This is your personal invite. Choose your languages to enter.'; }
  $('#join').addEventListener('cancel', (e) => e.preventDefault());
  $('#join-form').addEventListener('submit', (e) => {
    e.preventDefault(); voice.unlock();
    const j = { name: $('#j-name').value.trim(), country: country.value, speak: $('#j-speak').value, listen: $('#j-listen').value, voice: $('#j-voice').checked };
    if (!INVITE && !j.name) { $('#join-err').textContent = 'Please enter your name.'; return; }
    store.set('si:profile', j);
    $('#join-err').textContent = ''; $('#join-go').disabled = true; $('#join-go').textContent = 'Joining…';
    connect(j);
  });
}

function connect(join) {
  if (S.closed) return;
  S.join = join;
  const ws = S.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?code=${CODE}`);
  ws.onopen = () => { ws.send(JSON.stringify({ type: 'join', ...join, key: MOD_KEY || undefined, invite: INVITE || undefined, zone: S.me ? S.me.zone : undefined })); };
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } const h = on[m.type]; if (h) h(m); };
  ws.onclose = () => {
    if (S.ws !== ws) return;
    setConn(false); stopTalking(true);
    if (S.closed) return;
    S.retry = Math.min(S.retry + 1, 6);
    setTimeout(() => connect(S.me ? { ...S.join, pid: S.me.id, token: S.me.token } : S.join), Math.min(8000, 600 * 2 ** (S.retry - 1)));
  };
  clearInterval(S.pinger); S.pinger = setInterval(() => send({ type: 'ping' }), 20000);
}
function setConn(ok) { $('#conn').classList.toggle('off', !ok); $('#conn-text').textContent = ok ? 'Live' : 'Reconnecting'; }
function banner(text) { $('#banner').hidden = !text; $('#banner').textContent = text || ''; }

// ---------------------------------------------------------------- messages from the server
const on = {
  welcome(m) {
    const first = !S.me; S.me = m.you; S.retry = 0; setConn(true);
    store.set(`si:${CODE}`, { ...S.join, pid: m.you.id, token: m.you.token }, sessionStorage);
    if ($('#join').open) $('#join').close();
    $('#join-go').disabled = false; $('#join-go').textContent = 'Join';
    $('#mod-tab').hidden = m.you.role !== 'mod';
    if (m.you.role === 'mod') {
      $('#link-join').value = joinLink(); $('#dl-record').href = `/api/rooms/${CODE}/transcript?key=${encodeURIComponent(MOD_KEY)}`;
      const eng = S.cfg.engines.translate.map((e) => e.name);
      if (!S.cfg.engines.test && eng.length === 1 && eng[0] === 'mymemory') banner('Free test engine. Add a Google key for real use.');
      if (!eng.length) banner('No translation engine set up: originals only');
    }
    on.state(m.state);
    if (first) { for (const u of m.history) addUtterance(u); map.view('zone', S.me.zone); pressView('zone'); }
    $('#text').placeholder = `Type a message in ${langName(S.me.speak)}`;
    renderFloor();
  },
  refused(m) {
    store.del(`si:${CODE}`, sessionStorage); S.closed = true; try { S.ws.close(); } catch { /* ignore */ } S.closed = false; S.ws = null;
    $('#join-err').textContent = m.msg; $('#join-go').disabled = false; $('#join-go').textContent = 'Join';
    if (!$('#join').open) $('#join').showModal();
  },
  state(m) {
    S.people = m.people; S.floors = m.floors; S.room = Object.assign(S.room, m.room);
    const meNow = person(S.me && S.me.id); if (meNow) Object.assign(S.me, { zone: meNow.zone, muted: meNow.muted, speak: meNow.speak, listen: meNow.listen });
    $('#room-name').textContent = S.room.name;
    map.update({ people: S.people, me: S.me && S.me.id, floors: S.floors });
    renderWhere(); renderRooms(); renderPeople(); renderFloor(); renderMod();
  },
  utterance(m) { addUtterance(m); },
  interim(m) {
    const p = person(m.from); if (!p) return;
    showLive(p.name, m.text === '…' ? 'is speaking…' : m.text, true, L(m.src));
    map.caption(m.from, p.name, m.text, true);
  },
  floor(m) {
    if (m.event === 'granted') startTalking();
    else if (m.event === 'queued') { setTalk('asking'); S.queuePos = m.position; renderFloor(); }
    else { stopTalking(true); if (m.msg) toast(m.msg, 4500); }
  },
  moved(m) {
    S.me.zone = m.zone; stopTalking(true); voice.stop();
    const z = myZone(); addSystem(`You are now in ${z ? z.name : 'another room'}.`);
    for (const u of m.history) addUtterance(u);
    map.view('zone', m.zone); pressView('zone'); renderFloor();
  },
  invite(m) {
    const link = `${location.origin}/room.html?code=${CODE}&i=${m.token}`, id = 'inv-' + m.token;
    $('#invites').prepend(el('li', {}, el('span', { class: 'name' }, m.name), el('div', { class: 'acts' }, el('button', { class: 'btn tiny', onclick: () => copy(link, `Invite link for ${m.name} copied`) }, 'Copy link')), el('span', { class: 'sub', id }, 'One person, one use')));
    copy(link, `Invite link for ${m.name} copied`);
  },
  error(m) { toast(m.msg, 4200); if (m.code === 'floor' || m.code === 'muted') stopTalking(true); },
  removed(m) { store.del(`si:${CODE}`, sessionStorage); gone('You have left the session', m.msg); },
  ended(m) { store.del(`si:${CODE}`, sessionStorage); gone('This session has ended', m.msg); },
  pong() {},
};

// ---------------------------------------------------------------- transcript and voice
function addSystem(text) { $('#empty-log').hidden = true; $('#log').append(el('li', { class: 'sys' }, text)); scrollLog(true); }
function scrollLog(force) { const box = $('#tab-transcript'); if (force || box.scrollHeight - box.scrollTop - box.clientHeight < 160) box.scrollTop = box.scrollHeight; }

function addUtterance(u) {
  const src = L(u.src), mineLang = L(u.lang), shown = u.tr ?? u.text, translated = u.tr != null;
  const prev = S.seen.get(u.id);
  const li = el('li', { class: u.self ? 'self' : '', style: `--lc:${langColor(u.src)}` },
    el('div', { class: 'who' },
      el('b', {}, u.self ? 'You' : u.name), u.country ? el('span', { class: 'cc', title: countryName(u.country) }, u.country) : null,
      el('span', {}, translated ? `${langName(u.src)} → ${langName(u.lang)}` : langName(u.src)),
      el('time', {}, timeOf(u.ts)), u.kind === 'text' ? el('span', {}, '· typed') : null,
      !u.self && (translated || prefs.same) ? el('button', { class: 'replay', title: 'Play again', onclick: () => speak(u, true) }, '▶ Play') : null),
    el('p', { class: 'tr', dir: 'auto', lang: translated ? u.lang : u.src }, shown),
    translated ? el('p', { class: 'orig dup', dir: 'auto', lang: u.src }, u.text) : null,
    u.failed === 'error' ? el('p', { class: 'flag' }, `Could not translate this into ${langName(u.lang)}. Showing the original.`) : null,
    u.failed === 'budget' ? el('p', { class: 'flag' }, 'The translation allowance for this session is used up. Showing the original.') : null);
  if (src && src.rtl && !translated) li.querySelector('.tr').dir = 'rtl';
  if (mineLang && mineLang.rtl && translated) li.querySelector('.tr').dir = 'rtl';
  if (prev) prev.replaceWith(li); else { $('#log').append(li); while ($('#log').children.length > 400) $('#log').firstChild.remove(); }
  S.seen.set(u.id, li); if (S.seen.size > 500) S.seen.delete(S.seen.keys().next().value);
  $('#empty-log').hidden = true; scrollLog(u.self);
  S.mine.set(u.id, { ts: u.ts, name: u.name, src: u.src, lang: u.lang, text: u.text, tr: u.tr });
  if (u.old) return;
  if (!u.self) { showLive(u.name, shown, false, translated ? mineLang : src); map.caption(u.from, u.name, shown); }
  else if (u.kind === 'voice') map.caption(u.from, 'You', u.text);
  if (!u.self) speak(u, false);
}

/** Reads a phrase aloud in the listener's language: the server's voice if there is one, else this device's own. */
function speak(u, forced) {
  const translated = u.tr != null;
  if (!forced) { if (!S.me.voice || S.talk === 'live') return; if (!translated && !(prefs.same && u.lang === u.src)) return; }
  const text = u.tr ?? u.text, lang = L(u.lang), locale = speechLocale(lang, S.me.country);
  voice.unlock();
  voice.say({ url: u.audio ? `/api/tts/${CODE}/${u.id}/${encodeURIComponent(u.lang)}` : null, text, locale });
}
function showLive(name, text, interim, lang) {
  const box = $('#live'); box.hidden = false;
  box.querySelector('.who').textContent = name; const line = box.querySelector('.line');
  line.textContent = text; line.classList.toggle('interim', !!interim); line.dir = lang && lang.rtl ? 'rtl' : 'auto';
  clearTimeout(liveTimer); liveTimer = setTimeout(() => { box.hidden = true; }, 8000);
}

// ---------------------------------------------------------------- speaking
function setTalk(state) {
  S.talk = state; const b = $('#talk'); b.dataset.state = state;
  $('#talk-label').textContent = state === 'live' ? 'Stop' : state === 'asking' ? 'Waiting' : 'Speak';
  $('#talk-sub').textContent = state === 'live' ? 'You have the floor' : state === 'asking' ? 'Tap to cancel' : (S.me ? `in ${langName(S.me.speak)}` : '');
  b.setAttribute('aria-label', state === 'live' ? 'Stop speaking and release the floor' : state === 'asking' ? 'Cancel your request to speak' : 'Ask for the floor and speak');
}
async function startTalking() {
  if (S.talk === 'live') return;
  if (!mic) mic = new Mic({
    onInterim: (t) => { const now = Date.now(); if (now - lastInterim > 350) { lastInterim = now; send({ type: 'interim', text: t }); } },
    onFinal: (t) => send({ type: 'say', text: t, kind: 'voice' }),
    onError: (msg, fatal) => { toast(msg, 5000); if (fatal) { stopTalking(); } },
    upload: async (blob) => (await api(`/api/stt/${CODE}?pid=${S.me.id}&token=${S.me.token}`, { method: 'POST', headers: { 'Content-Type': blob.type }, body: blob })).text,
  });
  voice.pause(true);
  try { await mic.start(speechLocale(L(S.me.speak), S.me.country), { serverStt: S.cfg.engines.serverStt }); setTalk('live'); renderFloor(); }
  catch (err) { voice.pause(false); toast(err.message, 6000); send({ type: 'floor', action: 'release' }); setTalk('idle'); renderFloor(); }
}
/** Stops the microphone. quiet = the server already knows (it took the floor back), so no release is sent. */
function stopTalking(quiet = false) {
  const was = S.talk; if (mic) mic.stop(); voice.pause(false);
  if (!quiet && (was === 'live' || was === 'asking')) setTimeout(() => send({ type: 'floor', action: 'release' }), was === 'live' ? 900 : 0); // let the last words arrive first
  setTalk('idle'); if (S.me) renderFloor();
}
function toggleTalk() {
  voice.unlock();
  if (!S.me) return;
  if (S.talk === 'idle') {
    if (!Mic.hasNative && !(S.cfg.engines.serverStt && Mic.canRecord)) return toast('This browser cannot turn speech into text. Use Chrome or Edge, or type your message below.', 6000);
    setTalk('asking'); S.queuePos = 0; send({ type: 'floor', action: 'request' }); renderFloor();
  } else stopTalking();
}

function goTo(zoneId) {
  if (!S.me || zoneId === S.me.zone) { if (S.me) { map.view('zone', zoneId); pressView('zone'); } return; }
  if (S.talk !== 'idle') stopTalking();
  send({ type: 'move', zone: zoneId });
}

// ---------------------------------------------------------------- drawing the side panel
function renderWhere() {
  const z = myZone(), here = S.people.filter((p) => S.me && p.zone === S.me.zone), langs = new Set(here.flatMap((p) => [p.speak, p.listen]));
  $('#where').textContent = z ? `${z.name} · ${here.length} ${here.length === 1 ? 'person' : 'people'} · ${langs.size} ${langs.size === 1 ? 'language' : 'languages'}` : '';
  $('#people-count').textContent = S.people.length ? `(${S.people.length})` : '';
}
function renderFloor() {
  if (!S.me) return;
  const f = S.floors[S.me.zone] || { speaker: null, queue: [] }, sp = person(f.speaker), line = $('#floor-line'); line.textContent = '';
  const pos = f.queue.indexOf(S.me.id) + 1;
  if (S.me.muted) line.append('The moderator has muted you.');
  else if (S.talk === 'live') line.append(el('b', {}, 'You have the floor.'), ' Speak in short sentences and pause between them.');
  else if (pos) line.append(el('b', {}, pos === 1 ? 'You are next.' : `You are number ${pos} in line.`), sp ? ` ${sp.name} is speaking.` : (S.room.mode === 'moderated' ? ' Waiting for the moderator.' : ''));
  else if (sp) line.append(el('b', {}, sp.name), ` is speaking in ${langName(sp.speak)}.`, f.queue.length ? ` ${f.queue.length} waiting.` : '');
  else line.append('The floor is free.', S.room.mode === 'moderated' ? ' The moderator gives the floor.' : '');
  if (S.talk === 'idle') setTalk('idle');
}
function renderRooms() {
  const ul = $('#rooms'); ul.textContent = '';
  for (const z of S.venue.zones) {
    const n = S.people.filter((p) => p.zone === z.id).length, f = S.floors[z.id], sp = f && person(f.speaker), here = S.me && S.me.zone === z.id;
    ul.append(el('li', { class: here ? 'here' : '' },
      el('span', { class: 'name' }, z.name),
      el('div', { class: 'acts' }, here ? el('span', { class: 'chip' }, 'You are here') : el('button', { class: 'btn tiny', onclick: () => goTo(z.id) }, 'Go')),
      el('span', { class: 'sub' }, `${n} ${n === 1 ? 'person' : 'people'}${sp ? ` · ${sp.name} is speaking` : ''}`)));
  }
}
function renderPeople() {
  const ul = $('#people'); ul.textContent = ''; const mod = S.me && S.me.role === 'mod';
  const order = [...S.people].sort((a, b) => (b.zone === S.me?.zone) - (a.zone === S.me?.zone) || a.name.localeCompare(b.name));
  for (const p of order) {
    const z = S.venue.zones.find((q) => q.id === p.zone), f = S.floors[p.zone] || {}, speaking = f.speaker === p.id, acts = [];
    if (mod && p.id !== S.me.id) {
      acts.push(speaking ? el('button', { class: 'btn tiny', onclick: () => send({ type: 'mod', action: 'revoke', target: p.id }) }, 'End turn') : el('button', { class: 'btn tiny', onclick: () => send({ type: 'mod', action: 'grant', target: p.id }) }, 'Give floor'));
      if (p.role !== 'mod') acts.push(el('button', { class: 'btn tiny', onclick: () => send({ type: 'mod', action: p.muted ? 'unmute' : 'mute', target: p.id }) }, p.muted ? 'Unmute' : 'Mute'),
        el('button', { class: 'btn tiny danger', onclick: () => { if (confirm(`Remove ${p.name} from the session?`)) send({ type: 'mod', action: 'remove', target: p.id }); } }, 'Remove'));
    }
    ul.append(el('li', { class: p.id === S.me?.id ? 'here' : '' },
      el('span', { class: 'name' }, el('span', { class: 'swatch', style: `--lc:${langColor(p.speak)}` }), p.name, p.id === S.me?.id ? ' (you)' : '', ' ', p.country ? el('span', { class: 'cc', title: countryName(p.country) }, p.country) : null, p.role === 'mod' ? el('span', { class: 'chip', style: 'margin-left:6px' }, 'Moderator') : null),
      el('div', { class: 'acts' }, acts),
      el('span', { class: 'sub' }, `${p.speak === p.listen ? langName(p.speak) : `speaks ${langName(p.speak)}, hears ${langName(p.listen)}`} · ${z ? z.name : ''}${speaking ? ' · speaking' : ''}${p.muted ? ' · muted' : ''}`)));
  }
}
function renderMod() {
  if (!S.me || S.me.role !== 'mod') return;
  for (const b of $$('#seg-mode button')) b.setAttribute('aria-pressed', b.dataset.v === S.room.mode);
  for (const b of $$('#seg-access button')) b.setAttribute('aria-pressed', b.dataset.v === S.room.access);
  $('#mode-help').textContent = S.room.mode === 'open' ? 'Anyone can take a free floor. Others queue and follow in order.' : 'Delegates ask to speak. You choose who goes next.';
  const ul = $('#queue'); ul.textContent = '';
  for (const [zoneId, f] of Object.entries(S.floors)) {
    const z = S.venue.zones.find((q) => q.id === zoneId), sp = person(f.speaker);
    if (sp) ul.append(el('li', {}, el('span', { class: 'name' }, sp.name), el('div', { class: 'acts' }, el('button', { class: 'btn tiny', onclick: () => send({ type: 'mod', action: 'revoke', target: sp.id }) }, 'End turn')), el('span', { class: 'sub' }, `Speaking now · ${z ? z.name : ''}`)));
    f.queue.forEach((id, i) => { const p = person(id); if (p) ul.append(el('li', {}, el('span', { class: 'name' }, p.name), el('div', { class: 'acts' }, el('button', { class: 'btn tiny', onclick: () => send({ type: 'mod', action: 'grant', target: id }) }, 'Give floor')), el('span', { class: 'sub' }, `Number ${i + 1} in line · ${langName(p.speak)} · ${z ? z.name : ''}`))); });
  }
  if (!ul.children.length) ul.append(el('li', {}, el('span', { class: 'sub' }, 'Nobody is waiting.')));
}
function pressView(kind) { S.viewKind = kind; for (const b of $$('#views [data-view]')) b.setAttribute('aria-pressed', b.dataset.view === kind); }

// ---------------------------------------------------------------- buttons and forms
function setupUi() {
  $('#talk').addEventListener('click', toggleTalk);
  $('#say').addEventListener('submit', (e) => { e.preventDefault(); voice.unlock(); const t = $('#text').value.trim(); if (!t || !S.me) return; send({ type: 'say', text: t, kind: 'text' }); $('#text').value = ''; });
  $('#copy-link').addEventListener('click', () => copy(joinLink(), 'Link for delegates copied'));
  for (const b of $$('.tabs button')) b.addEventListener('click', () => {
    for (const x of $$('.tabs button')) x.setAttribute('aria-selected', x === b);
    for (const t of $$('.tab')) t.hidden = t.id !== `tab-${b.dataset.tab}`;
    if (b.dataset.tab === 'transcript') scrollLog(true);
  });
  for (const b of $$('#views [data-view]')) b.addEventListener('click', () => { map.view(b.dataset.view, S.me && S.me.zone); pressView(b.dataset.view); });
  for (const b of $$('[data-copy]')) b.addEventListener('click', () => copy($('#' + b.dataset.copy).value));

  // languages and sound
  const dlg = $('#settings');
  const note = () => {
    const l = L($('#s-listen').value), how = voice.how(l, speechLocale(l, S.me?.country));
    $('#voice-note').textContent = how === 'server' ? `${l.name}: translations can be read aloud.` : how === 'device' ? `${l.name}: read aloud with this device's own voice.` : `${l.name}: no voice is available on this device, so you will get captions only.`;
  };
  $('#open-settings').addEventListener('click', () => {
    if (!S.me) return;
    fillLanguageSelect($('#s-speak'), S.cfg, S.me.speak); fillLanguageSelect($('#s-listen'), S.cfg, S.me.listen);
    $('#s-voice').checked = !!S.me.voice; $('#s-same').checked = !!prefs.same; $('#s-orig').checked = !!prefs.orig; note(); dlg.showModal();
  });
  $('#s-listen').addEventListener('change', note);
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'save' || !S.me) return;
    voice.unlock();
    if (S.talk !== 'idle' && $('#s-speak').value !== S.me.speak) stopTalking();
    Object.assign(S.me, { speak: $('#s-speak').value, listen: $('#s-listen').value, voice: $('#s-voice').checked });
    prefs.same = $('#s-same').checked; prefs.orig = $('#s-orig').checked; store.set('si:prefs', prefs);
    document.body.classList.toggle('hide-orig', !prefs.orig);
    Object.assign(S.join, { speak: S.me.speak, listen: S.me.listen, voice: S.me.voice }); store.set('si:profile', { ...(store.get('si:profile') || {}), speak: S.me.speak, listen: S.me.listen, voice: S.me.voice });
    send({ type: 'prefs', speak: S.me.speak, listen: S.me.listen, voice: S.me.voice });
    if (!S.me.voice) voice.stop();
    $('#text').placeholder = `Type a message in ${langName(S.me.speak)}`; setTalk(S.talk);
    toast(`You speak ${langName(S.me.speak)} and hear ${langName(S.me.listen)}.`);
  });

  // moderator
  for (const b of $$('#seg-mode button')) b.addEventListener('click', () => send({ type: 'mod', action: 'mode', value: b.dataset.v }));
  for (const b of $$('#seg-access button')) b.addEventListener('click', () => send({ type: 'mod', action: 'access', value: b.dataset.v }));
  $('#invite-form').addEventListener('submit', (e) => { e.preventDefault(); const name = $('#inv-name').value.trim(); if (!name) return; send({ type: 'mod', action: 'invite', name }); $('#inv-name').value = ''; });
  $('#end-room').addEventListener('click', () => { if (confirm('End this session for everyone? The record can no longer be downloaded after this, so download it first.')) send({ type: 'mod', action: 'end' }); });

  $('#save-mine').addEventListener('click', () => {
    if (!S.mine.size) return toast('There is nothing to save yet.');
    const lines = [`${S.room.name} (${CODE})`, 'AI interpretation. Not an official record.', '', ...[...S.mine.values()].map((u) => `[${timeOf(u.ts)}] ${u.name} (${langName(u.src)}): ${u.tr ?? u.text}${u.tr != null ? `\n    original: ${u.text}` : ''}`)];
    const a = el('a', { href: URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/plain;charset=utf-8' })), download: `my-transcript-${CODE}.txt` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  window.addEventListener('keydown', (e) => { if (e.code === 'Space' && e.ctrlKey) { e.preventDefault(); toggleTalk(); } });
}
