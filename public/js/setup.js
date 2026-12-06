// Setup check: asks the server what works, runs live test translations, and explains each problem with its fix.
import { $, el, api } from './util.js';
import { Voice } from './speech.js';

const NAMES = { google: 'Google Cloud Translation', gemini: 'Google Gemini', sarvam: 'Sarvam', azure: 'Azure', mymemory: 'keyless test service', mock: 'test placeholders', none: 'none' };
const voice = new Voice();
let key = new URLSearchParams(location.search).get('host') || sessionStorage.getItem('si:host')?.replace(/^"|"$/g, '') || '';

async function run() {
  $('#status').hidden = false; $('#status').textContent = 'Running live test translations…'; $('#out').hidden = true;
  let r;
  try { r = await api('/api/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) }); }
  catch (err) { $('#status').textContent = err.status === 403 ? '' : `The check could not run: ${err.message}`; $('#key-form').hidden = err.status !== 403; if (err.status === 403 && key) $('#status').textContent = 'That host key was not accepted.'; return; }
  $('#key-form').hidden = true; $('#status').hidden = true; $('#out').hidden = false;
  const lang = (id) => (r.languages.find((l) => l.id === id) || { name: id }).name;
  const passed = r.tests.filter((t) => !t.error).length, voiced = r.voices.filter((v) => v.engine).length;
  const good = r.ok.translate && passed === r.tests.length;
  const v = $('#verdict'); v.className = 'verdict ' + (good && r.ok.voices ? 'good' : 'bad');
  v.textContent = r.engines.test ? 'Test mode is on: translations are placeholders, not real. Remove MOCK_TRANSLATE to use real engines.'
    : !r.ok.translate ? 'Translation is not working. People see only the original words.'
    : `Translation: ${passed} of ${r.tests.length} test pairs worked. ` + (r.ok.voices ? `Server voices: ready for ${voiced} of the ${r.voices.length} languages listed below.` : 'No server voices: people only hear languages their own device can speak.');
  $('#problems-box').hidden = !r.problems.length; $('#problems').textContent = '';
  for (const p of r.problems) $('#problems').append(el('div', { class: 'problem' }, el('b', {}, p.label), el('p', {}, p.fix), el('p', {}, el('code', {}, p.reason))));
  $('#tests').textContent = '';
  for (const t of r.tests) $('#tests').append(el('tr', {}, el('td', {}, lang(t.from)), el('td', {}, lang(t.to)), el('td', { dir: 'auto' }, t.text),
    t.error ? el('td', { class: 'bad' }, `Failed: ${t.error}`) : el('td', { dir: 'auto' }, t.out), el('td', { class: t.engine === 'mymemory' ? 'bad' : '' }, NAMES[t.engine] || t.engine || ''), el('td', {}, `${t.ms} ms`)));
  $('#voices').textContent = '';
  for (const x of r.voices) {
    const res = el('span', { class: 'small muted' });
    const btn = el('button', { class: 'btn tiny', onclick: async () => {
      btn.disabled = true; res.textContent = ' Playing…';
      try { const s = await api(`/api/sample/${encodeURIComponent(x.id)}`); const l = r.languages.find((q) => q.id === x.id); const how = await voice.test({ url: s.audio ? `/api/sample/${encodeURIComponent(x.id)}/audio` : null, text: s.text, locale: l.speech }); res.textContent = how === 'server' ? ' Played with the server voice.' : how === 'device' ? ' Played with this device\'s own voice.' : ' No voice for this language here: text only.'; }
      catch (err) { res.textContent = ` Failed: ${err.message}`; }
      btn.disabled = false;
    } }, '▶ Play');
    $('#voices').append(el('tr', {}, el('td', {}, x.name), el('td', { class: x.engine ? 'ok' : 'bad' }, x.engine ? `Yes (${x.engine})` : 'No'), el('td', {}, btn, res)));
  }
  const tr = r.engines.translate.map((e) => (NAMES[e.name] || e.name) + (e.model ? ` (${e.model})` : '')).join(', then ') || 'none';
  $('#engines').textContent = `Translation, in order of use: ${tr}. Voices: ${r.engines.voices.map((n) => n + ((r.engines.voiceModels || {})[n] ? ` (${r.engines.voiceModels[n]})` : '')).join(', ') || 'none on the server'}. Speech recognition: each person's browser${r.engines.serverStt ? ', with Google as a fallback for browsers that have none' : ''}. ${r.languages.length} languages are listed.`;
}
$('#key-form').addEventListener('submit', (e) => { e.preventDefault(); key = $('#key').value; run(); });
run();
