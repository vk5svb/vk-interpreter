// Fills the venue with pretend delegates so you can see and hear it working before real people arrive.
// They stand in different rooms and take turns speaking; in one exhibition domain a guide explains.
// Usage: node tools/sim.mjs <site address> [seconds] [space]
//   e.g. node tools/sim.mjs http://localhost:3000 120
import { WebSocket } from 'ws';
const [site = 'http://localhost:3000', seconds = '90', space = 'main'] = process.argv.slice(2);
const CAST = [
  // [room, name, country, language, lines, guide?]
  ['registration', 'Asha Verma', 'IN', 'hi', ['नमस्ते, आप सभी का स्वागत है।', 'पंजीकरण के बाद कृपया मुख्य सभा में पधारें।']],
  ['registration', 'Somchai Wong', 'TH', 'th', ['สวัสดีครับ ยินดีที่ได้รู้จักทุกท่าน', 'ห้องประชุมหลักอยู่ทางไหนครับ']],
  ['registration', 'Basavaraj Gowda', 'IN', 'kn', ['ಎಲ್ಲರಿಗೂ ನಮಸ್ಕಾರ.', 'ಬೆಂಗಳೂರಿಗೆ ಸ್ವಾಗತ.']],
  ['registration', 'Kenji Tanaka', 'JP', 'ja', ['皆さん、こんにちは。お招きいただきありがとうございます。']],
  ['registration', 'Amina Yusuf', 'KE', 'sw', ['Habari zenu, asanteni kwa kunikaribisha.']],
  ['registration', 'Carlos Lima', 'BR', 'pt', ['Bom dia a todos, é uma honra estar aqui.']],
  ['registration', 'Fatima Al-Sayed', 'EG', 'ar', ['السلام عليكم، شكرا لكم على الدعوة.']],
  ['domain-2', 'Meena Iyer', 'IN', 'ta', ['இந்தக் காட்சிக்கூடம் கிராம சபைகளில் நீதி எவ்வாறு வழங்கப்பட்டது என்பதைக் காட்டுகிறது.', 'ஒவ்வொரு தீர்ப்பும் சமூகத்தின் முன்னிலையில் வழங்கப்பட்டது.'], true],
  ['domain-2', 'Li Wei', 'CN', 'zh-CN', ['这个传统持续了多少年？']],
  ['domain-2', 'Nguyen Minh', 'VN', 'vi', ['Cảm ơn, phần giải thích rất rõ ràng.']],
  ['domain-2', 'Sunil Perera', 'LK', 'si', ['මෙය ඉතා රසවත් ය.']],
  ['main-sabha', 'Dmitri Orlov', 'RU', 'ru', ['Добрый день, благодарю за приглашение.']],
  ['main-sabha', 'Siti Rahma', 'ID', 'id', ['Selamat pagi, terima kasih atas undangannya.']],
  ['main-sabha', 'Bikash Thapa', 'NP', 'ne', ['नमस्कार, यहाँ आउन पाउँदा खुसी लागेको छ।']],
  ['rtd', 'Thandi Nkosi', 'ZA', 'zu', ['Sanibonani, ngiyabonga ngesimemo.']],
  ['rtd', 'Rahim Uddin', 'BD', 'bn', ['সবাইকে শুভেচ্ছা, আলোচনায় যোগ দিতে পেরে আনন্দিত।']],
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clients = CAST.map(([room, name, country, lang, lines, guide]) => {
  const ws = new WebSocket(site.replace(/^http/, 'ws') + `/ws?venue=&space=${space}`), c = { room, name, ws, lines, granted: null };
  ws.on('open', () => ws.send(JSON.stringify({ type: 'join', name, country, lang, guide: !!guide, zone: room })));
  ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.type === 'refused' || m.type === 'ended') { console.error(name, m.msg); process.exit(1); } if (m.type === 'floor' && m.event === 'granted' && c.granted) c.granted(); });
  ws.on('error', (e) => { console.error('Could not connect:', e.message); process.exit(1); });
  return c;
});
await sleep(1500);
console.log(`${clients.length} pretend delegates are in the venue. They take turns for ${seconds} s.`);
const end = Date.now() + seconds * 1000;
// each room runs its own conversation at the same time
await Promise.all([...new Set(CAST.map((c) => c[0]))].map(async (room, r) => {
  const here = clients.filter((c) => c.room === room); await sleep(r * 700);
  for (let turn = 0; Date.now() < end; turn++) {
    const c = here[turn % here.length], send = (o) => c.ws.send(JSON.stringify(o));
    const got = new Promise((res) => { c.granted = res; }); send({ type: 'floor', action: 'request' });
    await Promise.race([got, sleep(8000)]);
    for (const line of c.lines) {
      const words = line.split(' ');
      for (let k = 1; k <= words.length; k++) { send({ type: 'interim', text: words.slice(0, k).join(' ') }); await sleep(260); } // words appear as they are "spoken"
      send({ type: 'say', text: line, kind: 'voice' }); await sleep(2600);
    }
    send({ type: 'floor', action: 'release' }); await sleep(1500);
  }
}));
for (const c of clients) c.ws.close();
