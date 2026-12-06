import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPhone, looksFake, testPhone } from '../server/phone.js';
import { startApp, delegate } from './helpers.mjs';

test('a real mobile number is accepted however it is written, and is always read as the same number', () => {
  for (const n of ['98201 34567', '+91 98201 34567', '09820134567', '919820134567', '0091 98201 34567', '98201-34567', '(982) 013 4567']) {
    assert.deepEqual(checkPhone(n, 'IN'), { ok: true, e164: '+919820134567', region: 'IN' }, n);
  }
  assert.equal(checkPhone('+44 7911 123456', 'GB').e164, '+447911123456', 'another country, written with +');
  assert.equal(checkPhone('07911 123456', 'GB').e164, '+447911123456', 'another country, written the local way by someone from there');
  assert.equal(checkPhone('415 555 2671', 'US').e164, '+14155552671');
});

test('a wrong number is refused, with a reason', () => {
  const no = (n, re, c = 'IN') => { const r = checkPhone(n, c); assert.equal(r.ok, false, `${n} must be refused`); assert.match(r.error, re, n); };
  no('', /enter your mobile number/);
  no('12345', /too short/);
  no('98201345', /not a valid mobile number/);           // 8 digits
  no('982013456', /not a valid mobile number/);          // 9 digits
  no('98201345678', /not a valid mobile number/);        // 11 digits
  no('5820134567', /not a valid mobile number/);         // Indian mobiles start with 6 to 9
  no('2212345678', /not a valid mobile number|not a mobile number/); // a landline
  no('98201abc67', /only digits/);
  no('9820134567+', /only digits/);
  no('+00 000 000 000', /not a valid mobile number/);
  no('12345678901234567890', /too long/);
  no('+44 20 7946 0958', /not a mobile number/, 'GB');    // a London landline
});

test('made-up numbers are refused even when they have the right shape', () => {
  for (const n of ['9999999999', '9000000000', '9000000001', '9876543210', '9123456789', '9898989898', '8888800000', '9811198111', '7777777123', '6000000000']) {
    const r = checkPhone(n, 'IN'); assert.equal(r.ok, false, `${n} must be refused`); assert.match(r.error, /not a real mobile number/, n);
  }
  assert.equal(checkPhone('9999999999', 'IN', 'IN', false).ok, true, 'PHONE_STRICT=off allows them');
  assert.equal(looksFake('9820134567'), false); assert.equal(looksFake('7045612389'), false);
});

test('the numbers used by the tests and load tools are all different and all pass', () => {
  const seen = new Set(); for (let i = 0; i < 3000; i++) { const n = testPhone(i); assert.ok(checkPhone(n).ok, n); seen.add(n); }
  assert.equal(seen.size, 3000);
});

test('the venue door applies the same check: nobody enters with a wrong or made-up number', async () => {
  const app = await startApp();
  const tryIt = async (phone, role = 'visitor', extra = {}) => (await delegate(app, { name: 'Vis', lang: 'en', role, phone, ...extra }).ready);
  for (const bad of ['', '123', '98201', '12345678', '0000000000', '1111111111', '9999999999', '1234567890', '9876543210', '5555555555', 'abcdefghij', '98201 3456', '+91 12345 67890']) {
    const r = await tryIt(bad); assert.equal(r.type, 'refused', `visitor with "${bad}" must be refused`); assert.equal(r.code, 'phone');
  }
  assert.equal((await tryIt('9999999999', 'delegate')).code, 'phone', 'delegates too');
  assert.equal((await tryIt('1234567890', 'guide', { charge: 'rtd' })).code, 'phone', 'guides too');
  assert.equal((await tryIt('98201 34567')).type, 'welcome');
  assert.equal((await tryIt('+66 89 754 3120', 'visitor', { country: 'TH' })).type, 'welcome', 'a visitor from abroad');
  assert.equal(app.hub.get('naveed.main').countOnline(), 2);
  await app.stop();
});
