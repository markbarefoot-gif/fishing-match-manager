# Fishing Match Manager

A web app for running angling club match days: the peg draw, the match timer, the weigh-in in lb, oz and drams, results, PDFs and Facebook-ready posts. Many clubs can use it; each club's anglers and results are private to that club.

**Live:** https://matchmanager.loddonapps.co.uk (also https://fishing-match-manager.web.app)
**User guide:** https://matchmanager.loddonapps.co.uk/how-to

## What it does

- **Match day** – pick the water and date, tick who's fishing, draw pegs at random (individual pegs can be excluded), start the timer, enter weights, finish and save.
- **Time-up alerts** – a Web Push "All out" notification reaches every phone that opted in, even with the app closed or the phone locked (on iPhone: add to Home Screen first, iOS 16.4+).
- **Results** – every finished match, searchable, with a PDF and a ready-made Facebook post. Weights can be reopened and corrected.
- **Clubs and roles** – each club has Club Admins, Match Admins and Members. Anglers join through an emailed invite link tied to their address; the app sends the email itself. Members see results only.
- **Club branding** – name, logo and colour carry through the app and the results PDF.
- **Backup / import** – download a club's anglers, waters and matches as a file, and import them back.

## How it's built

| Piece | What it is |
| --- | --- |
| `public/` | The app itself: a static site served by Firebase Hosting. `index.html` is the whole UI; the Firebase web SDK and jsPDF are vendored under `public/vendor/` |
| `src/firebase-glue.js` | Firebase start-up: club data, sign-in, alerts, backup and import |
| `public/firebase-messaging-sw.js` | Service worker that receives push alerts when the app is closed |
| `functions/index.js` | Cloud Functions (Node 22, `europe-west2`): `scheduleAllOut` queues a timed task when a timer starts, `allOut` sends the push, plus callable functions `createClub`, `addClubAdmin`, `adminLink`, and `sendInvite`, which emails an angler's invite link from the app's Gmail account |
| `firestore.rules` | Security model. Each club lives under `clubs/{code}`; members read, admins and match admins write, anglers' contact details are visible to match admins and above only |
| `.github/workflows/deploy.yml` | Deploys on push to `main`, and only the parts that changed (hosting, Firestore rules, functions) |

## Deploying

Pushing to `main` deploys automatically to the Firebase project `fishing-match-manager` through GitHub Actions. See:

- [`GITHUB-DEPLOY.md`](GITHUB-DEPLOY.md) – the automatic deploy and its one-time setup
- [`DEPLOY.md`](DEPLOY.md) – first-time Firebase project setup and manual deploy
- [`DEPLOY-CLUBS.md`](DEPLOY-CLUBS.md) – setting up additional clubs

Invite emails need two function secrets, set once with `firebase functions:secrets:set GMAIL_USER` and `firebase functions:secrets:set GMAIL_APP_PASSWORD` (a Gmail app password, not the account password).

Manual deploy, with the Firebase CLI installed and signed in:

```bash
cd functions && npm install && cd ..
firebase deploy
```

## Local development

The Firebase emulators are configured in `firebase.json` (Auth, Firestore, Functions, Hosting on port 5050):

```bash
firebase emulators:start
```

## Notes

- **Club data is not in this repo.** `backups/` and `migration/` hold anglers' personal details and are git-ignored; keep it that way.
- **Firebase web config is public.** Client-side keys in `public/` identify the project to the browser SDK and are not secrets. Access is enforced by `firestore.rules`.
- **`functions/.env`** holds one setting, the email address of the app's owner ("Super User"). It is not a credential, but it is committed in this repo.
