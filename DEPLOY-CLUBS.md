# Multi-club version: what changes and how to switch over

Built 1 Dec 2026 in the project files only. It is **not** on Mark's Mac or the live site yet.
The Mac still holds the single-club version with the timer move, the new name and the PDF button.

## What it does

- **Clubs.** Each club's data sits under `clubs/{code}`. The code is made automatically, such as `QPTUQX`, and is never typed by anyone.
- **Super User (Mark).** Has a **Clubs** panel listing every club, an **Open** button for each one, and **Add New Club**.
  - Add New Club takes the club name, address, main contact and the contact's email.
  - It creates the club and makes the main contact its first admin.
  - The admin is emailed a link to set their password.
  - The address and contact details are stored privately, readable only by that club's admins and the Super User.
- **Private.** You must be signed in to see anything. Members see everything for their own club. Only admins can make changes.
- **Invites.** An admin adds an angler's email on the Anglers tab, then taps **Invite**.
  - This opens an email from the admin's own email app, with a personal link (`/join/…`).
  - The link only works for that email address, and only once.
- **Import anglers.** On the Anglers tab, use "Import a list of anglers".
  - Paste or upload a CSV with one angler per line: name, email.
  - Names already on the list keep their history and get the new email.
- **Members panel (admins).** Make admin, make member, or remove.
- **Copy original data.** In the Super User's Clubs panel, this copies the old single-club anglers, waters and matches into the club being viewed. The originals are left untouched.

## Switch-over steps (on the Mac, after Mark's go-ahead)

1. Sign-in methods: Email/Password and Google are both already switched on (Mark confirmed this on 1 Dec). Nothing to do.
2. Create `functions/.env` with one line: `SUPER_USER_EMAIL=<Mark's sign-in email>`.
3. Copy these files from the project files to the Mac:
   - `public/index.html`
   - `public/vendor/firebase-12.19.0/firebase-functions-compat.js`
   - `src/firebase-glue.js`
   - `firestore.rules`
   - `firebase.json`
   - `functions/index.js`
4. Run `firebase deploy`.
5. Sign in as Mark and add **Mark's Angling Club**. Open the Clubs panel, then tap **Copy original data into this club** twice.
6. Check the anglers, waters and results. Then invite a test angler.
7. Phones that had time-up alerts on need to turn them on again, so their alerts are linked to their club.

Before step 4, the live site is unchanged. After step 4, the old single-club data can only be read by the Super User until it's copied.

## Tested (local Firebase emulators, 1 Dec)

These were tested end to end in a browser:

- Sign-in screen
- Super User adds a club, and the admin account is created
- Copy of the original data (17 anglers, 2 waters, 4 matches)
- Import (header row skipped, duplicates skipped, names without email allowed)
- Invite created and used once
- An angler joins from the invite as a Member and sees everything, but can't make changes
- The admin signs in, sees members, promotes someone, and adds a water

The security rules refused all of these:

- A member reading emails
- A member writing data
- A member making themselves admin
- A member listing clubs
- A member reading the old data
- A signed-out visitor reading matches

## Not tested

- Real emails: the set-password and invite emails
- Google sign-in
- The time-up alert per club. The emulator can't run timed functions in the test container.
