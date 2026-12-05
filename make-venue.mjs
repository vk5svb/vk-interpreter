// One-off helper: builds public/venues/naveed/venue.json from the dome-layout source file.
// Usage: node tools/make-venue.mjs /path/to/dome-layout/source/src/models/naveed.js
import fs from 'fs';
import vm from 'vm';
const src = fs.readFileSync(process.argv[2], 'utf8');
const body = src.slice(src.indexOf('export const AREAS = [') + 'export const AREAS = '.length, src.indexOf('];', src.indexOf('export const AREAS = [')) + 1);
const A = (name, sub, r, group, o = {}) => Object.assign({ name, sub, r, group }, o);
const AREAS = vm.runInNewContext(body, { A, R: 'room', E: 'exhibition', C: 'corridor' });
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// Rooms that work as conversation channels. seatRect keeps seats clear of the stage and doors.
const CHANNELS = {
  'Main Sabha Khand': { id: 'main-sabha', name: 'Main Sabha Khand', seatRect: [86, 27.5, 116.5, 48], focus: [117.5, 37.6], spacing: 2.0 },
  'RTD – Round Table Deliberation': { id: 'rtd', name: 'RTD – Round Table Deliberation' },
  'Multipurpose Room': { id: 'multipurpose', name: 'Multipurpose Room' },
  'Introduction Area': { id: 'introduction', name: 'Introduction Area' },
  'Dhruv Khel': { id: 'dhruv-khel', name: 'Dhruv Khel' },
  'Nyay Setu': { id: 'nyay-setu', name: 'Nyay Setu' },
  'Podcast Room 1': { id: 'podcast-1', name: 'Podcast Room 1' },
  'Podcast Room 2': { id: 'podcast-2', name: 'Podcast Room 2' },
  'VIP Lounge and dining': { id: 'vip-lounge', name: 'VIP Lounge' },
  'Media Byte Lounge': { id: 'media-byte', name: 'Media Byte Lounge' },
};
const venue = {
  id: 'naveed',
  name: 'Freedom Park dome, Bengaluru (VK 5.0, Naveed layout)',
  source: 'https://dome-layout.vercel.app/naveed/',
  model: 'naveed.glb',
  size: [155.15, 52.72],
  hideKinds: ['ground'],
  start: 'main-sabha',
  zones: [],
  areas: AREAS.filter((a) => a.group !== 'corridor' || a.c).map((a) => ({ name: a.label || a.name, rect: a.r, color: a.c || '#d9d6cf', group: a.group, light: !!a.light })),
};
for (const a of AREAS) {
  const c = CHANNELS[a.name]; if (!c) continue;
  venue.zones.push(Object.assign({ rect: a.r, color: a.c }, c));
}
fs.writeFileSync(new URL('../public/venues/naveed/venue.json', import.meta.url), JSON.stringify(venue, null, 1));
console.log('zones', venue.zones.length, 'areas', venue.areas.length);
