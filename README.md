# Sabha Interpreter

The venue as one live, multilingual room. A delegate opens the link, gives their name, country and
language, and walks into the venue map. In whatever room they stand, they read and hear everyone
else in their own language, and everyone else reads and hears them in theirs.

A Thai delegate who meets six people speaking six different languages follows all six in Thai.
When the Thai delegate answers, each of the six gets it in their own language.

![A visitor in an exhibition domain, reading a guide and other visitors in Kannada (test mode)](docs/screenshot.png)

The first venue is the Freedom Park dome, Bengaluru (VK 5.0, Naveed layout), taken from
[dome-layout](https://dome-layout.vercel.app/naveed/). Other venues can be added as a folder.

## How it works for a delegate

1. **Welcome.** Name, country, language. That is all. Everyone in the venue can see these three things.
2. **You arrive at Registration**, as a figure on the map with a name tag. The panel shows who else is in the room.
3. **Tap Speak** and talk in your own language, or type. One person speaks at a time in a room; if someone else is speaking you wait your turn automatically.
4. **Walk anywhere.** Tap a room on the map, or "Change room". Every room is open. You then hear that room, and can talk to whoever is there. Tapping a person shows their card, with a button to walk to the room they are in.
5. **In the exhibition, each of the seven domains explains itself.** A written explanation appears in the visitor's language, with a Listen button. When a guide speaks there, visitors follow in their own language.

There are no session codes and no moderator.

## Run it on your computer

Needs Node.js 20.12 or newer.

```
npm install
npm run dev        # test mode: fake translations like "[kn] text", no keys needed
```

Open http://localhost:3000 in two windows with two different languages. To fill the venue with
pretend delegates in several rooms, including a guide in Domain 2:

```
node tools/sim.mjs http://localhost:3000 120
```

For real translations, copy `.env.example` to `.env`, add a key, and run `npm start`.

## First thing after deploying: open `/setup.html`

The setup check runs live test translations and tells you, in plain words, what is working and
what to fix. If people cannot see translations or cannot hear, the reason is listed there.

## Engines and keys

Keys are read from environment variables only.

| Variable | What it gives | Notes |
|---|---|---|
| `GEMINI_API_KEY` | Translation for every language pair, one request per phrase for all languages in the room | Simplest to get: a key from Google AI Studio |
| `GOOGLE_API_KEY` | Google Cloud Translation, voices (Text-to-Speech), fallback speech recognition | Each of the three APIs must be **enabled** for the key's project in Google Cloud Console, with billing on |
| `SARVAM_API_KEY` | Direct translation between Indian languages, and Indian-language voices | |
| `AZURE_TRANSLATOR_KEY`, `AZURE_TRANSLATOR_REGION` | Translation, as a further fallback | |
| `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` | Voices for languages the others lack | |

- If only `GOOGLE_API_KEY` is set, it is tried both as a Cloud key and as a Gemini key, so either kind works for translation.
- Engines are tried in the order `TRANSLATE_ORDER` (default `sarvam,google,gemini,azure,mymemory`), skipping any that cannot do the pair; if one fails the next is used.
- With no working key the server falls back to a small keyless service (MyMemory). It has a tiny daily allowance and weak quality: fine to see the screens, not to judge the product.

**How speech works**

- *Speech to text* happens in the delegate's browser (Chrome, Edge, Safari), free, with live partial words. Browsers without it record short clips for Google to recognise, if `GOOGLE_API_KEY` has Speech-to-Text enabled.
- *Translation* happens on the server, once per language present in the room.
- *Text to speech* uses a server voice when one exists for the language (Google, then Sarvam, then Azure), made once per phrase per language. Otherwise the device's own voice is used. If the device has none for that language, the delegate reads but does not hear, and the app says so. The Test sound button on the welcome screen checks this before entering.

## Put it online (Render)

The app keeps a live connection open, so it runs as one small Node service (Vercel's serverless hosting cannot do that).

1. Put this folder in a GitHub repository.
2. On render.com: **New > Blueprint** and pick the repository (it reads `render.yaml`), or **New > Web Service** with build `npm install` and start `npm start`.
3. Enter the keys as environment variables. Set `HOST_KEY` to a password of your choice.
4. Open `/setup.html` on your address and check everything is green.

A free instance sleeps when idle and forgets the conversation when it restarts; use an always-on instance for a real event.

## For organisers

- **Host tools.** Open the app as `https://your-address/?host=YOUR_HOST_KEY`. A host can tap any person to end their turn, mute or remove them, can write the explanation of a room, and can download the full record (CSV, originals plus every translation) from their own card.
- **Explanations of the seven domains.** Put the text in `public/venues/naveed/venue.json`: each room has `name`, `about` (the text) and `aboutLang` (the language it is written in, for example `"en"` or `"hi"`). Rename "Domain 1" to the real name there too. A host can also write a text in the app, but that is kept only until the server restarts.
- **QR codes at the doors.** `https://your-address/?room=domain-3` drops the visitor straight into that room. Room ids are in `venue.json`.
- **A separate copy of the venue** for a rehearsal or a second event: `https://your-address/?space=rehearsal`. People in it do not see or hear the main venue.
- **Earphones for everyone** in the hall, or the next microphone picks up the translated voice.

## Add another venue

Create `public/venues/<id>/venue.json` and, optionally, a `.glb` model in the same folder:

```json
{
  "name": "My hall",
  "model": "hall.glb",
  "size": [60, 30],
  "start": "lobby",
  "groups": ["Halls", "Exhibition"],
  "zones": [
    { "id": "lobby", "name": "Lobby", "group": "Halls", "rect": [0, 0, 20, 30] },
    { "id": "stand-1", "name": "Stand 1", "group": "Exhibition", "kind": "exhibit", "rect": [22, 0, 40, 14],
      "about": "What this stand shows.", "aboutLang": "en" }
  ]
}
```

Coordinates are metres on the floor: `rect` is `[x0, z0, x1, z1]`. `seatRect` limits where people
stand, `focus` is the point they gather around, `spacing` the gap between them. Without a model
the rooms are drawn as coloured floors. Open it with `?venue=<id>` or set `DEFAULT_VENUE`.

## Limits and safety

- `MAX_PEOPLE` (300) in the venue at once, `MAX_TEXT` (600) characters per phrase, `DAILY_CHAR_BUDGET` (1,000,000) translated characters a day; past that, people see originals.
- This is AI interpretation. It can mistranslate, especially names, numbers and legal terms. The original words are shown under every translation and kept in the record.
- Nothing is stored on disk. The record lives in memory until the server restarts.

## Tests

```
npm test
```

25 tests: the Thai-delegate case, per-language fan-out, walking between rooms, domain explanations
and guides, turn-taking, host tools, reconnecting, engine failure, the request format of every
engine (against a recorded stand-in, not the live services), and the setup check.

## Layout of the code

```
server/index.js        web server, REST, live connection, setup check
server/rooms.js        the venue space: people, rooms, turns, fan-out, explanations
server/translate.js    engine choice, batching, cache, fallback
server/speech.js       server voices and fallback recognition
server/providers/      one small file per engine
server/languages.js    the language list (about 100, plus whatever Google adds)
public/index.html      the app          public/setup.html   the setup check
public/venues/naveed/  the 3D layout and its rooms
```

three.js r128 is included under the MIT licence (`public/vendor/THREE-LICENSE.txt`).
