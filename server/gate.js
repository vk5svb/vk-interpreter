// The visitors' gate: a visitor can only come in by scanning the code shown on the screen at the entrance.
// The code changes every few seconds, so a link sent on to a friend stops working within about two minutes.
//
//   token  = what the live code contains. Valid for a short while after it was shown.
//   ticket = what a phone gets in exchange for a valid token. Valid long enough to fill in the welcome form.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const TICKET_MS = 20 * 60e3;
const KEEP = 5; // a code stays valid while it is one of the latest 5 (about 2.5 minutes with 30-second codes)

export class Gate {
  constructor(secret, slotMs = 30000) { this.secret = String(secret); this.slotMs = Math.max(1000, slotMs); }
  mac(text) { return createHmac('sha256', this.secret).update(text).digest('base64url').slice(0, 22); }
  same(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); }
  slot(now = Date.now()) { return Math.floor(now / this.slotMs); }
  /** The code to show right now. */
  token(now = Date.now()) { const s = this.slot(now); return `${s}.${this.mac('t' + s)}`; }
  /** How long a code stays valid after it is first shown, in milliseconds. */
  get lifeMs() { return this.slotMs * KEEP; }
  checkToken(token, now = Date.now()) {
    const m = /^(\d{1,12})\.([\w-]{22})$/.exec(String(token || '')); if (!m) return false;
    const s = Number(m[1]), cur = this.slot(now);
    return s <= cur + 1 && s > cur - KEEP && this.same(m[2], this.mac('t' + s));
  }
  ticket(now = Date.now()) { const exp = now + TICKET_MS; return `${exp}.${this.mac('k' + exp)}`; }
  checkTicket(ticket, now = Date.now()) {
    const m = /^(\d{10,16})\.([\w-]{22})$/.exec(String(ticket || '')); if (!m) return false;
    const exp = Number(m[1]); return exp > now && exp <= now + TICKET_MS + 5000 && this.same(m[2], this.mac('k' + exp));
  }
}
