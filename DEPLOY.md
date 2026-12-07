# Match Day on Firebase: deploy steps

This folder is the Firebase version of the Match Day app. Nothing here has been deployed yet,
and no Firebase project has been created. These steps run on Mark's Mac, where the Firebase CLI is
already signed in.

## What's in the folder

| Path | What it is |
|---|---|
| `public/index.html` | The app. Built from `../match-day/app.html` by `build.py`. Don't edit it by hand. |
| `src/firebase-glue.js` | Firebase start-up: club data, organiser sign-in, alerts, backup and import |
| `public/firebase-messaging-sw.js` | Receives the "All out" push when the app is closed or the phone is locked |
| `public/manifest.webmanifest`, `public/icons/` | Lets phones add the app to the Home Screen |
| `public/config.js` | Holds the Web Push key. It's filled in at step 5. |
| `public/vendor/firebase-12.19.0/` | The Firebase web SDK, served from your own site |
| `functions/index.js` | Books a timed task when a timer starts, then pushes "All out" to every phone that opted in |
| `firestore.rules` | Anyone can view. Only the owner and listed organisers can change data. |
| `migration/club-data-2026-11-30.json` | Export of the current artifact's data: 17 anglers, 2 waters and 4 matches, including the test matches from 30 Nov |

## One-time setup

1. **Create the project.** Use the Firebase console, or run `firebase projects:create <id>`. Suggested id: `match-day-<club>`.
   Put the id in `.firebaserc`, replacing `PROJECT_ID`.
2. **Upgrade to Blaze.** Cloud Functions need it. Under Billing, set a small budget alert, for example £5.
3. **Register a web app.** Run `firebase apps:create web "Match Day"`. The Hosting config needs its `appId` and `messagingSenderId`.
4. **Firestore.** Create the database in production mode, in **europe-west2 (London)**. The functions use the same region.
5. **Cloud Messaging.** Go to Project settings > Cloud Messaging > Web Push certificates > Generate key pair.
   Paste the key into `public/config.js` as `vapidKey`.
6. **Sign-in.** Go to Authentication > Sign-in method and enable **Google**.
7. **Owner.** In `firestore.rules`, replace `OWNER_EMAIL` with the owner's Google address in lower case.

## Deploy

```sh
python3 build.py              # only needed if match-day/app.html changed
cd functions && npm install && cd ..
firebase deploy
```

The first deploy may ask to enable the Cloud Functions, Cloud Build, Artifact Registry, Eventarc and Cloud Tasks APIs.
Answer yes.

The first timer might fail with a permission error in the `scheduleAllOut` logs. If so, give the functions'
service account the **Cloud Tasks Enqueuer** role in Google Cloud IAM.

## After deploy

1. Open `https://<project-id>.web.app`, tap **Organiser sign in**, and sign in as the owner.
2. Go to **Club access** > **Import backup** and choose `migration/club-data-2026-11-30.json`.
   Delete any test matches you don't want.
3. Add other organisers' Google addresses under **Club access**.
4. Test the alert on an iPhone (iOS 16.4 or later):
   1. Open the site in Safari, then Share > **Add to Home Screen**.
   2. Open the app from the Home Screen, tap **Get time-up alerts**, then tap **Allow**.
   3. Start a 2-minute timer and lock the phone.

## Tested so far (in the cloud, against the Firebase emulators)

- The app loads, shows the imported 17 anglers, the waters and the results, with no script errors.
- The access rules work:
  - Visitors and signed-in non-organisers can view but can't write.
  - The owner can write, whatever the letter case of their email.
  - Organisers added by the owner can write.
- Alert sign-up writes are allowed, but nobody can list the phones that signed up.
- The service worker and manifest load.
- The function logic was tested with Google's sending service mocked out:
  - It books exactly one task, at the timer's end.
  - It skips cleared or restarted timers.
  - It doesn't resend on a retry.
  - It removes dead phone tokens.

## Not tested yet

These can only be tested after a real deploy:

- Real push delivery to a phone.
- Google sign-in redirect on a phone.
- Cloud Tasks permissions.
