# Sabha Interpreter

The venue as one live, multilingual room. A delegate opens the link, gives their name, country and
language, and walks into the venue map. In whatever room they stand, they read and hear everyone
else in their own language, and everyone else reads and hears them in theirs.

A Thai delegate who meets six people speaking six different languages follows all six in Thai.
When the Thai delegate answers, each of the six gets it in their own language.

![A guide's view of their room: the room is muted and a delegate has raised a hand (test mode)](docs/screenshot.png)

The first venue is the Freedom Park dome, Bengaluru (VK 5.0, Naveed layout), taken from
[dome-layout](https://dome-layout.vercel.app/naveed/). Other venues can be added as a folder.

## Three kinds of people

| | Enters with | Can do |
|---|---|---|
| **Visitor** | nothing | Listens and reads in their own language, walks to any room. Cannot speak or type. 3 free entries a day; after that a guide lets them in each time. |
| **Delegate** | the delegate pass | Everything a visitor can, plus speaks and types. If the room's guide has muted the room, raises a hand instead. |
| **Guide** | the guide pass | Everything a delegate can. Takes charge of one room. There: always speaks first (taking over from a delegate who is talking), mutes or unmutes the whole room, sees raised hands, allows one delegate to speak and mutes them again, writes the room's explanation. Any guide can let a waiting visitor back in. |

Both passes are **Jai Jinendra** to begin with. Capitals and extra spaces do not matter. Change them
with `DELEGATE_PASS` and `GUIDE_PASS` on the host; no code change needed. The default is written in
this public repository, so set your own before a real event.

## How it works

1. **Welcome.** Visitor, Delegate or Guide; name, country, language; a figure for the map (your flag, or a colour). Everyone in the venue can see your name, country, language and kind.
2. **You arrive** as a figure on the map with a name tag (a guide arrives in the room they chose to look after). The panel shows who else is in the room.
3. **Delegates and guides tap Speak** and talk in their own language, or type. One person speaks at a time in a room; others wait their turn automatically. **The microphone stays on until the speaker taps Stop**: pauses, the browser's own speech-recognition cut-offs and a dropped connection do not turn it off (what is said during a short connection gap is sent once it is back). It ends without the speaker only when a guide takes over, mutes or ends the turn, when the speaker's connection is gone for more than 20 seconds, or when others are waiting and nothing at all was heard for `FLOOR_IDLE_MS` (2 minutes; `0` = never).
4. **Walk anywhere.** Tap a room on the map, or "Change room". Every room is open. Tapping a person shows their card, with a button to walk to the room they are in.
5. **When a guide explains**, they can tap **Mute everyone** so nobody interrupts. A delegate with a question taps **Raise hand**: the hand shows on their name for everyone. The guide taps **Allow to speak**, and **Mute again** afterwards, or **Let everyone speak** to open the room.
6. **In the exhibition, each of the seven domains explains itself.** A written explanation appears in the visitor's language, with a Listen button.
7. **Leave** is a button at the top of the panel.

A muted room opens by itself if its guide leaves the venue, so it can never stay locked.

## Run it on your computer

Needs Node.js 20.12 or newer.

```
npm install
npm run dev        # test mode: fake translations like "[kn] text", no keys needed
```

Open http://localhost:3000 in two windows with two different languages. To fill the venue with
pretend people in several rooms (a guide who mutes Domain 2 and takes a raised hand, delegates, visitors):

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
| `GEMINI_API_KEY` | Translation for every language pair (one request per phrase for all languages in the room), and voices in many languages | Simplest to get: a key from Google AI Studio. Its voices are slower than a dedicated voice service and tightly limited on free keys, so they are used last |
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
- *Text to speech* uses a server voice when one exists for the language (Google Cloud, then Sarvam, then Azure, then Gemini), made once per phrase per language. Otherwise the device's own voice is used. If the device has none for that language, the delegate reads but does not hear, and the app says so. The Test sound button on the welcome screen checks this before entering.

## Put it online (Render)

The app keeps a live connection open, so it runs as one small Node service (Vercel's serverless hosting cannot do that).

1. Put this folder in a GitHub repository.
2. On render.com: **New > Blueprint** and pick the repository (it reads `render.yaml`), or **New > Web Service** with build `npm install` and start `npm start`.
3. Enter the keys as environment variables. Set `HOST_KEY` to a password of your choice.
4. Open `/setup.html` on your address and check everything is green.

A free instance sleeps after 15 minutes with nobody connected, can restart at any time, and loses its files each time, so the saved record and guide actions do not survive there. For a real event use a paid instance with a **persistent disk**: in Render, open the service > **Disks** > add a disk with mount path `/var/data`, then set the environment variable `DATA_DIR=/var/data`. (`render.yaml` has these lines ready, commented out.)

## For organisers

- **Organiser link.** Open the app as `https://your-address/?host=YOUR_HOST_KEY`. An organiser has a guide's controls in every room, can remove a person, and can download the full record (CSV, originals plus every translation) from their own card.
- **Visitor entries** are counted per browser, per day (`VISITOR_FREE_ENTRIES`, default 3), and the count survives a server restart. **Known limit:** there are no accounts, so someone who clears their browser data starts again. Treat it as a courtesy limit, not a lock. (A real lock needs one signed QR pass per visitor, handed out at registration.)
- **Explanations of the seven domains.** Put the text in `public/venues/naveed/venue.json`: each room has `name`, `about` (the text) and `aboutLang` (the language it is written in, for example `"en"` or `"hi"`). Rename "Domain 1" to the real name there too. The room's guide can also write a text in the app, but that is kept only until the server restarts.
- **QR codes.** Open `/join.html` for a printable page: one code to join the venue and one for each room's door (a scan lands in that room). Set `PUBLIC_URL` to the address people should open if the server sits behind another domain. Single codes: `/api/qr` and `/api/qr?room=domain-3`.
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
- **What is saved** to `DATA_DIR` (default `data/`): the record of everything said with its translations (`record-<space>.jsonl`), who is in the venue, muted rooms, raised hands, guide notes and visitor entry counts (`state.json`). After a restart people reconnect to their seat and role, a guide's mutes stay, and the organiser's download is complete. A room shows a newcomer only lines from the last 6 hours. Set `DATA_DIR=` (empty) to keep nothing on disk. On Render this needs a persistent disk (see above); without one, files are wiped on every redeploy and restart.

## Tests

```
npm test
```

37 tests: the Thai-delegate case, per-language fan-out, the three kinds of people and their passes,
a visitor being listen-only, a guide muting a room and answering a raised hand, visitor entry limits,
leaving, walking between rooms, domain explanations, turn-taking, the microphone staying on, reconnecting,
saved state and record across a restart, join QR codes, engine failure, the
request format of every engine (against a recorded stand-in, not the live services), and the setup check.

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
public/flags/          small flag pictures (flag-icons, MIT licence)
```

three.js r128 is included under the MIT licence (`public/vendor/THREE-LICENSE.txt`).
