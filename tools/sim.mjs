// Fills the venue with pretend people so you can see and hear it working before real ones arrive:
// delegates chatting at Registration, a guide explaining in Domain 2 (who mutes the room, takes a
// question from a raised hand, then opens the room again), and a few visitors who only listen.
// Usage: node tools/sim.mjs <site address> [seconds] [pass] [space]
//   e.g. node tools/sim.mjs http://localhost:3000 120
import { WebSocket } from 'ws';
import { testPhone } from '../server/phone.js';
const [site = 'http://localhost:3000', seconds = '90', pass = 'Jai Jinendra', space = 'main'] = process.argv.slice(2);
const CAST = [
  // [room, name, country, language, lines, kind]
  ['registration', 'Asha Verma', 'IN', 'hi', ['नमस्ते, आप सभी का स्वागत है।', 'पंजीकरण के बाद कृपया मुख्य सभा में पधारें।']],
  ['registration', 'Somchai Wong', 'TH', 'th', ['สวัสดีครับ ยินดีที่ได้รู้จักทุกท่าน', 'ห้องประชุมหลักอยู่ทางไหนครับ']],
  ['registration', 'Basavaraj Gowda', 'IN', 'kn', ['ಎಲ್ಲರಿಗೂ ನಮಸ್ಕಾರ.', 'ಬೆಂಗಳೂರಿಗೆ ಸ್ವಾಗತ.']],
  ['registration', 'Kenji Tanaka', 'JP', 'ja', ['皆さん、こんにちは。お招きいただきありがとうございます。']],
  ['registration', 'Amina Yusuf', 'KE', 'sw', ['Habari zenu, asanteni kwa kunikaribisha.']],
  ['registration', 'Carlos Lima', 'BR', 'pt', ['Bom dia a todos, é uma honra estar aqui.']],
  ['registration', 'Olga Petrova', 'RU', 'ru', [], 'visitor'],
  ['domain-2', 'Meena Iyer', 'IN', 'ta', ['இந்தக் காட்சிக்கூடம் கிராம சபைகளில் நீதி எவ்வாறு வழங்கப்பட்டது என்பதைக் காட்டுகிறது.', 'ஒவ்வொரு தீர்ப்பும் சமூகத்தின் முன்னிலையில் வழங்கப்பட்டது.'], 'guide'],
  ['domain-2', 'Li Wei', 'CN', 'zh-CN', ['这个传统持续了多少年？']],
  ['domain-2', 'Nguyen Minh', 'VN', 'vi', ['Cảm ơn, phần giải thích rất rõ ràng.']],
  ['domain-2', 'Sunil Perera', 'LK', 'si', [], 'visitor'],
  ['domain-2', 'Fatima Al-Sayed', 'EG', 'ar', [], 'visitor'],
  ['main-sabha', 'Dmitri Orlov', 'RU', 'ru', ['Добрый день, благодарю за приглашение.']],
  ['main-sabha', 'Siti Rahma', 'ID', 'id', ['Selamat pagi, terima kasih atas undangannya.']],
  ['rtd', 'Thandi Nkosi', 'ZA', 'zu', ['Sanibonani, ngiyabonga ngesimemo.']],
  ['rtd', 'Rahim Uddin', 'BD', 'bn', ['সবাইকে শুভেচ্ছা, আলোচনায় যোগ দিতে পেরে আনন্দিত।']],
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clients = CAST.map(([room, name, country, lang, lines, kind = 'delegate'], i) => {
  const ws = new WebSocket(site.replace(/^http/, 'ws') + `/ws?venue=&space=${space}`), c = { room, name, kind, ws, lines, granted: null, id: null, send: (o) => ws.send(JSON.stringify(o)) };
  ws.on('open', () => c.send({ type: 'join', role: kind, pass: kind === 'visitor' ? undefined : pass, name, country, lang, zone: room, charge: kind === 'guide' ? room : undefined, device: `sim-${i}`, phone: testPhone(50000 + i), avatar: i % 4 === 3 ? ['#2f6fd0', '#c2408f', '#1f8a54'][i % 3] : 'flag' }));
  ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.type === 'welcome') c.id = m.you.id; if (m.type === 'refused' || m.type === 'ended') { console.error(name, m.msg); process.exit(1); } if (m.type === 'floor' && m.event === 'granted' && c.granted) c.granted(); });
  ws.on('error', (e) => { console.error('Could not connect:', e.message); process.exit(1); });
  return c;
});
await sleep(1500);
console.log(`${clients.length} pretend people are in the venue (guide, delegates and visitors). They carry on for ${seconds} s.`);
const end = Date.now() + seconds * 1000;
async function speak(c, lines = c.lines) {
  const got = new Promise((res) => { c.granted = res; }); c.send({ type: 'floor', action: 'request' });
  await Promise.race([got, sleep(8000)]);
  for (const line of lines) {
    const words = line.split(' ');
    for (let k = 1; k <= words.length; k++) { c.send({ type: 'interim', text: words.slice(0, k).join(' ') }); await sleep(260); } // words appear as they are "spoken"
    c.send({ type: 'say', text: line, kind: 'voice' }); await sleep(2600);
  }
  c.send({ type: 'floor', action: 'release' }); await sleep(1500);
}
await Promise.all([...new Set(CAST.map((c) => c[0]))].map(async (room, r) => {
  const here = clients.filter((c) => c.room === room && c.kind !== 'visitor'), guide = here.find((c) => c.kind === 'guide'); await sleep(r * 700);
  if (!here.length) return;
  for (let turn = 0; Date.now() < end; turn++) {
    if (guide) { // the guided room: mute, explain, take one question from a raised hand, open the room again
      const asker = here.filter((c) => c !== guide)[turn % (here.length - 1)];
      guide.send({ type: 'guide', action: 'mute-all', on: true }); await speak(guide);
      asker.send({ type: 'hand', up: true }); await sleep(5000);
      guide.send({ type: 'guide', action: 'allow', target: asker.id }); await sleep(800); await speak(asker);
      guide.send({ type: 'guide', action: 'mute', target: asker.id }); await sleep(2500);
      guide.send({ type: 'guide', action: 'mute-all', on: false }); await sleep(4000);
    } else await speak(here[turn % here.length]);
  }
}));
for (const c of clients) c.ws.close();
