// Start page: join with a code, or create a session and get the delegate and moderator links.
import { $, $$, el, api, copy } from './util.js';

const cfg = await api('/api/config').catch(() => null);
if (cfg) {
  $('#app-name').textContent = cfg.app; document.title = cfg.app;
  $('#f-admin').hidden = !cfg.needsAdminKey; $('#admin').required = cfg.needsAdminKey;
  if (cfg.venues.length > 1) { $('#f-venue').hidden = false; $('#venue').append(...cfg.venues.map((v) => el('option', { value: v.id }, v.name))); }
  const names = { google: 'Google', azure: 'Azure', sarvam: 'Sarvam', mymemory: 'free test engine', mock: 'test placeholders' };
  const tr = cfg.engines.translate.map((e) => names[e.name] || e.name), voiced = cfg.languages.filter((l) => l.voice).length;
  $('#engines').textContent = `${cfg.languages.length} languages. Translation: ${tr.join(', ') || 'not set up'}. `
    + (voiced ? `Server voices for ${voiced} languages; other languages use the device's own voice or captions.` : 'Voices: the device\'s own voice where it has one, otherwise captions.');
} else $('#engines').textContent = 'The server is not reachable right now.';

$('#join-form').addEventListener('submit', async (e) => {
  e.preventDefault(); const code = $('#code').value.trim().toUpperCase(); $('#join-err').textContent = '';
  try { await api(`/api/rooms/${encodeURIComponent(code)}`); location.href = `/room.html?code=${encodeURIComponent(code)}`; }
  catch (err) { $('#join-err').textContent = err.message; }
});

$('#create-form').addEventListener('submit', async (e) => {
  e.preventDefault(); $('#create-err').textContent = '';
  try {
    const r = await api('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: $('#name').value, mode: $('#mode').value, venue: $('#venue').value || undefined, adminKey: $('#admin').value || undefined }) });
    const join = `${location.origin}/r/${r.code}`, mod = `${location.origin}/room.html?code=${r.code}&k=${r.modKey}`;
    $('#c-name').textContent = r.name; $('#c-code').textContent = r.code; $('#c-join').value = join; $('#c-mod').value = mod; $('#c-open').href = mod;
    $('#create-form').hidden = true; $('#created').hidden = false;
  } catch (err) { $('#create-err').textContent = err.message; }
});
for (const b of $$('[data-copy]')) b.addEventListener('click', () => copy($('#' + b.dataset.copy).value));
