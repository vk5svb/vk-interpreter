// The venue as one open space: guides, delegates and visitors, their seats, the rooms they walk between,
// who may speak in each room, one speaker at a time, and the per-language fan-out of every phrase.
//
// Three kinds of people:
//   guide     enters with the guide pass, takes charge of a room, can always speak there, can mute the room,
//             sees raised hands, allows or mutes individual delegates, lets visitors back in
//   delegate  enters with the delegate pass, speaks and types freely unless the room's guide has muted
//   visitor   no pass, listens and reads only; a few free entries a day, then a guide must let them in
// (A "host" is an organiser who opened the app with the host key: a guide for every room, plus the record.)
import { randomBytes, createHash } from 'crypto';
import { isLang, speechLocale } from './languages.js';
import { checkPhone } from './phone.js';
import { Gate } from './gate.js';

const rid = (n = 9) => randomBytes(n).toString('base64url');
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanLong = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
/** Passes are compared loosely: capitals, extra spaces and accents typed differently do not matter. */
export const samePass = (a, b) => { const n = (s) => String(s ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase(); return !!n(b) && n(a) === n(b); };
const ROOM_CARDS = 80; // people of a room that are sent to (and drawn for) each person in it; beyond that only the count grows
const HISTORY = 15, HISTORY_AGE = 6 * 3600e3, LOG_MAX = 4000, AUDIO_KEEP = 150, REQUEST_TTL = 15 * 60e3, RECONNECT_HOLD = 20000;

/** Seat positions for a room: a grid inside it, ordered from its focus point outwards. */
export function seatSlots(zone) {
  const [x0, z0, x1, z1] = zone.seatRect || [zone.rect[0] + 1.2, zone.rect[1] + 1.2, zone.rect[2] - 1.2, zone.rect[3] - 1.2];
  const step = zone.spacing || 2.4, slots = [];
  const nx = Math.max(1, Math.floor((x1 - x0) / step) + 1), nz = Math.max(1, Math.floor((z1 - z0) / step) + 1);
  const ox = x0 + ((x1 - x0) - (nx - 1) * step) / 2, oz = z0 + ((z1 - z0) - (nz - 1) * step) / 2;
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) slots.push([+(ox + i * step).toFixed(2), +(oz + j * step).toFixed(2)]);
  const f = zone.focus || [(x0 + x1) / 2, (z0 + z1) / 2];
  return slots.sort((a, b) => Math.hypot(a[0] - f[0], a[1] - f[1]) - Math.hypot(b[0] - f[0], b[1] - f[1]));
}

export class Hub {
  constructor({ translator, speech, venues, cfg, log = console, store = null }) {
    Object.assign(this, { translator, speech, venues, cfg, log, store });
    this.rooms = new Map(); this.visits = new Map(); // visits: device -> { day, used }
    this.saved = store?.load() || null; // what a previous run left behind; each space takes its part when it is first opened
    if (this.saved?.visits) for (const [d, v] of this.saved.visits) this.visits.set(d, v);
    this.timer = setInterval(() => this.sweep(), 5000); this.timer.unref?.();
    // an engine that reaches its limit (or comes back) is reported to guides only: listeners are not troubled with it
    if (translator) translator.onLimit = () => this.tellGuides();
    if (speech) speech.onLimit = () => this.tellGuides();
  }
  /** Plain words for guides about engines that have reached their limit. Empty when all is well. */
  engineNotes() {
    const nice = (n) => ({ gemini: 'Gemini', google: 'Google', azure: 'Azure', sarvam: 'Sarvam', mymemory: 'the free test engine' }[n] || n), list = (set) => [...set].map(nice).join(' and ');
    const notes = [], t = this.translator, v = this.speech;
    if (t && t.limited && t.limited.size) {
      const names = t.providers.map((p) => p.name), real = names.some((n) => n !== 'mymemory' && !t.limited.has(n)), free = names.includes('mymemory') && !t.limited.has('mymemory');
      notes.push(`Translation limit reached on ${list(t.limited)}. ${real ? 'A backup engine has taken over.' : free ? 'The free test engine is filling in: translations are weaker and may stop.' : 'Listeners see the original words until it recovers.'} It is tried again by itself.`);
    }
    if (v && v.limited && v.limited.size) notes.push(`Server voice limit reached on ${list(v.limited)}. Phones use their own voice until it recovers; a phone with no voice for a language shows text only.`);
    return notes;
  }
  tellGuides() {
    const msg = JSON.stringify({ type: 'engines', notes: this.engineNotes() });
    for (const r of this.rooms.values()) for (const p of r.people.values()) if (r.isGuide(p) && p.ws && p.ws.readyState === 1) p.ws.send(msg);
  }
  /**
   * The space for a venue. "main" is the venue's always-open space. Any other name is a separate,
   * private copy of the venue (for a rehearsal or a second event), created the first time it is opened.
   */
  space(venueId, name = 'main') {
    const v = this.venues.get(venueId) || this.venues.get(this.cfg.defaultVenue) || [...this.venues.values()][0];
    if (!v) return null;
    const space = String(name || 'main').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24) || 'main', code = `${v.id}.${space}`;
    if (!this.rooms.has(code)) {
      if (space !== 'main' && this.rooms.size >= 60) return null;
      const room = new Room(this, { code, venue: v, permanent: space === 'main' });
      this.rooms.set(code, room); room.restore(this.saved?.spaces?.[code]);
    }
    return this.rooms.get(code);
  }
  get(code) { return this.rooms.get(String(code || '')); }
  /** The visitors' gate is on when asked for and when there is a host key to protect the gate screen with. */
  gateOn() { return !!(this.cfg.visitorGate && this.cfg.hostKey); }
  get gate() { return this._gate ||= new Gate(`${this.cfg.gateSecret || this.cfg.hostKey}|gate`, this.cfg.gateSeconds * 1000); }
  /** Counts a visitor's entry. Returns false once today's free entries are used up. */
  visitorEnters(keys, ipKey) {
    // a visitor is counted against every identity we can see: mobile number, browser id, server cookie, and (if set) the network address.
    // Changing one of them (another typed number, cleared browser data) does not help while another is already used up.
    const today = new Date().toDateString(), list = [...new Set([].concat(keys).filter(Boolean))].map((k) => [k, this.cfg.visitorFreeEntries]);
    if (ipKey && this.cfg.visitorIpEntries > 0) list.push([ipKey, this.cfg.visitorIpEntries]);
    const rows = list.map(([k, max]) => { let v = this.visits.get(k); if (!v || v.day !== today) { v = { day: today, used: 0 }; this.visits.set(k, v); } return [v, max]; });
    if (rows.some(([v, max]) => v.used >= max)) return false;
    for (const [v] of rows) v.used++;
    this.save(); return true;
  }
  /** What is written to disk: entry counts, and for each space its people, muted rooms and guide notes. */
  snapshot() {
    const spaces = {}; for (const [code, r] of this.rooms) spaces[code] = r.snapshot();
    return { saved: Date.now(), visits: [...this.visits], spaces };
  }
  save() { this.store?.request(() => this.snapshot(), this.crowd() > 800 ? 20000 : 1500); }
  crowd() { let n = 0; for (const r of this.rooms.values()) n += r.count; return n; }
  /** The number itself is never kept: only this fingerprint of it, which is enough to tell "same number" from "different number". */
  phoneKey(e164) { return e164 ? 'ph-' + createHash('sha256').update(`${this.cfg.hostKey || 'sabha'}:${e164}`).digest('base64url').slice(0, 16) : ''; }
  /** Checks a typed mobile number against the rules of its country. { ok, e164 } or { ok: false, error }. */
  checkPhone(raw, country) { return checkPhone(raw, country, this.cfg.phoneRegion, this.cfg.phoneStrict); }
  visitsUsed(...keys) { const t = new Date().toDateString(); return Math.max(0, ...keys.flat().filter(Boolean).map((k) => { const v = this.visits.get(k); return v && v.day === t ? v.used : 0; })); }
  sweep() {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      room.tick(now);
      if (!room.permanent && now - room.lastActive > this.cfg.roomTtlMs) room.end('This space was closed after a long idle time.');
    }
  }
  close() { clearInterval(this.timer); this.store?.close(); }
}

export class Room {
  constructor(hub, { code, venue, permanent }) {
    this.hub = hub; this.code = code; this.venue = venue; this.name = venue.name; this.permanent = permanent;
    this.people = new Map(); this.floors = new Map(); this.ctls = new Map(); this.requests = new Map();
    this.log = []; this.slots = new Map(); this.abouts = new Map();
    this.chars = 0; this.day = new Date().toDateString(); this.lastActive = Date.now(); this.stateTimer = null; this.ended = false;
    this.count = 0; this.sent = { rooms: '', requests: '', zones: new Map() }; // what was last sent to everyone, so only changes go out
    for (const z of venue.zones) if (z.about) this.setAbout(z.id, z.about, z.aboutLang || 'en');
  }
  get cfg() { return this.hub.cfg; }
  /** The lasting part of this room: people (so a reload or restart brings them back to their seat and role), mutes, guide notes. */
  snapshot() {
    const ctls = {}; for (const [z, c] of this.ctls) ctls[z] = { muteAll: c.muteAll, allowed: [...c.allowed], muted: [...c.muted], hands: c.hands };
    const people = [...this.people.values()].map((p) => ({ id: p.id, token: p.token, name: p.name, country: p.country, speak: p.speak, listen: p.listen, role: p.role, device: p.device, phone: p.phone, keys: p.keys, joined: p.joined, avatar: p.avatar, charge: p.charge, zone: p.zone, seat: p.seat }));
    const abouts = [...this.abouts.values()].filter((a) => !this.zone(a.zone)?.about || a.text !== this.zone(a.zone).about).map((a) => ({ zone: a.zone, src: a.src, text: a.text }));
    return { people, ctls, abouts };
  }
  /** Adds one line to this space's record on disk (what was said, or one translation of it). */
  keep(line) { this.hub.store?.append(this.code, line); }
  /** Reads the record back after a restart, so the organiser's download and the rooms' recent lines are complete. */
  restoreLog() {
    const lines = this.hub.store?.lines(this.code) || []; if (!lines.length) return;
    const byId = new Map();
    for (const l of lines) {
      if (l.t === 'u' && l.id && l.text) byId.set(l.id, { id: l.id, ts: l.ts, from: l.from, name: l.name, country: l.country, role: l.role, zone: l.zone, src: l.src, text: l.text, kind: l.kind, tr: {}, prov: {}, fail: {}, audio: {} });
      else if (l.t === 'tr') { const u = byId.get(l.id); if (u) { u.tr[l.lg] = l.text; u.prov[l.lg] = l.prov; } }
    }
    this.log = [...byId.values()].sort((a, b) => a.ts - b.ts).slice(-LOG_MAX);
    // a record that has grown far past what is kept is rewritten once, at start
    if (byId.size > LOG_MAX * 1.5) this.hub.store.rewrite(this.code, this.log.flatMap((u) => [{ t: 'u', id: u.id, ts: u.ts, from: u.from, name: u.name, country: u.country, role: u.role, zone: u.zone, src: u.src, text: u.text, kind: u.kind }, ...Object.keys(u.tr).map((lg) => ({ t: 'tr', id: u.id, lg, text: u.tr[lg], prov: u.prov[lg] }))]));
  }
  restore(s) {
    this.restoreLog();
    if (!s) return;
    const now = Date.now();
    for (const p of s.people || []) {
      if (!this.zone(p.zone) || !p.id || !p.token) continue;
      // offline for now: they get a couple of minutes to reconnect before they are forgotten
      this.people.set(p.id, { joined: now, phone: '', keys: [], ...p, key: p.phone || p.device, ws: null, online: false, gone: now + 60000, sent: [], graceUntil: 0 });
    }
    for (const [z, c] of Object.entries(s.ctls || {})) if (this.zone(z)) this.ctls.set(z, { muteAll: !!c.muteAll, allowed: new Set(c.allowed), muted: new Set(c.muted), hands: c.hands || [] });
    for (const a of s.abouts || []) if (this.zone(a.zone)) this.setAbout(a.zone, a.text, a.src);
  }
  zone(id) { return this.venue.zones.find((z) => z.id === id); }
  floor(zoneId) { if (!this.floors.has(zoneId)) this.floors.set(zoneId, { speaker: null, queue: [], last: 0 }); return this.floors.get(zoneId); }
  /** Speaking rules of one room: is it muted, who is allowed anyway, who is muted individually, whose hand is up. */
  ctl(zoneId) { if (!this.ctls.has(zoneId)) this.ctls.set(zoneId, { muteAll: false, allowed: new Set(), muted: new Set(), hands: [] }); return this.ctls.get(zoneId); }
  online() { return [...this.people.values()].filter((p) => p.online); }
  countOnline() { let n = 0; for (const p of this.people.values()) if (p.online) n++; return (this.count = n); }
  inZone(zoneId) { const out = []; for (const p of this.people.values()) if (p.online && p.zone === zoneId) out.push(p); return out; }
  /** Daily allowance of translated characters, so a stuck microphone cannot run up a bill. */
  spend(n) {
    const today = new Date().toDateString(); if (today !== this.day) { this.day = today; this.chars = 0; }
    if (this.chars + n > this.cfg.roomCharBudget) return false;
    this.chars += n; return true;
  }

  // ---------------------------------------------------------------- who may do what
  isGuide(p) { return !!p && (p.role === 'guide' || p.role === 'host'); }
  /** A guide controls the room they took charge of. A host controls every room. */
  inCharge(p, zoneId) { return !!p && !!zoneId && (p.role === 'host' || (p.role === 'guide' && p.charge === zoneId)); }
  canSpeak(p, zoneId = p.zone) {
    if (p.role === 'visitor') return false;
    if (this.isGuide(p)) return true;
    const c = this.ctl(zoneId);
    if (c.muted.has(p.id)) return false;
    return c.muteAll ? c.allowed.has(p.id) : true;
  }
  whyNot(p) { return p.role === 'visitor' ? 'Visitors can listen and read. Delegates and guides can speak.' : this.ctl(p.zone).muted.has(p.id) ? 'The guide has muted you. Raise your hand to ask to speak.' : 'The guide has muted the room. Raise your hand if you want to speak.'; }

  // ---------------------------------------------------------------- sending
  send(p, obj) { if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(obj)); }
  all(obj) { for (const p of this.people.values()) this.send(p, obj); }
  notice(p, msg) { this.send(p, { type: 'notice', msg }); }
  /** What everyone can see about a person: name, country, language, kind, where they are, and whether they may speak there. */
  card(p) {
    return { id: p.id, name: p.name, country: p.country, lang: p.speak, zone: p.zone, seat: p.seat, role: p.role, avatar: p.avatar,
      charge: p.charge || undefined, hand: this.ctl(p.zone).hands.includes(p.id) || undefined, can: this.canSpeak(p) };
  }
  // ---- what people see of the venue. Built for a crowd: everyone gets a few numbers about every room,
  // and the people (up to ROOM_CARDS of them) only of the room they are standing in.
  /** Every room in a few numbers: how many are there, who guides it, whether it is muted, who is speaking. */
  summary() {
    const rooms = {}; let total = 0;
    for (const z of this.venue.zones) rooms[z.id] = { n: 0 };
    for (const p of this.people.values()) {
      if (!p.online) continue; total++;
      const r = rooms[p.zone]; if (r) r.n++;
      if (p.role === 'guide' && p.charge && rooms[p.charge]) (rooms[p.charge].guides ||= []).push(p.name);
    }
    this.count = total;
    for (const [z, c] of this.ctls) if (c.muteAll && rooms[z]) rooms[z].muteAll = true;
    for (const [z, f] of this.floors) { const sp = f.speaker && this.people.get(f.speaker); if (sp && rooms[z]) rooms[z].speaking = sp.name; }
    return rooms;
  }
  /** The people of one room that everyone in it sees, most relevant first, and the room's microphone line. */
  detail(zoneId) {
    const f = this.floor(zoneId), c = this.ctl(zoneId), here = this.inZone(zoneId);
    const rank = (p) => (p.id === f.speaker ? 0 : this.isGuide(p) ? 1 : c.hands.includes(p.id) ? 2 : f.queue.includes(p.id) ? 3 : p.role === 'delegate' ? 4 : 5);
    if (here.length > ROOM_CARDS) here.sort((a, b) => rank(a) - rank(b) || a.joined - b.joined);
    return { people: here.slice(0, ROOM_CARDS).map((p) => this.card(p)), floors: f.speaker || f.queue.length ? { [zoneId]: { speaker: f.speaker, queue: f.queue.slice(0, 50) } } : {} };
  }
  requestList() { return [...this.requests.values()].map((r) => ({ id: r.id, name: r.m.name, country: r.m.country, lang: r.m.lang, ts: r.ts })); }
  /** The whole picture for one person (sent when they arrive or come back). */
  state(p) {
    const d = this.detail(p.zone);
    const you = this.card(p); p.cardSent = JSON.stringify(you);
    return { type: 'state', ...d, you, rooms: this.summary(), requests: this.isGuide(p) ? this.requestList() : [] };
  }
  /**
   * Sends what changed: room numbers to everyone, a room's people to those standing in it, waiting visitors to guides,
   * and a person's own card when it changed. In a crowd the head-counts move all the time, so they go out at a calm pace
   * (a muted room, a new guide or someone starting to speak still goes out at once).
   */
  flush() {
    const sum = this.summary(), rooms = JSON.stringify(sum), requests = JSON.stringify(this.requestList()), now = Date.now();
    const urgent = JSON.stringify(Object.entries(sum).map(([z, r]) => [z, !!r.muteAll, r.guides, !!r.speaking]));
    const n = this.count, pace = n < 150 ? 0 : n < 1000 ? 2000 : n < 4000 ? 5000 : 10000;
    let roomsNew = rooms !== this.sent.rooms;
    if (roomsNew && urgent === this.sent.urgent && now - (this.sent.roomsAt || 0) < pace) { roomsNew = false; this.later(pace - (now - this.sent.roomsAt)); } // only head-counts moved: wait
    const reqNew = requests !== this.sent.requests, changed = new Map();
    // a room's people go out as changes only (who came or changed, who went), not the whole list each time
    for (const z of this.venue.zones) {
      const d = this.detail(z.id), floors = JSON.stringify(d.floors), old = this.sent.zones.get(z.id) || { cards: new Map(), floors: '{}' }, cards = new Map(), up = [], gone = [];
      for (const c of d.people) { const j = JSON.stringify(c); cards.set(c.id, j); if (old.cards.get(c.id) !== j) up.push(j); }
      for (const id of old.cards.keys()) if (!cards.has(id)) gone.push(id);
      if (!up.length && !gone.length && floors === old.floors) continue;
      this.sent.zones.set(z.id, { cards, floors });
      changed.set(z.id, `${up.length ? `"up":[${up.join(',')}],` : ''}${gone.length ? `"gone":${JSON.stringify(gone)},` : ''}"floors":${floors},`);
    }
    if (roomsNew) { this.sent.rooms = rooms; this.sent.urgent = urgent; this.sent.roomsAt = now; }
    this.sent.requests = requests;
    for (const p of this.people.values()) {
      if (!p.ws || p.ws.readyState !== 1) continue;
      const mine = changed.get(p.zone) || '', req = reqNew && this.isGuide(p), card = JSON.stringify(this.card(p)), you = card !== p.cardSent;
      if (!mine && !roomsNew && !req && !you) continue;
      p.cardSent = card;
      // the pieces are put together as text, so a room's list is turned into JSON once, not once per person
      p.ws.send(`{"type":"state",${mine}${roomsNew ? `"rooms":${rooms},` : ''}${req ? `"requests":${requests},` : ''}${you ? `"you":${card},` : ''}"t":${now}}`);
    }
  }
  later(ms) { if (!this.slowTimer) { this.slowTimer = setTimeout(() => { this.slowTimer = null; this.touch(); }, Math.max(50, ms)); this.slowTimer.unref?.(); } }
  /** Something changed. Bursts of changes go out as one message; the bigger the crowd, the calmer the pace. */
  touch() {
    this.lastActive = Date.now(); this.hub.save();
    if (this.stateTimer) return;
    const n = this.count, wait = n < 150 ? 40 : n < 1000 ? 500 : n < 4000 ? 1500 : 3000;
    this.stateTimer = setTimeout(() => { this.stateTimer = null; if (!this.ended) this.flush(); }, wait);
  }
  error(p, code, msg) { this.send(p, { type: 'error', code, msg }); }

  // ---------------------------------------------------------------- arriving and leaving
  /**
   * Returns the person, or { error }, or { waiting: request } when a visitor has used up their free entries
   * and must be let in by a guide. onAdmit(person) is called later in that case.
   */
  join(ws, m, onAdmit) {
    const back = m.pid && this.people.get(m.pid); // returning: page reload or a dropped connection
    if (back && back.token === m.token) {
      if (back.ws && back.ws !== ws) { try { back.ws.close(4000, 'replaced'); } catch { /* ignore */ } }
      back.ws = ws; back.online = true; back.gone = 0;
      // a reloaded page no longer has its microphone on: free the room. (A connection that only dropped says resume and carries on.)
      if (this.holds(back) && !m.resume) { const f = this.floor(back.zone); f.speaker = null; this.next(back.zone); }
      this.welcome(back); this.touch();
      return back;
    }
    const host = !!this.cfg.hostKey && m.key === this.cfg.hostKey;
    const role = host ? 'host' : (['guide', 'delegate', 'visitor'].includes(m.role) ? m.role : 'visitor');
    const name = clean(m.name, 40);
    if (!name) return { error: 'Please enter your name.' };
    if (role === 'delegate' && !samePass(m.pass, this.cfg.delegatePass)) return { error: 'That pass is not right. Delegates enter with the pass given by the organisers.', code: 'pass' };
    if (role === 'guide' && !samePass(m.pass, this.cfg.guidePass)) return { error: 'That pass is not right. Guides enter with the guide pass.', code: 'pass' };
    if (role === 'visitor' && this.hub.gateOn() && !this.hub.gate.checkTicket(m.ticket)) return { error: 'Visitors enter by scanning the QR code on the screen at the entrance. Please scan it with your phone camera.', code: 'gate' };
    if (this.countOnline() >= this.cfg.maxPeople) return { error: 'The venue is full right now. Please try again in a few minutes.' };
    const who = { name, country: clean(m.country, 2).toUpperCase(), lang: isLang(m.lang) ? m.lang : 'en', avatar: m.avatar, zone: m.zone, charge: m.charge, device: clean(m.device, 48) || `anon-${rid(6)}`, phone: '', cookie: clean(m.cookie, 40), ip: clean(m.ip, 64) };
    // one person, one phone: a real mobile number, which can be in the venue once
    const ph = host ? { ok: false } : this.hub.checkPhone(m.phone, who.country);
    if (ph.ok) who.phone = this.hub.phoneKey(ph.e164);
    if (this.cfg.requirePhone && !host) {
      if (!ph.ok) return { error: ph.error, code: 'phone' };
      for (const q of [...this.people.values()]) {
        if (q.phone !== who.phone) continue;
        if (q.online && q.device !== who.device) return { error: 'This mobile number is already in the venue on another phone. Tap Leave there first, then enter here.', code: 'phone' };
        this.forget(q); // the same person coming back (same phone, or the other one is gone): the earlier entry is closed
      }
    }
    who.key = who.phone || who.device; // what a visitor's free entries are shown against
    who.keys = [who.phone, 'dv-' + who.device, who.cookie && 'ck-' + who.cookie];
    // one phone, one person: this browser's own ID and the cookie the server gave it. If someone is in the venue right now on this phone,
    // a second person cannot enter from it (another tab, another name, another number). If the earlier person is gone, the seat is free.
    if (this.cfg.oneDevice && !host) {
      const mine = who.keys.filter((k) => k && k !== who.phone);
      for (const q of [...this.people.values()]) {
        if (!(q.keys || []).some((k) => mine.includes(k))) continue;
        if (q.online && q.ws && q.ws.readyState === 1) return { error: 'Someone is already using this phone in the venue. One phone, one person: tap Leave on the first screen, then enter again.', code: 'device' };
        this.forget(q);
      }
    }
    if (role === 'visitor' && !this.hub.visitorEnters(who.keys, who.ip && 'ip-' + who.ip)) {
      for (const r of this.requests.values()) if (r.m.key === who.key) this.dropRequest(r); // one open request per person
      const req = { id: rid(6), ws, m: who, ts: Date.now(), onAdmit };
      this.requests.set(req.id, req);
      const guides = this.online().filter((g) => this.isGuide(g)).length;
      ws.send(JSON.stringify({ type: 'waiting', id: req.id, guides, msg: `You have used your ${this.cfg.visitorFreeEntries} free entries for today. A guide has been asked to let you in.` }));
      this.touch();
      return { waiting: req };
    }
    return this.enter(ws, who, role);
  }
  enter(ws, who, role) {
    const p = {
      id: rid(6), token: rid(12), name: who.name, country: who.country, speak: who.lang, listen: who.lang, role, device: who.device, phone: who.phone || '', key: who.key || who.device, keys: who.keys || [], joined: Date.now(),
      avatar: this.avatarOf(who.avatar, who.country), charge: role === 'guide' && this.zone(who.charge) ? who.charge : null,
      zone: null, seat: null, ws, online: true, gone: 0, sent: [], graceUntil: 0,
    };
    this.people.set(p.id, p);
    this.place(p, p.charge || (this.zone(who.zone) ? who.zone : this.venue.start));
    this.welcome(p); this.touch();
    return p;
  }
  /** 'flag' (the country's flag), a colour like #2f6fd0, or 'lang' (a colour that stands for the language). */
  avatarOf(a, country) { return a === 'flag' && country ? 'flag' : (/^#[0-9a-f]{6}$/i.test(a || '') ? a.toLowerCase() : (a === 'lang' || !country ? 'lang' : 'flag')); }
  welcome(p) {
    this.send(p, { type: 'welcome', space: this.code, state: this.state(p), history: this.history(p),
      you: { id: p.id, token: p.token, role: p.role, name: p.name, country: p.country, lang: p.speak, zone: p.zone, charge: p.charge, avatar: p.avatar, until: this.until(p) || undefined, left: this.until(p) ? Math.max(0, this.until(p) - Date.now()) : undefined },
      visits: p.role === 'visitor' ? { used: this.hub.visitsUsed(p.keys), free: this.cfg.visitorFreeEntries } : undefined });
    this.backfill(p); this.sendAbout(p);
    if (this.isGuide(p)) { const notes = this.hub.engineNotes(); if (notes.length) this.send(p, { type: 'engines', notes }); }
  }
  // visitors who must be let in by a guide
  admit(reqId) {
    const r = this.requests.get(reqId); if (!r) return;
    this.requests.delete(reqId);
    if (r.ws.readyState !== 1) return this.touch();
    const p = this.enter(r.ws, r.m, 'visitor');
    if (r.onAdmit) r.onAdmit(p);
  }
  decline(reqId) {
    const r = this.requests.get(reqId); if (!r) return;
    try { r.ws.send(JSON.stringify({ type: 'refused', msg: 'A guide did not let you in this time. Please ask at the registration desk.' })); } catch { /* ignore */ }
    this.dropRequest(r);
  }
  dropRequest(r) { if (this.requests.delete(r.id)) this.touch(); }
  /** When this person's session ends (ms), or 0 for no limit. Organisers have none. */
  until(p) { const min = this.cfg.sessionMinutes; return min > 0 && p.role !== 'host' ? (p.joined || Date.now()) + min * 60e3 : 0; }

  recent(p) { const since = Date.now() - HISTORY_AGE; return this.log.filter((u) => u.zone === p.zone && u.ts > since).slice(-HISTORY); }
  history(p) { return this.recent(p).map((u) => this.view(u, p, true)); }
  /** A newcomer first sees recent lines as they were said; each is then translated into their language and replaced. */
  backfill(p) {
    const lg = p.listen;
    for (const u of this.recent(p)) {
      if (u.from === p.id || u.src === lg || u.tr[lg] != null || u.fail[lg]) continue;
      if (!this.spend(u.text.length)) break;
      this.hub.translator.translate(u.text, u.src, lg).then((r) => { u.tr[lg] = r.text; u.prov[lg] = r.provider; this.keep({ t: 'tr', id: u.id, lg, text: r.text, prov: r.provider }); if (p.online && p.zone === u.zone && p.listen === lg) this.send(p, this.view(u, p, true)); }, () => {});
    }
  }
  disconnect(p, ws) {
    if (p.ws !== ws) return;
    p.online = false; p.ws = null; p.gone = Date.now();
    // a dropped connection is usually back within seconds: the speaker keeps the microphone meanwhile (see tick)
    if (this.holds(p)) { const f = this.floor(p.zone); f.queue = f.queue.filter((x) => x !== p.id); } else this.dropFloor(p);
    this.touch();
  }
  /** Takes someone out of the venue for good: their own Leave button, a host removing them, or a long absence. */
  forget(p) {
    this.dropFloor(p);
    for (const c of this.ctls.values()) { c.hands = c.hands.filter((x) => x !== p.id); c.allowed.delete(p.id); c.muted.delete(p.id); }
    this.people.delete(p.id); this.touch();
  }
  leave(p, msg) { this.send(p, { type: 'left', msg }); this.forget(p); }
  remove(p, reason) {
    if (p.ws) { this.send(p, { type: 'removed', msg: reason || 'An organiser removed you from the venue.' }); try { p.ws.close(4001, 'removed'); } catch { /* ignore */ } }
    this.forget(p);
  }

  // ---------------------------------------------------------------- seats and walking between rooms
  place(p, zoneId) {
    const zone = this.zone(zoneId) || this.venue.zones[0];
    if (!this.slots.has(zone.id)) this.slots.set(zone.id, seatSlots(zone));
    const taken = new Set([...this.people.values()].filter((q) => q !== p && q.zone === zone.id && q.seat).map((q) => q.seat.join(',')));
    const free = this.slots.get(zone.id).find((s) => !taken.has(s.join(',')));
    const [x0, z0, x1, z1] = zone.seatRect || zone.rect;
    p.zone = zone.id;
    p.seat = free || [+(x0 + 0.6 + Math.random() * Math.max(0.1, x1 - x0 - 1.2)).toFixed(2), +(z0 + 0.6 + Math.random() * Math.max(0.1, z1 - z0 - 1.2)).toFixed(2)];
  }
  /** Every room is open to everyone: entering one is all it takes to hear what is said there. */
  move(p, zoneId) {
    if (!this.zone(zoneId) || zoneId === p.zone) return;
    this.dropFloor(p);
    const old = this.ctl(p.zone); old.hands = old.hands.filter((x) => x !== p.id); old.allowed.delete(p.id); // a raised hand or a permission belongs to the room it was given in
    this.place(p, zoneId);
    this.send(p, { type: 'moved', zone: p.zone, history: this.history(p) });
    this.send(p, this.state(p)); // the people of the room just entered
    this.backfill(p); this.sendAbout(p);
    this.touch();
  }

  // ---------------------------------------------------------------- the floor: one speaker per room, others wait in line
  holds(p) { return this.floor(p.zone).speaker === p.id; }
  grant(zoneId, pid) {
    const f = this.floor(zoneId), p = this.people.get(pid);
    if (!p || !p.online || p.zone !== zoneId || !this.canSpeak(p)) return false;
    f.queue = f.queue.filter((x) => x !== pid); f.speaker = pid; f.last = Date.now();
    this.send(p, { type: 'floor', event: 'granted' });
    this.touch();
    return true;
  }
  next(zoneId) { const f = this.floor(zoneId); while (!f.speaker && f.queue.length) this.grant(zoneId, f.queue.shift()); }
  /** Ends whoever is speaking in a room, with a reason shown to them. */
  endTurn(zoneId, msg) {
    const f = this.floor(zoneId), p = this.people.get(f.speaker);
    f.speaker = null;
    if (p) { p.graceUntil = Date.now() + 3000; this.send(p, { type: 'floor', event: 'ended', msg }); }
  }
  requestFloor(p) {
    if (!this.canSpeak(p)) return this.error(p, 'muted', this.whyNot(p));
    const f = this.floor(p.zone);
    if (f.speaker === p.id) return this.send(p, { type: 'floor', event: 'granted' });
    // a guide does not wait behind delegates: the guide's voice comes first
    if (f.speaker && this.isGuide(p) && !this.isGuide(this.people.get(f.speaker))) this.endTurn(p.zone, `${p.name}, the guide, is speaking now.`);
    if (!f.speaker && (this.isGuide(p) || !f.queue.length)) return void this.grant(p.zone, p.id);
    if (!f.queue.includes(p.id)) f.queue.push(p.id);
    this.send(p, { type: 'floor', event: 'queued', position: f.queue.indexOf(p.id) + 1 });
    this.touch();
  }
  releaseFloor(p) {
    const f = this.floor(p.zone);
    if (f.speaker === p.id) { f.speaker = null; p.graceUntil = Date.now() + 3000; this.send(p, { type: 'floor', event: 'ended' }); this.next(p.zone); }
    else if (f.queue.includes(p.id)) { f.queue = f.queue.filter((x) => x !== p.id); this.send(p, { type: 'floor', event: 'ended' }); }
    this.touch();
  }
  dropFloor(p) {
    if (!p.zone) return;
    const f = this.floor(p.zone);
    f.queue = f.queue.filter((x) => x !== p.id);
    if (f.speaker === p.id) { f.speaker = null; this.next(p.zone); }
  }
  tick(now) {
    for (const [zoneId, f] of this.floors) {
      const sp = f.speaker && this.people.get(f.speaker);
      if (!sp) continue;
      // The microphone stays on until the speaker turns it off. Two exceptions:
      // the speaker's connection has been gone for a while, or others are waiting and nothing at all has been heard for a long time.
      if (!sp.online && now - sp.gone > RECONNECT_HOLD) { f.speaker = null; this.next(zoneId); this.touch(); }
      else if (this.cfg.floorIdleMs > 0 && f.queue.length && now - f.last > this.cfg.floorIdleMs) {
        this.endTurn(zoneId, 'Others are waiting to speak and your microphone heard nothing for a while, so it was passed on. Tap Speak to continue.');
        this.next(zoneId); this.touch();
      }
    }
    for (const p of [...this.people.values()]) {
      if (!p.online && p.gone && now - p.gone > 90000) { this.forget(p); continue; }
      // every session has a time limit: a reminder five minutes before, then the person is taken back to the welcome screen
      const end = this.until(p); if (!end || !p.online) continue;
      if (now >= end) this.leave(p, `Your session of ${this.sessionText()} has ended. Thank you for visiting. You can enter again from the welcome screen.`);
      else if (!p.warned && end - now <= 5 * 60e3) { p.warned = true; this.notice(p, `Your session ends in ${Math.max(1, Math.round((end - now) / 60e3))} minutes.`); }
    }
    // a room cannot stay muted with no guide left to unmute it
    for (const [zoneId, c] of this.ctls) {
      if (c.muteAll && ![...this.people.values()].some((g) => (g.role === 'guide' && g.charge === zoneId) || (g.role === 'host' && g.zone === zoneId))) {
        c.muteAll = false; c.allowed.clear();
        for (const q of this.inZone(zoneId)) this.notice(q, 'The guide has left, so everyone can speak again.');
        this.touch();
      }
    }
    for (const r of [...this.requests.values()]) if (now - r.ts > REQUEST_TTL || r.ws.readyState !== 1) this.dropRequest(r);
  }

  sessionText() { const m = this.cfg.sessionMinutes, h = Math.floor(m / 60), r = m % 60; return [h ? `${h} hour${h > 1 ? 's' : ''}` : '', r ? `${r} minutes` : ''].filter(Boolean).join(' '); }

  // ---------------------------------------------------------------- hands, and what a guide can do
  hand(p, up) {
    if (p.role !== 'delegate') return;
    const c = this.ctl(p.zone); c.hands = c.hands.filter((x) => x !== p.id);
    if (up) c.hands.push(p.id);
    this.touch();
  }
  guide(p, m) {
    if (!this.isGuide(p)) return this.error(p, 'forbidden', 'Only a guide can do that.');
    const t = m.target && this.people.get(m.target), deny = () => this.error(p, 'forbidden', 'You can do that only in the room you are in charge of.');
    switch (m.action) {
      case 'charge': { // choose the room this guide is in charge of (and go there); zone: null gives it up
        const z = this.zone(m.zone); p.charge = z ? z.id : null;
        if (z && p.zone !== z.id) this.move(p, z.id);
        break;
      }
      case 'mute-all': { // only guides speak; delegates raise a hand
        const zoneId = p.role === 'host' ? (this.zone(m.zone) ? m.zone : p.zone) : p.charge;
        if (!this.inCharge(p, zoneId)) return deny();
        const c = this.ctl(zoneId), f = this.floor(zoneId); c.muteAll = !!m.on; c.allowed.clear();
        if (c.muteAll) {
          if (f.speaker && !this.isGuide(this.people.get(f.speaker))) this.endTurn(zoneId, 'The guide has muted the room.');
          f.queue = f.queue.filter((x) => this.isGuide(this.people.get(x)));
        } else c.hands = [];
        for (const q of this.inZone(zoneId)) if (q.id !== p.id && !this.isGuide(q)) this.notice(q, c.muteAll ? 'The guide has muted the room. Raise your hand if you have a question.' : 'Everyone can speak again.');
        this.next(zoneId);
        break;
      }
      case 'allow': { // let one delegate speak
        if (!t || t.role !== 'delegate') return;
        if (!this.inCharge(p, t.zone)) return deny();
        const c = this.ctl(t.zone); c.muted.delete(t.id); if (c.muteAll) c.allowed.add(t.id); c.hands = c.hands.filter((x) => x !== t.id);
        this.notice(t, 'The guide has allowed you to speak. Tap Speak.'); this.send(t, this.state(t));
        break;
      }
      case 'mute': { // stop one delegate speaking
        if (!t || t.role !== 'delegate') return;
        if (!this.inCharge(p, t.zone)) return deny();
        const c = this.ctl(t.zone), f = this.floor(t.zone); c.allowed.delete(t.id); if (!c.muteAll) c.muted.add(t.id); c.hands = c.hands.filter((x) => x !== t.id);
        f.queue = f.queue.filter((x) => x !== t.id);
        if (f.speaker === t.id) { this.endTurn(t.zone, 'The guide has muted you.'); this.next(t.zone); } else this.notice(t, 'The guide has muted you. Raise your hand to ask to speak.');
        this.send(t, this.state(t));
        break;
      }
      case 'end-turn': if (t && this.inCharge(p, t.zone) && this.floor(t.zone).speaker === t.id && !this.isGuide(t)) { this.endTurn(t.zone, 'The guide ended your turn.'); this.next(t.zone); } break;
      case 'admit': this.admit(m.request); break;   // any guide can let a visitor back in
      case 'decline': this.decline(m.request); break;
      case 'about': { // the written explanation of a room, in the guide's own language
        const z = this.zone(m.zone) || this.zone(p.zone);
        if (!this.inCharge(p, z.id)) return deny();
        this.setAbout(z.id, m.text, p.speak);
        for (const q of this.inZone(z.id)) this.sendAbout(q);
        break;
      }
      case 'remove': if (p.role === 'host' && t && t.role !== 'host') this.remove(t); break;
      default: return;
    }
    this.touch();
  }

  // ---------------------------------------------------------------- speaking: translate once per language, deliver to each listener
  /** What one listener receives for a phrase: the original plus the version in their own language. */
  view(u, q, old = false, crowd = 0) {
    const self = u.from === q.id, same = self || q.listen === u.src;
    const tr = same ? null : (u.tr[q.listen] ?? null), lang = same ? u.src : q.listen;
    return {
      type: 'utterance', id: u.id, ts: u.ts, from: u.from, name: u.name, country: u.country, role: u.role, zone: u.zone, src: u.src, kind: u.kind, text: u.text,
      lang, tr, provider: same ? null : (u.prov[q.listen] || null), self, old,
      // in a very full room a server voice for every listener would be too much to send: there, each device uses its own voice
      audio: !self && (same || tr != null) && crowd <= this.cfg.serverVoiceMax && this.hub.speech.voiceUp(lang),
      failed: !same && tr == null ? (u.fail[q.listen] || (old ? 'history' : 'error')) : undefined,
    };
  }
  say(p, rawText, kind = 'text') {
    const text = clean(rawText, this.cfg.maxText);
    if (!text) return;
    const now = Date.now();
    // the last words of a turn that was just ended may still arrive: they are let through
    if (!this.canSpeak(p) && !(kind === 'voice' && now <= p.graceUntil)) return this.error(p, 'muted', this.whyNot(p));
    if (kind === 'voice' && !this.holds(p) && now > p.graceUntil) return this.error(p, 'floor', 'Your microphone is off. Tap Speak first.');
    p.sent = p.sent.filter((t) => now - t < 60000);
    if (p.sent.length >= 40) return this.error(p, 'rate', 'You are sending too fast. Please wait a moment.');
    p.sent.push(now);
    const f = this.floor(p.zone); if (f.speaker === p.id) f.last = now;
    this.lastActive = now;

    const u = { id: rid(8), ts: now, from: p.id, name: p.name, country: p.country, role: p.role, zone: p.zone, src: p.speak, text, kind, tr: {}, prov: {}, fail: {}, audio: {} };
    this.log.push(u); this.keep({ t: 'u', id: u.id, ts: u.ts, from: u.from, name: u.name, country: u.country, role: u.role, zone: u.zone, src: u.src, text: u.text, kind: u.kind });
    if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
    const stale = this.log[this.log.length - 1 - AUDIO_KEEP]; if (stale) stale.audio = {};

    const targets = new Set(), here = this.inZone(p.zone), crowd = here.length;
    // everyone who listens in the same language gets the very same message: it is put into JSON once
    const same = []; let sameMsg = null;
    for (const q of here) {
      if (q.id === p.id) this.send(q, this.view(u, q));
      else if (q.listen === u.src) same.push(q); // same language: deliver at once
      else targets.add(q.listen);
    }
    for (const q of same) { sameMsg ||= JSON.stringify(this.view(u, q, false, crowd)); if (q.ws && q.ws.readyState === 1) q.ws.send(sameMsg); }
    const deliver = (lg) => { let msg = null; for (const q of this.inZone(u.zone)) if (q.id !== p.id && q.listen === lg && q.listen !== u.src && q.ws && q.ws.readyState === 1) { msg ||= JSON.stringify(this.view(u, q, false, crowd)); q.ws.send(msg); } };
    const wanted = [];
    for (const lg of targets) { if (this.spend(text.length)) wanted.push(lg); else { u.fail[lg] = 'budget'; deliver(lg); } }
    const jobs = [...this.hub.translator.translateMany(text, u.src, wanted)].map(([lg, job]) => job.then(
      (r) => { u.tr[lg] = r.text; u.prov[lg] = r.provider; this.keep({ t: 'tr', id: u.id, lg, text: r.text, prov: r.provider }); deliver(lg); },
      (err) => { u.fail[lg] = 'error'; this.hub.log.warn(`[${this.code}] ${u.src}→${lg}: ${err.message}`); deliver(lg); },
    ));
    return Promise.all(jobs).then(() => u);
  }
  interim(p, rawText) {
    if (!this.holds(p)) return;
    const text = clean(rawText, 300); this.floor(p.zone).last = Date.now();
    const msg = JSON.stringify({ type: 'interim', from: p.id, name: p.name, src: p.speak, text });
    for (const q of this.inZone(p.zone)) if (q.id !== p.id && q.ws && q.ws.readyState === 1) q.ws.send(msg);
  }
  /** Audio for one phrase in one language. Made once, on first request, then shared by every listener of that language. */
  audioFor(id, lg) {
    const u = this.log.find((x) => x.id === id) || [...this.abouts.values()].find((x) => x.id === id);
    const text = u && (lg === u.src ? u.text : u.tr[lg]);
    if (!text) return null;
    if (!u.audio[lg]) { u.audio[lg] = this.hub.speech.synthesize(text.slice(0, 1200), lg); u.audio[lg].catch(() => { delete u.audio[lg]; }); }
    return u.audio[lg];
  }

  // ---------------------------------------------------------------- "About this place": a written explanation, read in the visitor's language
  setAbout(zoneId, text, src) {
    const t = cleanLong(text, 1500);
    if (!t) return void this.abouts.delete(zoneId);
    this.abouts.set(zoneId, { id: `about-${rid(6)}`, zone: zoneId, src: isLang(src) ? src : 'en', text: t, tr: {}, audio: {} });
  }
  sendAbout(p) {
    const a = this.abouts.get(p.zone);
    if (!a) return this.send(p, { type: 'about', zone: p.zone, id: null });
    const view = () => { const same = a.src === p.listen, tr = same ? null : (a.tr[p.listen] ?? null), lang = same || tr == null ? a.src : p.listen; return { type: 'about', zone: a.zone, id: a.id, src: a.src, text: a.text, lang, tr, pending: !same && tr == null, audio: this.hub.speech.voiceUp(lang) }; };
    const lg = p.listen;
    if (a.src === lg || a.tr[lg] != null || !this.spend(a.text.length)) return this.send(p, view());
    this.send(p, view());
    this.hub.translator.translate(a.text, a.src, lg).then((r) => { a.tr[lg] = r.text; if (p.online && p.zone === a.zone && p.listen === lg && this.abouts.get(a.zone) === a) this.send(p, view()); }, () => {});
  }

  // ---------------------------------------------------------------- own settings
  prefs(p, m) {
    const lg = isLang(m.lang) ? m.lang : null;
    if (lg && lg !== p.speak) { this.dropFloor(p); p.speak = lg; p.listen = lg; this.backfill(p); this.sendAbout(p); }
    if (m.avatar != null) p.avatar = this.avatarOf(m.avatar, p.country);
    this.send(p, this.state(p)); this.touch();
  }
  end(msg) {
    this.ended = true; this.all({ type: 'ended', msg });
    for (const p of this.people.values()) if (p.ws) { try { p.ws.close(4002, 'ended'); } catch { /* ignore */ } }
    this.hub.rooms.delete(this.code);
  }

  // ---------------------------------------------------------------- record
  /** Everything said in one room, with times, as one person reads it: in their language where a translation exists. */
  thread(p) {
    return this.log.filter((u) => u.zone === p.zone).map((u) => { const tr = u.src === p.listen ? null : (u.tr[p.listen] ?? null); return { ts: u.ts, name: u.name, role: u.role, src: u.src, text: u.text, tr }; });
  }
  transcript() {
    const langs = [...new Set(this.log.flatMap((u) => Object.keys(u.tr)))].sort();
    const rows = this.log.map((u) => ({ time: new Date(u.ts).toISOString(), room: (this.zone(u.zone) || {}).name || u.zone, speaker: u.name, role: u.role, country: u.country, kind: u.kind, language: u.src, original: u.text, translations: u.tr, engines: u.prov }));
    return { venue: this.name, space: this.code, note: 'AI interpretation. Not an official record.', languages: langs, rows };
  }
  transcriptCsv() {
    const t = this.transcript(), q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const head = ['time', 'room', 'speaker', 'role', 'country', 'kind', 'language', 'original', ...t.languages];
    return '﻿' + [head.map(q).join(','), ...t.rows.map((r) => [r.time, r.room, r.speaker, r.role, r.country, r.kind, r.language, r.original, ...t.languages.map((l) => r.translations[l] || '')].map(q).join(','))].join('\r\n');
  }
  speechLocale(p) { return speechLocale(p.speak, p.country); }
}
