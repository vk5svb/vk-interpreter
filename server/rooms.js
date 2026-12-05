// The venue as one open space: delegates, their seats, the rooms they walk between,
// one speaker at a time per room, and the per-language fan-out of every phrase.
import { randomBytes } from 'crypto';
import { isLang, speechLocale } from './languages.js';

const rid = (n = 9) => randomBytes(n).toString('base64url');
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanLong = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const HISTORY = 15, LOG_MAX = 4000, AUDIO_KEEP = 150;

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
  constructor({ translator, speech, venues, cfg, log = console }) {
    Object.assign(this, { translator, speech, venues, cfg, log });
    this.rooms = new Map();
    this.timer = setInterval(() => this.sweep(), 5000); this.timer.unref?.();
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
      this.rooms.set(code, new Room(this, { code, venue: v, permanent: space === 'main' }));
    }
    return this.rooms.get(code);
  }
  get(code) { return this.rooms.get(String(code || '')); }
  sweep() {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      room.tick(now);
      if (!room.permanent && now - room.lastActive > this.cfg.roomTtlMs) room.end('This space was closed after a long idle time.');
    }
  }
  close() { clearInterval(this.timer); }
}

export class Room {
  constructor(hub, { code, venue, permanent }) {
    this.hub = hub; this.code = code; this.venue = venue; this.name = venue.name; this.permanent = permanent;
    this.people = new Map(); this.floors = new Map(); this.log = []; this.slots = new Map(); this.abouts = new Map();
    this.chars = 0; this.day = new Date().toDateString(); this.lastActive = Date.now(); this.stateTimer = null; this.ended = false;
    for (const z of venue.zones) if (z.about) this.setAbout(z.id, z.about, z.aboutLang || 'en');
  }
  get cfg() { return this.hub.cfg; }
  zone(id) { return this.venue.zones.find((z) => z.id === id); }
  floor(zoneId) { if (!this.floors.has(zoneId)) this.floors.set(zoneId, { speaker: null, queue: [], last: 0 }); return this.floors.get(zoneId); }
  online() { return [...this.people.values()].filter((p) => p.online); }
  inZone(zoneId) { return this.online().filter((p) => p.zone === zoneId); }
  /** Daily allowance of translated characters, so a stuck microphone cannot run up a bill. */
  spend(n) {
    const today = new Date().toDateString(); if (today !== this.day) { this.day = today; this.chars = 0; }
    if (this.chars + n > this.cfg.roomCharBudget) return false;
    this.chars += n; return true;
  }

  // ---------------------------------------------------------------- sending
  send(p, obj) { if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(obj)); }
  all(obj) { for (const p of this.people.values()) this.send(p, obj); }
  /** What everyone can see about a delegate: name, country, language, where they are. */
  card(p) { return { id: p.id, name: p.name, country: p.country, lang: p.speak, zone: p.zone, seat: p.seat, role: p.role, muted: p.muted || undefined }; }
  state() {
    const floors = {};
    for (const [z, f] of this.floors) if (f.speaker || f.queue.length) floors[z] = { speaker: f.speaker, queue: f.queue.slice() };
    return { type: 'state', people: this.online().map((p) => this.card(p)), floors };
  }
  /** Sends the state to everyone, coalescing bursts of changes into one message. */
  touch() {
    this.lastActive = Date.now();
    if (this.stateTimer) return;
    this.stateTimer = setTimeout(() => { this.stateTimer = null; if (!this.ended) this.all(this.state()); }, 40);
  }
  error(p, code, msg) { this.send(p, { type: 'error', code, msg }); }

  // ---------------------------------------------------------------- arriving and leaving
  join(ws, m) {
    const back = m.pid && this.people.get(m.pid); // a returning delegate: page reload or a dropped connection
    if (back && back.token === m.token) {
      if (back.ws && back.ws !== ws) { try { back.ws.close(4000, 'replaced'); } catch { /* ignore */ } }
      back.ws = ws; back.online = true; back.gone = 0;
      this.welcome(back); this.touch();
      return back;
    }
    if (this.online().length >= this.cfg.maxPeople) return { error: 'The venue is full right now. Please try again in a few minutes.' };
    const name = clean(m.name, 40);
    if (!name) return { error: 'Please enter your name.' };
    const speak = isLang(m.lang) ? m.lang : 'en';
    const host = !!this.cfg.hostKey && m.key === this.cfg.hostKey;
    const p = {
      id: rid(6), token: rid(12), name, country: clean(m.country, 2).toUpperCase(), speak, listen: speak,
      zone: null, seat: null, role: host ? 'host' : (m.guide ? 'guide' : 'delegate'), muted: false, ws, online: true, gone: 0, sent: [], graceUntil: 0,
    };
    this.people.set(p.id, p);
    this.place(p, this.zone(m.zone) ? m.zone : this.venue.start);
    this.welcome(p); this.touch();
    return p;
  }
  welcome(p) {
    this.send(p, { type: 'welcome', you: { id: p.id, token: p.token, role: p.role, name: p.name, country: p.country, lang: p.speak, zone: p.zone }, space: this.code, state: this.state(), history: this.history(p) });
    this.backfill(p); this.sendAbout(p);
  }
  recent(p) { return this.log.filter((u) => u.zone === p.zone).slice(-HISTORY); }
  history(p) { return this.recent(p).map((u) => this.view(u, p, true)); }
  /** A newcomer first sees recent lines as they were said; each is then translated into their language and replaced. */
  backfill(p) {
    const lg = p.listen;
    for (const u of this.recent(p)) {
      if (u.from === p.id || u.src === lg || u.tr[lg] != null || u.fail[lg]) continue;
      if (!this.spend(u.text.length)) break;
      this.hub.translator.translate(u.text, u.src, lg).then((r) => { u.tr[lg] = r.text; u.prov[lg] = r.provider; if (p.online && p.zone === u.zone && p.listen === lg) this.send(p, this.view(u, p, true)); }, () => {});
    }
  }
  disconnect(p, ws) {
    if (p.ws !== ws) return;
    p.online = false; p.ws = null; p.gone = Date.now();
    this.dropFloor(p); this.touch();
  }
  remove(p, reason) {
    this.dropFloor(p);
    if (p.ws) { this.send(p, { type: 'removed', msg: reason || 'A host removed you from the venue.' }); try { p.ws.close(4001, 'removed'); } catch { /* ignore */ } }
    this.people.delete(p.id); this.touch();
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
  /** Every room is open to everyone: entering one is all it takes to hear and speak there. */
  move(p, zoneId) {
    if (!this.zone(zoneId) || zoneId === p.zone) return;
    this.dropFloor(p); this.place(p, zoneId);
    this.send(p, { type: 'moved', zone: p.zone, history: this.history(p) });
    this.backfill(p); this.sendAbout(p);
    this.touch();
  }

  // ---------------------------------------------------------------- the floor: one speaker per room, others wait in line
  holds(p) { return this.floor(p.zone).speaker === p.id; }
  grant(zoneId, pid) {
    const f = this.floor(zoneId), p = this.people.get(pid);
    if (!p || !p.online || p.zone !== zoneId || p.muted) return false;
    f.queue = f.queue.filter((x) => x !== pid); f.speaker = pid; f.last = Date.now();
    this.send(p, { type: 'floor', event: 'granted' });
    this.touch();
    return true;
  }
  next(zoneId) { const f = this.floor(zoneId); while (!f.speaker && f.queue.length) this.grant(zoneId, f.queue.shift()); }
  requestFloor(p) {
    if (p.muted) return this.error(p, 'muted', 'A host has muted you.');
    const f = this.floor(p.zone);
    if (f.speaker === p.id) return this.send(p, { type: 'floor', event: 'granted' });
    if (!f.speaker && !f.queue.length) return void this.grant(p.zone, p.id);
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
      // a silent speaker gives way: quickly when others are waiting, after a longer pause otherwise
      if (f.speaker && now - f.last > (f.queue.length ? this.cfg.floorIdleMs : this.cfg.floorIdleMs * 4)) {
        const p = this.people.get(f.speaker);
        f.speaker = null;
        if (p) { p.graceUntil = now + 3000; this.send(p, { type: 'floor', event: 'ended', msg: 'Your microphone was turned off after a pause. Tap Speak to continue.' }); }
        this.next(zoneId); this.touch();
      }
    }
    for (const p of [...this.people.values()]) if (!p.online && p.gone && now - p.gone > 90000) this.people.delete(p.id);
  }

  // ---------------------------------------------------------------- speaking: translate once per language, deliver to each listener
  /** What one listener receives for a phrase: the original plus the version in their own language. */
  view(u, q, old = false) {
    const self = u.from === q.id, same = self || q.listen === u.src;
    const tr = same ? null : (u.tr[q.listen] ?? null), lang = same ? u.src : q.listen;
    return {
      type: 'utterance', id: u.id, ts: u.ts, from: u.from, name: u.name, country: u.country, role: u.role, zone: u.zone, src: u.src, kind: u.kind, text: u.text,
      lang, tr, provider: same ? null : (u.prov[q.listen] || null), self, old,
      audio: !self && (same || tr != null) && this.hub.speech.hasVoice(lang),
      failed: !same && tr == null ? (u.fail[q.listen] || (old ? 'history' : 'error')) : undefined,
    };
  }
  say(p, rawText, kind = 'text') {
    const text = clean(rawText, this.cfg.maxText);
    if (!text) return;
    if (p.muted) return this.error(p, 'muted', 'A host has muted you.');
    const now = Date.now();
    if (kind === 'voice' && !this.holds(p) && now > p.graceUntil) return this.error(p, 'floor', 'Your microphone is off. Tap Speak first.');
    p.sent = p.sent.filter((t) => now - t < 60000);
    if (p.sent.length >= 40) return this.error(p, 'rate', 'You are sending too fast. Please wait a moment.');
    p.sent.push(now);
    const f = this.floor(p.zone); if (f.speaker === p.id) f.last = now;
    this.lastActive = now;

    const u = { id: rid(8), ts: now, from: p.id, name: p.name, country: p.country, role: p.role, zone: p.zone, src: p.speak, text, kind, tr: {}, prov: {}, fail: {}, audio: {} };
    this.log.push(u);
    if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
    const stale = this.log[this.log.length - 1 - AUDIO_KEEP]; if (stale) stale.audio = {};

    const targets = new Set();
    for (const q of this.inZone(p.zone)) {
      if (q.id === p.id || q.listen === u.src) this.send(q, this.view(u, q)); // same language: deliver at once
      else targets.add(q.listen);
    }
    const deliver = (lg) => { for (const q of this.inZone(u.zone)) if (q.id !== p.id && q.listen === lg && q.listen !== u.src) this.send(q, this.view(u, q)); };
    const wanted = [];
    for (const lg of targets) { if (this.spend(text.length)) wanted.push(lg); else { u.fail[lg] = 'budget'; deliver(lg); } }
    const jobs = [...this.hub.translator.translateMany(text, u.src, wanted)].map(([lg, job]) => job.then(
      (r) => { u.tr[lg] = r.text; u.prov[lg] = r.provider; deliver(lg); },
      (err) => { u.fail[lg] = 'error'; this.hub.log.warn(`[${this.code}] ${u.src}→${lg}: ${err.message}`); deliver(lg); },
    ));
    return Promise.all(jobs).then(() => u);
  }
  interim(p, rawText) {
    if (!this.holds(p)) return;
    const text = clean(rawText, 300); this.floor(p.zone).last = Date.now();
    for (const q of this.inZone(p.zone)) if (q.id !== p.id) this.send(q, { type: 'interim', from: p.id, src: p.speak, text });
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
    const view = () => { const same = a.src === p.listen, tr = same ? null : (a.tr[p.listen] ?? null), lang = same || tr == null ? a.src : p.listen; return { type: 'about', zone: a.zone, id: a.id, src: a.src, text: a.text, lang, tr, pending: !same && tr == null, audio: this.hub.speech.hasVoice(lang) }; };
    const lg = p.listen;
    if (a.src === lg || a.tr[lg] != null || !this.spend(a.text.length)) return this.send(p, view());
    this.send(p, view());
    this.hub.translator.translate(a.text, a.src, lg).then((r) => { a.tr[lg] = r.text; if (p.online && p.zone === a.zone && p.listen === lg && this.abouts.get(a.zone) === a) this.send(p, view()); }, () => {});
  }

  // ---------------------------------------------------------------- own settings, and the few things a host can do
  prefs(p, m) {
    const lg = isLang(m.lang) ? m.lang : null;
    if (lg && lg !== p.speak) { this.dropFloor(p); p.speak = lg; p.listen = lg; this.backfill(p); this.sendAbout(p); }
    if (typeof m.guide === 'boolean' && p.role !== 'host') p.role = m.guide ? 'guide' : 'delegate';
    this.touch();
  }
  host(p, m) {
    if (p.role !== 'host') return this.error(p, 'forbidden', 'Only a host can do that.');
    const t = m.target && this.people.get(m.target);
    switch (m.action) {
      case 'end-turn': if (t) { const f = this.floor(t.zone); if (f.speaker === t.id) { f.speaker = null; t.graceUntil = Date.now() + 3000; this.send(t, { type: 'floor', event: 'ended', msg: 'A host ended your turn.' }); this.next(t.zone); } } break;
      case 'mute': if (t && t.role !== 'host') { t.muted = true; this.dropFloor(t); this.send(t, { type: 'floor', event: 'ended', msg: 'A host has muted you.' }); } break;
      case 'unmute': if (t) t.muted = false; break;
      case 'remove': if (t && t.role !== 'host') this.remove(t); break;
      case 'about': { // set or clear the explanation of a room; written in the host's own language
        const z = this.zone(m.zone); if (!z) return;
        this.setAbout(z.id, m.text, p.speak);
        for (const q of this.inZone(z.id)) this.sendAbout(q);
        break;
      }
      default: return;
    }
    this.touch();
  }
  end(msg) {
    this.ended = true; this.all({ type: 'ended', msg });
    for (const p of this.people.values()) if (p.ws) { try { p.ws.close(4002, 'ended'); } catch { /* ignore */ } }
    this.hub.rooms.delete(this.code);
  }

  // ---------------------------------------------------------------- record
  transcript() {
    const langs = [...new Set(this.log.flatMap((u) => Object.keys(u.tr)))].sort();
    const rows = this.log.map((u) => ({ time: new Date(u.ts).toISOString(), room: (this.zone(u.zone) || {}).name || u.zone, speaker: u.name, country: u.country, kind: u.kind, language: u.src, original: u.text, translations: u.tr, engines: u.prov }));
    return { venue: this.name, space: this.code, note: 'AI interpretation. Not an official record.', languages: langs, rows };
  }
  transcriptCsv() {
    const t = this.transcript(), q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const head = ['time', 'room', 'speaker', 'country', 'kind', 'language', 'original', ...t.languages];
    return '﻿' + [head.map(q).join(','), ...t.rows.map((r) => [r.time, r.room, r.speaker, r.country, r.kind, r.language, r.original, ...t.languages.map((l) => r.translations[l] || '')].map(q).join(','))].join('\r\n');
  }
  speechLocale(p) { return speechLocale(p.speak, p.country); }
}
