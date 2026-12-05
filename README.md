# Sabha Interpreter

A live interpretation room on a 3D venue map. A delegate speaks Hindi, the next one hears Kannada,
a third reads Japanese, and each reply comes back the same way. Built for multilateral meetings
where people from many countries and states share one room.

![A session in the Main Sabha, seen by a Kannada listener (test mode)](docs/screenshot.png)

The first venue is the Freedom Park dome, Bengaluru (VK 5.0, Naveed layout), taken from
[dome-layout](https://dome-layout.vercel.app/naveed/). Other venues can be added as a folder.

## What it does

- **Speak or type in your language.** Every other person gets it in the language they chose, as text and as voice.
- **Translation runs once per language in the room**, not once per person. Fifty people in eight languages cost eight translations per phrase.
- **One speaker at a time** in each room, like an interpreter booth. Open floor (first to ask, then a queue) or moderated (the chair gives the floor).
- **The map is the room.** Every delegate has a seat coloured by language. The speaker's seat pulses and their words appear above it. Each hall on the map is its own conversation; click a hall to walk there.
- **Originals stay visible** under each translation, and the moderator can download the full record (CSV) to check any line.
- **About 100 languages** listed, with a focus on India, South Asia, South-East and East Asia, Africa and the wider Global South. With a Google key, every other language Google translates is added to the list automatically (captions only).

## Run it on your computer

Needs Node.js 20.12 or newer.

```
npm install
npm run dev        # test mode: fake translations like "[kn] text", no keys needed
```

Open http://localhost:3000, create a session, and open the delegate link in a second window.
To fill the session with pretend delegates who take turns speaking:

```
node tools/sim.mjs http://localhost:3000 YOURCODE 120
```

For real translations, copy `.env.example` to `.env`, add a key, and run `npm start`.

## Engines and keys

Keys are read from environment variables only. With no key at all the app still starts and uses
a small keyless service (MyMemory) so you can try it; that one is for first tests only.

| Engine | Used for | Variable |
|---|---|---|
| Google Cloud | translation, voices, fallback speech recognition | `GOOGLE_API_KEY` |
| Sarvam AI | direct translation between Indian languages | `SARVAM_API_KEY` |
| Azure Translator | translation, second opinion or fallback | `AZURE_TRANSLATOR_KEY`, `AZURE_TRANSLATOR_REGION` |
| Azure Speech | voices for languages Google has none for | `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` |

**Google key:** in Google Cloud Console create a project, enable *Cloud Translation API*,
*Cloud Text-to-Speech API* and *Cloud Speech-to-Text API*, then create an API key under
Credentials and restrict it to those three APIs. Google needs billing switched on even for the free allowance.

For each language pair the engines are tried in the order `TRANSLATE_ORDER`
(default `sarvam,google,azure,mymemory`), skipping any that do not support the pair. If one fails,
the next is used. At start-up the server reads each engine's own language and voice lists, so the
language picker only promises what the engines can do.

**How speech works**

- *Speech to text* happens in the delegate's browser (Chrome, Edge, Safari), which is free and gives live partial words. Browsers without it (Firefox) record short clips and send them to Google, if a Google key is set.
- *Translation* happens on the server.
- *Text to speech* uses a server voice when one exists for the language (Google, then Azure), made once per phrase per language. Otherwise the device's own voice is used; if it has none, the delegate gets captions only.

## Put it online (Render)

The app needs a host that keeps a live connection open, so it runs as one small Node service.
Vercel's serverless hosting cannot do that.

1. Put this folder in a new GitHub repository.
2. On render.com choose **New > Blueprint** and pick the repository (it reads `render.yaml`), or **New > Web Service** with build command `npm install` and start command `npm start`.
3. Enter the keys as environment variables. Set `ADMIN_KEY` so only you can create sessions.
4. Open the address Render gives you. The microphone needs https, which Render provides.

Sessions are kept in memory. A free instance sleeps when idle and forgets open sessions when it
restarts, so use an always-on instance for a real event.

## Using it at an event

1. On the start page, create a session. You get a **delegate link** (share it, or show it as a QR code) and a private **moderator link**.
2. Delegates open the link, enter name and country, choose the language they speak and the one they want to hear, and plug in earphones.
3. To speak, tap **Speak**. When you get the floor the button turns red; speak in short sentences and pause between them. Tap again to stop.
4. The moderator tab has: who may speak, who may join, the waiting list, personal invite links (one person, one use), the record download, and End session.

Tips: earphones for everyone (open speakers will be picked up by the next microphone); short
sentences translate better and arrive sooner; for names and titles, check the original line shown under the translation.

## Add another venue

Create `public/venues/<id>/venue.json` and, optionally, a `.glb` model in the same folder:

```json
{
  "name": "My hall",
  "model": "hall.glb",
  "size": [60, 30],
  "start": "plenary",
  "zones": [
    { "id": "plenary", "name": "Plenary", "rect": [0, 0, 40, 30], "focus": [38, 15] },
    { "id": "side-room", "name": "Side room", "rect": [42, 0, 60, 14] }
  ]
}
```

Coordinates are metres on the floor: `rect` is `[x0, z0, x1, z1]`. Each zone is a conversation.
`seatRect` limits where seats go, `focus` is the point seats fill from (the stage), `spacing` is the
gap between seats. Without a model the zones are drawn as coloured floors. Set `DEFAULT_VENUE=<id>`
or choose the venue when creating a session. `tools/make-venue.mjs` shows how the Naveed venue
file was generated from the dome-layout source.

## Limits and safety

- Up to `MAX_PEOPLE` (60) per session, `MAX_TEXT` (600) characters per phrase, and `ROOM_CHAR_BUDGET` (400,000) translated characters per session; past the budget, people see originals.
- This is AI interpretation. It can mistranslate, especially names, numbers and legal terms. The page says so, shows the original with every line, and the record keeps both.
- Nothing is stored on disk. The record lives in memory until the session ends or the server restarts; download it before ending.

## Tests

```
npm test
```

Covers the per-language fan-out, separate rooms, the floor, moderation, invites, reconnecting,
engine failure, the request format of every engine (against a recorded stand-in, not the live services),
routing, and the language list.

## Layout of the code

```
server/index.js        web server, REST, live connection
server/rooms.js        sessions, seats, the floor, fan-out
server/translate.js    engine choice, cache, fallback
server/speech.js       server voices and fallback recognition
server/providers/      one small file per engine
server/languages.js    the language list
public/                the pages (no build step)
public/venues/naveed/  the 3D layout and its rooms
```

three.js r128 is included under the MIT licence (`public/vendor/THREE-LICENSE.txt`).
