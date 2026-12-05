// Fills a session with pretend delegates so you can see and hear the room working before real people join.
// Usage: node tools/sim.mjs <site address> <session code> [seconds]
//   e.g. node tools/sim.mjs http://localhost:3000 K7M2Q 120
import { WebSocket } from 'ws';
const [site = 'http://localhost:3000', code, seconds = '90'] = process.argv.slice(2);
if (!code) { console.error('Usage: node tools/sim.mjs <site address> <session code> [seconds]'); process.exit(1); }
const CAST = [
  ['Asha Verma', 'IN', 'hi', ['नमस्ते, आप सभी का स्वागत है।', 'आज हम न्याय और शासन पर चर्चा करेंगे।', 'कृपया अपने विचार साझा करें।']],
  ['Basavaraj Gowda', 'IN', 'kn', ['ಎಲ್ಲರಿಗೂ ನಮಸ್ಕಾರ.', 'ಬೆಂಗಳೂರಿಗೆ ಸ್ವಾಗತ.']],
  ['Meena Iyer', 'IN', 'ta', ['வணக்கம், இந்த வாய்ப்புக்கு நன்றி.']],
  ['Kenji Tanaka', 'JP', 'ja', ['皆さん、こんにちは。お招きいただきありがとうございます。']],
  ['Li Wei', 'CN', 'zh-CN', ['大家好，很高兴参加这次会议。']],
  ['Siti Rahma', 'ID', 'id', ['Selamat pagi, terima kasih atas undangannya.']],
  ['Nguyen Minh', 'VN', 'vi', ['Xin chào, tôi rất vui được tham dự.']],
  ['Amina Yusuf', 'KE', 'sw', ['Habari zenu, asanteni kwa kunikaribisha.']],
  ['Carlos Lima', 'BR', 'pt', ['Bom dia a todos, é uma honra estar aqui.']],
  ['Fatima Al-Sayed', 'EG', 'ar', ['السلام عليكم، شكرا لكم على الدعوة.']],
  ['Dmitri Orlov', 'RU', 'ru', ['Добрый день, благодарю за приглашение.']],
  ['Sunil Perera', 'LK', 'si', ['ආයුබෝවන්, ඔබ සැමට ස්තුතියි.']],
  ['Bikash Thapa', 'NP', 'ne', ['नमस्कार, यहाँ आउन पाउँदा खुसी लागेको छ।']],
  ['Thandi Nkosi', 'ZA', 'zu', ['Sanibonani, ngiyabonga ngesimemo.']],
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clients = CAST.map(([name, country, lang, lines], i) => {
  const ws = new WebSocket(site.replace(/^http/, 'ws') + `/ws?code=${code}`);
  const c = { name, ws, lines, granted: null };
  ws.on('open', () => ws.send(JSON.stringify({ type: 'join', name, country, speak: lang, listen: lang, voice: false, zone: i % 5 === 4 ? 'rtd' : undefined })));
  ws.on('message', (d) => { const m = JSON.parse(d.toString()); if (m.type === 'refused' || m.type === 'ended') { console.error(name, m.msg); process.exit(1); } if (m.type === 'floor' && m.event === 'granted' && c.granted) c.granted(); });
  ws.on('error', (e) => { console.error('Could not connect:', e.message); process.exit(1); });
  return c;
});
await sleep(1500);
console.log(`${clients.length} pretend delegates joined session ${code}. They take turns for ${seconds} s.`);
const end = Date.now() + seconds * 1000;
for (let turn = 0; Date.now() < end; turn++) {
  const c = clients[turn % clients.length], send = (o) => c.ws.send(JSON.stringify(o));
  const got = new Promise((r) => { c.granted = r; }); send({ type: 'floor', action: 'request' });
  await Promise.race([got, sleep(8000)]);
  for (const line of c.lines) {
    const words = line.split(' ');
    for (let k = 1; k <= words.length; k++) { send({ type: 'interim', text: words.slice(0, k).join(' ') }); await sleep(260); } // words appear as they are "spoken"
    send({ type: 'say', text: line, kind: 'voice' }); await sleep(2600);
  }
  send({ type: 'floor', action: 'release' }); await sleep(1200);
}
for (const c of clients) c.ws.close();
