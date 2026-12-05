// One-off helper: builds public/venues/naveed/venue.json from the dome-layout source file.
// Usage: node tools/make-venue.mjs /path/to/dome-layout/source/src/models/naveed.js
// Names and "about" texts of rooms are kept if venue.json already has them, so edits there are not lost.
import fs from 'fs';
import vm from 'vm';
const src = fs.readFileSync(process.argv[2], 'utf8');
const body = src.slice(src.indexOf('export const AREAS = [') + 'export const AREAS = '.length, src.indexOf('];', src.indexOf('export const AREAS = [')) + 1);
const A = (name, sub, r, group, o = {}) => Object.assign({ name, sub, r, group }, o);
const AREAS = vm.runInNewContext(body, { A, R: 'room', E: 'exhibition', C: 'corridor' });
const out = new URL('../public/venues/naveed/venue.json', import.meta.url);
const old = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : { zones: [] };
const kept = (id, key, fallback) => { const z = (old.zones || []).find((q) => q.id === id); return z && z[key] != null ? z[key] : fallback; };

// Every place a delegate can walk into. group = heading in the list of rooms.
// seatRect = where people stand or sit (clear of stages and exhibits); focus = the point they gather around.
const HALLS = 'Halls and meeting rooms', EXPO = 'Exhibition', MORE = 'Other rooms';
const PLACES = [
  ['Registration Area', { id: 'registration', name: 'Registration', group: HALLS }],
  ['Main Sabha Khand', { id: 'main-sabha', name: 'Main Sabha Khand', group: HALLS, seatRect: [86, 27.5, 116.5, 48], focus: [117.5, 37.6] }],
  ['RTD – Round Table Deliberation', { id: 'rtd', name: 'Round Table (RTD)', group: HALLS }],
  ['Multipurpose Room', { id: 'multipurpose', name: 'Multipurpose Room', group: HALLS }],
  // the seven exhibition domains: visitors stand in the passage in front of each showcase
  ['Showcase 1', { id: 'domain-1', name: 'Domain 1', sub: 'Showcase 1', group: EXPO, kind: 'exhibit', seatRect: [44, 31, 53.4, 34.6], focus: [47.7, 30.6] }],
  ['Showcase 2', { id: 'domain-2', name: 'Domain 2', sub: 'Showcase 2', group: EXPO, kind: 'exhibit', seatRect: [55.8, 31, 67.2, 34.6], focus: [61.5, 30.6] }],
  ['Showcase 3', { id: 'domain-3', name: 'Domain 3', sub: 'Showcase 3', group: EXPO, kind: 'exhibit', seatRect: [55.8, 38, 67.2, 41.9], focus: [61.5, 42.4] }],
  ['Showcase 4', { id: 'domain-4', name: 'Domain 4', sub: 'Showcase 4', group: EXPO, kind: 'exhibit', seatRect: [44, 38, 52, 41.7], focus: [46.3, 42.2] }],
  ['Showcase 5', { id: 'domain-5', name: 'Domain 5', sub: 'Showcase 5', group: EXPO, kind: 'exhibit', seatRect: [19.5, 37.8, 28.8, 41.5], focus: [25, 41.9] }],
  ['Showcase 6', { id: 'domain-6', name: 'Domain 6', sub: 'Showcase 6', group: EXPO, kind: 'exhibit', seatRect: [16.5, 31.2, 18.7, 40.6], focus: [16.2, 35.85] }],
  ['Showcase 7', { id: 'domain-7', name: 'Domain 7', sub: 'Showcase 7', group: EXPO, kind: 'exhibit', seatRect: [19.5, 30.6, 28.8, 34.2], focus: [25, 30.2] }],
  ['Central Vistara and Bridge', { id: 'central-vistara', name: 'Central Vistara', group: EXPO, rect: [29.6, 30.4, 43, 41.5], seatRect: [31.2, 33, 41.4, 40.4] }],
  ['Introduction Area', { id: 'introduction', name: 'Introduction Area', group: MORE }],
  ['Dhruv Khel', { id: 'dhruv-khel', name: 'Dhruv Khel', group: MORE }],
  ['Nyay Setu', { id: 'nyay-setu', name: 'Nyay Setu', group: MORE }],
  ['Podcast Room 1', { id: 'podcast-1', name: 'Podcast Room 1', group: MORE }],
  ['Podcast Room 2', { id: 'podcast-2', name: 'Podcast Room 2', group: MORE }],
  ['VIP Lounge and dining', { id: 'vip-lounge', name: 'VIP Lounge', group: MORE }],
  ['Media Byte Lounge', { id: 'media-byte', name: 'Media Byte Lounge', group: MORE }],
];
const venue = {
  id: 'naveed',
  name: 'Freedom Park dome, Bengaluru (VK 5.0)',
  source: 'https://dome-layout.vercel.app/naveed/',
  model: 'naveed.glb',
  size: [155.15, 52.72],
  hideKinds: ['ground'],
  start: 'registration',
  groups: [HALLS, EXPO, MORE],
  zones: [],
  tour: old.tour, // the visitor route drawn as arrows on the floor (taken from the guided tour of the layout); kept as it is
  areas: AREAS.filter((a) => a.group !== 'corridor' || a.c).map((a) => ({ name: a.label || a.name, rect: a.r, color: a.c || '#d9d6cf', group: a.group })),
};
for (const [source, z] of PLACES) {
  const a = AREAS.find((q) => q.name === source); if (!a) throw new Error('not in the layout: ' + source);
  let rect = z.rect || a.r;
  if (z.kind === 'exhibit') rect = [Math.min(a.r[0], z.seatRect[0]), Math.min(a.r[1], z.seatRect[1]), Math.max(a.r[2], z.seatRect[2]), Math.max(a.r[3], z.seatRect[3])].map((n) => +n.toFixed(2)); // showcase plus its viewing passage
  // "about" is the written explanation visitors get in their own language; "aboutLang" is the language it is written in
  venue.zones.push({ ...z, name: kept(z.id, 'name', z.name), rect, color: a.c, about: kept(z.id, 'about', ''), aboutLang: kept(z.id, 'aboutLang', 'en') });
}
// rooms are listed, and numbered, in the order visitors walk them: the guided tour of the layout
const ROUTE = ['registration', 'introduction', 'domain-1', 'domain-2', 'domain-3', 'domain-4', 'domain-5', 'domain-6', 'domain-7', 'central-vistara', 'dhruv-khel', 'nyay-setu', 'multipurpose', 'podcast-1', 'podcast-2', 'rtd', 'vip-lounge', 'main-sabha', 'media-byte'];
venue.zones.sort((a, b) => (ROUTE.indexOf(a.id) + 1 || 99) - (ROUTE.indexOf(b.id) + 1 || 99));
fs.writeFileSync(out, JSON.stringify(venue, null, 1));
console.log('zones', venue.zones.length, 'areas', venue.areas.length);
