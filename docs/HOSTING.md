# Where to host Sabha Interpreter

The app is one small Node.js server. It serves the pages and holds one live connection per phone.
Any host that can keep a connection open for a long time can run it. Three routes are prepared in this folder.

| Route | People at the same moment | Saved chat survives restarts | Effort |
|---|---|---|---|
| **Render** (what runs today) | about 10,000 on a paid instance (load-tested here with pretend visitors) | yes, with a paid disk | lowest |
| **Google Cloud Run** (the "Firebase" route) | **1,000** (Google's limit per copy; this app runs as one copy) | no, unless you add storage | medium |
| **Google Compute Engine** (a rented machine) | about 10,000, same as Render | yes | highest |

Checked on 5 December 2026 against Google's own pages: Cloud Run allows up to 1,000 open connections per
container and cuts every connection after at most 60 minutes; Firebase Hosting ends every request after
60 seconds. Only the Render route has been run for real. The Google steps below are written from
Google's documentation and were **not** run on a Google project from here, so treat them as a first draft
and test before an event.

## Important: what Firebase can and cannot do for this app

- **Firebase Hosting alone cannot run it.** Firebase Hosting serves files and short requests. It closes
  every request after 60 seconds, so the live connection (which stays open for hours) cannot pass through it.
- **What works:** Firebase Hosting serves the pages, and Google Cloud Run (in the same Google project) runs
  this server. Phones then connect straight to Cloud Run for the live part. The setting `LIVE_URL` exists
  for exactly this, and that split was tested here with a stand-in for Firebase Hosting.
- **It does not raise the crowd limit.** One Cloud Run copy takes 1,000 connections. Running several copies
  does not help today, because each copy would be its own separate venue: people on different copies would
  not hear each other. For more than 1,000 people use Render or a Compute Engine machine. For more than
  about 10,000 at the same moment the app must first be changed to share one venue across servers.

## Route 1: Render (current)

1. Upload this folder to the GitHub repository. Render redeploys by itself.
2. For an event: change `plan: free` to `plan: starter` (or larger) in `render.yaml`, add a disk mounted
   at `/var/data`, and set `DATA_DIR=/var/data`. The lines are in `render.yaml`, commented out.
3. Open `/setup.html` and check that everything is green.

## Route 2: Google Cloud Run, with or without Firebase Hosting

You need: a Google Cloud / Firebase project with billing switched on, and the `gcloud` tool
(and `firebase` tool if you want Firebase Hosting in front).

**Step A. Run the server on Cloud Run** (from this folder; `Dockerfile` is used automatically):

```
gcloud run deploy sabha-interpreter --source . --region asia-south1 --allow-unauthenticated \
  --timeout=3600 --concurrency=1000 --min-instances=1 --max-instances=1 --no-cpu-throttling --memory=1Gi \
  --set-env-vars "GEMINI_API_KEY=...,HOST_KEY=...,DELEGATE_PASS=Jai Jinendra,GUIDE_PASS=Jai Jinendra,MAX_PEOPLE=950,DATA_DIR="
```

- `--max-instances=1` is required. With two copies the venue splits in two.
- `--min-instances=1 --no-cpu-throttling` keeps it awake, so the venue does not vanish when it is quiet.
- `--timeout=3600` is the longest Google allows. After an hour a phone's connection is cut; the app
  reconnects by itself within a few seconds and a speaker's microphone stays on.
- `MAX_PEOPLE=950` keeps the venue under Google's 1,000 limit, so latecomers get "the venue is full"
  instead of an error.
- `DATA_DIR=` (empty) because Cloud Run has no lasting disk. The chat is then lost on a restart.

Google prints an address like `https://sabha-interpreter-xxxx.a.run.app`. The app works there as it is.
You can stop here: set `PUBLIC_URL` to that address so QR codes point to it.

**Step B (optional). Firebase Hosting in front**, for an address like `your-project.web.app`:

1. Set two more variables on the Cloud Run service:
   `LIVE_URL=wss://sabha-interpreter-xxxx.a.run.app` and `PUBLIC_URL=https://your-project.web.app`.
2. `firebase deploy --only hosting` from this folder. `firebase.json` is ready: it serves `public/` and
   passes `/api/**` to the Cloud Run service named `sabha-interpreter` in `asia-south1`. If you chose
   another name or region, change both in `firebase.json`, and check that Firebase lists your region as
   supported for Cloud Run rewrites.

In this split the server's own browser cookie is not sent with the live connection, so visitor entries are
counted against the mobile number and the browser's ID only.

## Route 3: a Google Compute Engine machine (for more than 1,000 people on Google)

1. Create a machine in Mumbai (`asia-south1`), 2 CPUs and 4 GB or more, Ubuntu, with a fixed address.
2. Point a domain name at it. A microphone only works on `https://`, so a domain is needed.
3. Install Node.js 22, copy this folder, run `npm ci --omit=dev`, set the variables from `.env.example`
   (use `DATA_DIR=/var/lib/sabha` so the chat is kept), and start it with `npm start` under a service
   manager such as systemd so it restarts by itself.
4. Put Caddy or nginx in front for the `https://` certificate, passing everything to port 3000,
   including the live connection (`/ws`).

## Sending a code by SMS (the only way to prove a number belongs to the person)

The app checks that a number is a real mobile number of its country and refuses made-up ones, and one
number can be in the venue once. It does not prove the number is the person's own. That needs a code sent
by SMS, which costs money per message:

- **Firebase phone sign-in**: fits if you move to a Firebase project anyway. Google's price list showed
  about 0.06 to 0.07 US dollars per SMS to India on 5 December 2026, with the first ten a day free.
- **An Indian SMS service such as MSG91**: one price comparison from August 2026 put it near 0.20 rupees
  per code, far below Firebase. It needs sender registration (DLT) before it can send.

Neither is built in yet. Both need an account and keys from you first.

## Settings

All settings are environment variables. `.env.example` lists every one with a short explanation.

## QR codes

`docs/qr/` holds three ready pictures. The one for delegates and guides stays valid. The two for visitors are from before
the scan gate: while the gate is on (`HOST_KEY` set and `VISITOR_GATE` not `off`) they no longer let a visitor in. Visitors
scan the live code on `/gate.html?key=HOST_KEY`, shown on a screen at the entrance. After a move to another address, set
`PUBLIC_URL` and take new codes from `/join.html`.

## Testing on a free Gemini key

A free key has a small daily allowance. To make it last:

- Set `GEMINI_TTS=off`. The free voice allowance is the first to run out, and refused voice requests still count. Phones then read aloud with their own voice.
- One phrase is one translation request, whatever the number of languages. Voice is one request per language per phrase.
- `MOCK_TRANSLATE=1` uses no key at all (translations look like `[hi] text`): good for checking the gate, rooms and countdown.
- The allowance returns at midnight Pacific time (about 1:30 pm in India).

When a limit is reached the app carries on with the next engine and with the phones' own voices, and guides see a note.
