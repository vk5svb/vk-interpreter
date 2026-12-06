// Mobile numbers: is this a real mobile number, and which one is it?
// Format and number-range rules come from libphonenumber (the same rules Android uses); no SMS is sent, so this
// proves a number is possible, not that it belongs to the person. See docs/HOSTING.md for adding an SMS code.
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

const MOBILE = new Set(['MOBILE', 'FIXED_LINE_OR_MOBILE']);
const UP = '01234567890123456789', DOWN = '98765432109876543210';

/** Numbers people type to get past a form: 9999999999, 9000000000, 1234567890, 9876543210, 9898989898. */
export function looksFake(national) {
  const d = String(national);
  if (/(\d)\1{6,}/.test(d)) return true;                       // seven or more of the same digit in a row
  if (new Set(d).size <= 2) return true;                       // built from only one or two different digits
  if (UP.includes(d) || DOWN.includes(d)) return true;         // counting up or down
  if (UP.includes(d.slice(1)) || DOWN.includes(d.slice(1))) return true; // the same after the first digit: 9123456789, 8987654321
  if (d.length % 2 === 0 && d.slice(0, d.length / 2) === d.slice(d.length / 2)) return true; // two equal halves: 9876598765
  if (/^(\d\d)\1+$/.test(d)) return true;                      // one pair repeated: 9898989898
  return false;
}

/**
 * Checks what was typed. A number without "+" is read as a number of the venue's country first, then of the
 * person's own country. Returns { ok: true, e164 } or { ok: false, error }.
 */
export function checkPhone(raw, country = '', home = 'IN', strict = true) {
  const typed = String(raw ?? '').trim();
  const say = (error) => ({ ok: false, error });
  const homeHint = home === 'IN' ? 'Indian numbers have 10 digits and start with 6, 7, 8 or 9. ' : '';
  const how = `${homeHint}For a number of another country, start with + and the country code, for example +66 81 234 5678.`;
  if (!typed) return say('Please enter your mobile number.');
  if (typed.length > 24 || /[^\d\s+().-]/.test(typed) || typed.indexOf('+') > 0) return say(`A mobile number has only digits. ${how}`);
  const digits = typed.replace(/\D/g, '');
  if (digits.length < 7) return say(`That mobile number is too short. ${how}`);
  if (digits.length > 15) return say(`That mobile number is too long. ${how}`);
  const tries = typed.startsWith('+') ? [[typed]] : digits.startsWith('00') ? [['+' + digits.slice(2)]]
    : [[typed, home], ...(/^[A-Z]{2}$/.test(country) && country !== home ? [[typed, country]] : [])];
  let landline = false;
  for (const [text, region] of tries) {
    let pn; try { pn = parsePhoneNumberFromString(text, region); } catch { pn = null; }
    if (!pn || !pn.isValid()) continue;
    if (!MOBILE.has(pn.getType())) { landline = true; continue; }
    if (strict && looksFake(pn.nationalNumber)) return say('That is not a real mobile number. Please enter your own number.');
    return { ok: true, e164: pn.number, region: pn.country || region || '' };
  }
  return say(landline ? `That is not a mobile number. Please enter the number of your mobile phone. ${how}` : `That is not a valid mobile number. ${how}`);
}

/** For tests and the load tools only: the i-th of an endless list of different, well-formed Indian mobile numbers. */
const made = []; let cursor = 0;
export function testPhone(i) {
  while (made.length <= i) { const n = String(7200013571 + 7919 * cursor++); if (checkPhone(n).ok) made.push(n); }
  return made[i];
}
