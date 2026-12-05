// Rooms, delegates, seats, the speaking floor, and the per-language fan-out of every phrase.
import { randomBytes } from 'crypto';
import { isLang, speechLocale } from './languages.js';

const rid = (n = 9) => randomBytes(n).toString('base64url');
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes (0/O, 1/I/L)
const roomCode = () => Array.from(randomBytes(5), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const HISTORY = 15, LOG_MAX = 3000, AUDIO_KEEP = 120;

/** Seat positions for a zone: a grid inside the room, ordered from its focus point outwards. */
export function seatSlots(zone) {
  const [x0, z0, x1, z1] = zone.seatRect || [zone.rect[0] + 1.1, zone.rect[1] + 1.1, zone.rect[2] - 1.1, zone.rect[3] - 1.1];
  const step = zone.spacing || 1.5, slots = [];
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
  createRoom({ name, venue, mode, access } = {}) {
    const v = this.venues.get(venue) || this.venues.get(this.cfg.defaultVenue) || [...this.venues.values()][0];
    if (!v) throw new Error('no venue is installed');
    let code; do { code = roomCode(); } while (this.rooms.has(code));
    const room = new Room(this, { code, name: clean(name, 80) || 'Untitled session', venue: v, mode: mode === 'moderated' ? 'moderated' : 'open', access: access === 'invite' ? 'invite' : 'open' });
    this.rooms.set(code, room);
    return room;
  }
  get(code) { return this.rooms.get(String(code || '').toUpperCase()); }
  sweep() {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      room.tick(now);
      if (now - room.lastActive > this.cfg.roomTtlMs) { room.end('This session was closed after a long idle time.'); }
    }
  }
  close() { clearInterval(this.timer); }
}

export class Room {
  constructor(hub, { code, name, venue, mode, access }) {
    this.hub = hub; this.code = code; this.name = name; this.venue = venue; this.mode = mode; this.access = access;
    this.modKey = rid(12); this.people = new Map(); this.invites = new Map(); this.floors = new Map(); this.log = [];
    this.chars = 0; this.created = Date.now(); this.lastActive = Date.now(); this.slots = new Map(); this.stateTimer = null; this.ended = false;
  }
  get cfg() { return this.hub.cfg; }
  zone(id) { return this.venue.zones.find((z) => z.id === id); }
  floor(zoneId) { if (!this.floors.has(zoneId)) this.floors.set(zoneId, { speaker: null, queue: [], last: 0 }); return this.floors.get(zoneId); }
  online() { return [...this.people.values()].filter((p) => p.online); }
  inZone(zoneId) { return this.online().filter((p) => p.zone === zoneId); }

  // ---------------------------------------------------------------- sending
  send(p, obj) { if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(obj)); }
  all(obj) { for (const p of this.people.values()) this.send(p, obj); }
  publicPerson(p) { return { id: p.id, name: p.name, country: p.country, speak: p.speak, listen: p.listen, zone: p.zone, seat: p.seat, role: p.role, muted: p.muted, online: p.online }; }
  state() {
    const floors = {};
    for (const [z, f] of this.floors) if (f.speaker || f.queue.length) floors[z] = { speaker: f.speaker, queue: f.queue.slice() };
    return { type: 'state', room: { code: this.code, name: this.name, mode: this.mode, access: this.access }, people: [...this.people.values()].filter((p) => p.online).map((p) => this.publicPerson(p)), floors };
  }
  /** Sends the room state to everyone, coalescing bursts of changes into one message. */
  touch() {
    this.lastActive = Date.now();
    if (this.stateTimer) return;
    this.stateTimer = setTimeout(() => { this.stateTimer = null; if (!this.ended) this.all(this.state()); }, 40);
  }
  error(p, code, msg) { this.send(p, { type: 'error', code, msg }); }

  // ---------------------------------------------------------------- joining and leaving
  join(ws, m) {
    // returning delegate (page reload or a dropped connection)
    const back = m.pid && this.people.get(m.pid);
    if (back && back.token === m.token) {
      if (back.ws && back.ws !== ws) { try { back.ws.close(4000, 'replaced'); } catch { /* ignore */ } }
      back.ws = ws; back.online = true; back.gone = 0;
      this.welcome(back); this.touch();
      return back;
    }
    const isMod = !!m.key && m.key === this.modKey;
    let inv = null;
    if (m.invite) {
      inv = this.invites.get(m.invite);
      if (!inv) return { error: 'This invite link is not valid for this session.' };
      if (inv.used) return { error: 'This invite link was already used. Ask the moderator for a new one.' };
    }
    if (this.access === 'invite' && !isMod && !inv) return { error: 'This session is by invitation. Use your personal invite link.' };
    if (this.online().length >= this.cfg.maxPeople) return { error: 'This session is full.' };
    const speak = isLang(m.speak) ? m.speak : (inv && inv.speak) || 'en';
    const listen = isLang(m.listen) ? m.listen : speak;
    const name = (inv && inv.name) || clean(m.name, 40);
    if (!name) return { error: 'Please enter your name.' };
    const p = {
      id: rid(6), token: rid(12), name, country: clean((inv && inv.country) || m.country, 2).toUpperCase(), speak, listen,
      voice: m.voice !== false, zone: null, seat: null, role: isMod ? 'mod' : 'delegate', muted: false, ws, online: true, gone: 0, sent: [], graceUntil: 0,
    };
    if (inv) inv.used = true;
    this.people.set(p.id, p);
    this.place(p, this.zone(m.zone) ? m.zone : this.venue.start);
    this.welcome(p); this.touch();
    return p;
  }
  welcome(p) {
    this.send(p, { type: 'welcome', you: { id: p.id, token: p.token, role: p.role, name: p.name, country: p.country, speak: p.speak, listen: p.listen, voice: p.voice, zone: p.zone }, state: this.state(), history: this.history(p) });
    this.backfill(p);
  }
  recent(p) { return this.log.filter((u) => u.zone === p.zone).slice(-HISTORY); }
  history(p) { return this.recent(p).map((u) => this.view(u, p, true)); }
  /** A newcomer first sees recent lines as they were said; each is then translated into their language and replaced. */
  backfill(p) {
    const lg = p.listen;
    for (const u of this.recent(p)) {
      if (u.from === p.id || u.src === lg || u.tr[lg] != null || u.fail[lg]) continue;
      if (this.chars + u.text.length > this.cfg.roomCharBudget) break;
      this.chars += u.text.length;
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
    if (p.ws) { this.send(p, { type: 'removed', msg: reason || 'You were removed from this session.' }); try { p.ws.close(4001, 'removed'); } catch { /* ignore */ } }
    this.people.delete(p.id); this.touch();
  }

  // ---------------------------------------------------------------- seats and zones
  place(p, zoneId) {
    const zone = this.zone(zoneId) || this.venue.zones[0];
    if (!this.slots.has(zone.id)) this.slots.set(zone.id, seatSlots(zone));
    const taken = new Set([...this.people.values()].filter((q) => q !== p && q.zone === zone.id && q.seat).map((q) => q.seat.join(',')));
    const free = this.slots.get(zone.id).find((s) => !taken.has(s.join(',')));
    const [x0, z0, x1, z1] = zone.rect;
    p.zone = zone.id;
    p.seat = free || [+(x0 + 1 + Math.random() * (x1 - x0 - 2)).toFixed(2), +(z0 + 1 + Math.random() * (z1 - z0 - 2)).toFixed(2)];
  }
  move(p, zoneId) {
    if (!this.zone(zoneId) || zoneId === p.zone) return;
    this.dropFloor(p); this.place(p, zoneId);
    this.send(p, { type: 'moved', zone: p.zone, history: this.history(p) });
    this.backfill(p);
    this.touch();
  }

  // ---------------------------------------------------------------- the floor (one speaker per zone)
  holds(p) { return this.floor(p.zone).speaker === p.id; }
  grant(zoneId, pid) {
    const f = this.floor(zoneId), p = this.people.get(pid);
    if (!p || !p.online || p.zone !== zoneId || p.muted) return false;
    if (f.speaker && f.speaker !== pid) { const old = this.people.get(f.speaker); if (old) { old.graceUntil = Date.now() + 3000; this.send(old, { type: 'floor', event: 'revoked' }); } }
    f.queue = f.queue.filter((x) => x !== pid); f.speaker = pid; f.last = Date.now();
    this.send(p, { type: 'floor', event: 'granted' });
    this.touch();
    return true;
  }
  /** Passes a free floor to the next person waiting. In a moderated room the moderator decides instead. */
  next(zoneId) {
    const f = this.floor(zoneId);
    while (!f.speaker && this.mode === 'open' && f.queue.length) this.grant(zoneId, f.queue.shift());
  }
  requestFloor(p) {
    if (p.muted) return this.error(p, 'muted', 'The moderator has muted your microphone.');
    const f = this.floor(p.zone);
    if (f.speaker === p.id) return this.send(p, { type: 'floor', event: 'granted' });
    const direct = !f.speaker && (p.role === 'mod' || (this.mode === 'open' && !f.queue.length));
    if (direct) return void this.grant(p.zone, p.id);
    if (!f.queue.includes(p.id)) f.queue.push(p.id);
    this.send(p, { type: 'floor', event: 'queued', position: f.queue.indexOf(p.id) + 1 });
    this.touch();
  }
  releaseFloor(p) {
    const f = this.floor(p.zone);
    if (f.speaker === p.id) { f.speaker = null; p.graceUntil = Date.now() + 3000; this.send(p, { type: 'floor', event: 'released' }); this.next(p.zone); }
    else if (f.queue.includes(p.id)) { f.queue = f.queue.filter((x) => x !== p.id); this.send(p, { type: 'floor', event: 'released' }); }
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
      // a silent speaker gives way when others are waiting (open floor only)
      if (f.speaker && this.mode === 'open' && f.queue.length && now - f.last > this.cfg.floorIdleMs) {
        const p = this.people.get(f.speaker);
        f.speaker = null;
        if (p) { p.graceUntil = now + 3000; this.send(p, { type: 'floor', event: 'revoked', msg: 'Your turn ended after a pause, because others are waiting.' }); }
        this.next(zoneId); this.touch();
      }
    }
    for (const p of [...this.people.values()]) if (!p.online && p.gone && now - p.gone > 90000) { this.people.delete(p.id); }
  }

  // ---------------------------------------------------------------- speaking: translate once per language, deliver to each listener
  /** What one listener receives for a phrase: the original plus the version in their listening language. */
  view(u, q, old = false) {
    const self = u.from === q.id, same = self || q.listen === u.src;
    const tr = same ? null : (u.tr[q.listen] ?? null);
    const lang = same ? u.src : q.listen;
    return {
      type: 'utterance', id: u.id, ts: u.ts, from: u.from, name: u.name, country: u.country, zone: u.zone, src: u.src, kind: u.kind, text: u.text,
      lang, tr, provider: same ? null : (u.prov[q.listen] || null), self, old,
      audio: !self && (same || tr != null) && this.hub.speech.hasVoice(lang),
      failed: !same && tr == null ? (u.fail[q.listen] || (old ? 'history' : 'error')) : undefined,
    };
  }
  say(p, rawText, kind = 'text') {
    const text = clean(rawText, this.cfg.maxText);
    if (!text) return;
    if (p.muted) return this.error(p, 'muted', 'The moderator has muted you.');
    const now = Date.now();
    if (kind === 'voice' && !this.holds(p) && now > p.graceUntil) return this.error(p, 'floor', 'You do not have the floor. Tap Speak to ask for it.');
    p.sent = p.sent.filter((t) => now - t < 60000);
    if (p.sent.length >= 40) return this.error(p, 'rate', 'You are sending too fast. Please wait a moment.');
    p.sent.push(now);
    const f = this.floor(p.zone); if (f.speaker === p.id) f.last = now;
    this.lastActive = now;

    const u = { id: rid(8), ts: now, from: p.id, name: p.name, country: p.country, zone: p.zone, src: p.speak, text, kind, tr: {}, prov: {}, fail: {}, audio: {} };
    this.log.push(u);
    if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
    const stale = this.log[this.log.length - 1 - AUDIO_KEEP]; if (stale) stale.audio = {};

    const listeners = this.inZone(p.zone);
    const targets = new Set();
    for (const q of listeners) {
      if (q.id === p.id || q.listen === u.src) this.send(q, this.view(u, q)); // no translation needed: deliver at once
      else targets.add(q.listen);
    }
    const deliver = (lg) => { for (const q of this.inZone(u.zone)) if (q.id !== p.id && q.listen === lg && q.listen !== u.src) this.send(q, this.view(u, q)); };
    const jobs = [];
    for (const lg of targets) {
      if (this.chars + text.length > this.cfg.roomCharBudget) { u.fail[lg] = 'budget'; deliver(lg); continue; }
      this.chars += text.length;
      jobs.push(this.hub.translator.translate(text, u.src, lg).then(
        (r) => { u.tr[lg] = r.text; u.prov[lg] = r.provider; deliver(lg); },
        (err) => { u.fail[lg] = 'error'; this.hub.log.warn(`[room ${this.code}] ${u.src}→${lg}: ${err.message}`); deliver(lg); },
      ));
    }
    return Promise.all(jobs).then(() => u);
  }
  interim(p, rawText) {
    if (!this.holds(p)) return;
    const text = clean(rawText, 300); this.floor(p.zone).last = Date.now();
    for (const q of this.inZone(p.zone)) if (q.id !== p.id) this.send(q, { type: 'interim', from: p.id, src: p.speak, text });
  }
  /** Audio for one phrase in one language. Made once, on first request, then shared by every listener of that language. */
  audioFor(uttId, lg) {
    const u = this.log.find((x) => x.id === uttId);
    const text = u && (lg === u.src ? u.text : u.tr[lg]);
    if (!text) return null;
    if (!u.audio[lg]) { u.audio[lg] = this.hub.speech.synthesize(text, lg); u.audio[lg].catch(() => { delete u.audio[lg]; }); }
    return u.audio[lg];
  }

  // ---------------------------------------------------------------- settings and moderator actions
  prefs(p, m) {
    if (isLang(m.listen)) p.listen = m.listen;
    if (isLang(m.speak)) p.speak = m.speak;
    if (typeof m.voice === 'boolean') p.voice = m.voice;
    this.touch();
  }
  moderate(p, m) {
    if (p.role !== 'mod') return this.error(p, 'forbidden', 'Only the moderator can do that.');
    const t = m.target && this.people.get(m.target);
    switch (m.action) {
      case 'grant': if (t) this.grant(t.zone, t.id); break;
      case 'revoke': if (t) { const f = this.floor(t.zone); if (f.speaker === t.id) { f.speaker = null; t.graceUntil = Date.now() + 3000; this.send(t, { type: 'floor', event: 'revoked', msg: 'The moderator ended your turn.' }); this.next(t.zone); } } break;
      case 'mute': if (t && t.role !== 'mod') { t.muted = true; this.dropFloor(t); this.send(t, { type: 'floor', event: 'revoked', msg: 'The moderator has muted you.' }); } break;
      case 'unmute': if (t) t.muted = false; break;
      case 'remove': if (t && t.role !== 'mod') this.remove(t); break;
      case 'mode': if (m.value === 'open' || m.value === 'moderated') { this.mode = m.value; for (const z of this.floors.keys()) this.next(z); } break;
      case 'access': if (m.value === 'open' || m.value === 'invite') this.access = m.value; break;
      case 'invite': {
        const token = rid(9), name = clean(m.name, 40);
        if (!name) return this.error(p, 'invite', 'An invite needs a name.');
        this.invites.set(token, { name, country: clean(m.country, 2).toUpperCase(), speak: isLang(m.speak) ? m.speak : null, used: false });
        this.send(p, { type: 'invite', token, name });
        break;
      }
      case 'end': return this.end('The moderator ended this session.');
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
    const rows = this.log.map((u) => ({ time: new Date(u.ts).toISOString(), zone: (this.zone(u.zone) || {}).name || u.zone, speaker: u.name, country: u.country, kind: u.kind, language: u.src, original: u.text, translations: u.tr, engines: u.prov }));
    return { room: this.name, code: this.code, note: 'AI interpretation. Not an official record.', languages: langs, rows };
  }
  transcriptCsv() {
    const t = this.transcript(), q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const head = ['time', 'zone', 'speaker', 'country', 'kind', 'language', 'original', ...t.languages];
    return '﻿' + [head.map(q).join(','), ...t.rows.map((r) => [r.time, r.zone, r.speaker, r.country, r.kind, r.language, r.original, ...t.languages.map((l) => r.translations[l] || '')].map(q).join(','))].join('\r\n');
  }
  speechLocale(p) { return speechLocale(p.speak, p.country); }
}
