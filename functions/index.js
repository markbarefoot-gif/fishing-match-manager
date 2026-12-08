/*
 * Time-up alerts.
 * When a match's timer is started (clubs/{club}/matches/{id}.timerEnd is set), book a Cloud
 * Task for that moment. When it runs, check the timer wasn't cleared or restarted, then push
 * "All out" to the phones of the admin who started the timer (match.timerBy). Timers started
 * before timerBy existed fall back to every phone with alerts on for that club.
 *
 * Clubs.
 * createClub: the Super User adds a club and its first admin account.
 */
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { getAuth } = require("firebase-admin/auth");
const { FieldValue } = require("firebase-admin/firestore");
const { onTaskDispatched } = require("firebase-functions/v2/tasks");
const { setGlobalOptions, logger } = require("firebase-functions/v2");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { getFunctions } = require("firebase-admin/functions");

initializeApp();
const REGION = "europe-west2"; // London; keep the same as the Firestore location
setGlobalOptions({ region: REGION, maxInstances: 5 });
const db = getFirestore();

function projectId() {
  try { return JSON.parse(process.env.FIREBASE_CONFIG).projectId; } catch (e) { return process.env.GCLOUD_PROJECT; }
}
function hhmm(iso) {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
}

exports.scheduleAllOut = onDocumentWritten("clubs/{club}/matches/{matchId}", async (event) => {
  const before = event.data.before.exists ? event.data.before.data() : {};
  const after = event.data.after.exists ? event.data.after.data() : null;
  if (!after || !after.timerEnd || after.timerEnd === before.timerEnd) return;
  const end = new Date(after.timerEnd);
  if (isNaN(end.getTime()) || end.getTime() < Date.now() - 60 * 1000) return;
  const { club, matchId } = event.params;
  const queue = getFunctions().taskQueue(`locations/${REGION}/functions/allOut`);
  const id = `${club}-${matchId}-${end.getTime()}`.replace(/[^A-Za-z0-9_-]/g, "_");
  try {
    await queue.enqueue({ club, matchId, timerEnd: after.timerEnd }, { scheduleTime: end, id });
    logger.info("All out booked", { club, matchId, at: after.timerEnd });
  } catch (e) {
    if (e && e.code === "functions/task-already-exists") return;
    throw e;
  }
});

exports.allOut = onTaskDispatched(
  { retryConfig: { maxAttempts: 3, minBackoffSeconds: 10 }, rateLimits: { maxConcurrentDispatches: 5 } },
  async (req) => {
    const { club, matchId, timerEnd } = req.data || {};
    if (!club || !matchId || !timerEnd) return;
    const ref = db.collection("clubs").doc(club).collection("matches").doc(matchId);
    const snap = await ref.get();
    if (!snap.exists) return;
    const m = snap.data();
    if (m.timerEnd !== timerEnd) { logger.info("Timer cleared or restarted; no alert", { matchId }); return; }
    if (m.allOutSentFor === timerEnd) return; // a retry after a successful send

    let q = db.collection("pushTokens").where("club", "==", club);
    if (m.timerBy) q = q.where("uid", "==", m.timerBy);
    const tokens = (await q.get()).docs.map((d) => d.id);
    if (!tokens.length) { logger.info("No phones to alert", { matchId, timerBy: m.timerBy || null }); return; }

    const venue = m.title || m.venue || "Match";
    const title = "All out";
    const body = `${venue}: time's up at ${hhmm(timerEnd)}. Stop fishing.`;
    const link = `https://${projectId()}.web.app/c/${encodeURIComponent(club)}#match`;
    const dead = [];
    let sent = 0;
    for (let i = 0; i < tokens.length; i += 500) {
      const batch = tokens.slice(i, i + 500);
      const res = await getMessaging().sendEachForMulticast({
        tokens: batch,
        notification: { title, body },
        data: { club, matchId, kind: "all-out" },
        webpush: {
          headers: { Urgency: "high", TTL: "900" },
          notification: { tag: `allout-${matchId}`, renotify: true, requireInteraction: true, icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", vibrate: [400, 200, 400, 200, 800] },
          fcmOptions: { link },
        },
      });
      sent += res.successCount;
      res.responses.forEach((r, k) => {
        const code = r.error && r.error.code;
        if (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token" || code === "messaging/invalid-argument") dead.push(batch[k]);
      });
    }
    await Promise.all(dead.map((t) => db.collection("pushTokens").doc(t).delete().catch(() => {})));
    await ref.update({ allOutSentFor: timerEnd });
    logger.info("All out sent", { club, matchId, sent, removed: dead.length, of: tokens.length });
  }
);

/* ---------- clubs ---------- */
// The Super User's sign-in email is set in functions/.env as SUPER_USER_EMAIL (not kept in the code).
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I/L, so a code is easy to read out
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function isSuper(t) {
  const want = String(process.env.SUPER_USER_EMAIL || "").trim().toLowerCase();
  return !!(want && t && t.email_verified && String(t.email || "").toLowerCase() === want);
}
function newCode() {
  let c = "";
  for (let i = 0; i < 6; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return c;
}
function clean(v, n) { return String(v == null ? "" : v).trim().slice(0, n); }

// Find or create the account for a club admin. Returns the user and a set-password link when they have no password yet.
async function adminAccount(email, name) {
  const auth = getAuth();
  let user, existed = true;
  try { user = await auth.getUserByEmail(email); }
  catch (e) {
    if (e.code !== "auth/user-not-found") throw e;
    existed = false;
    // The Super User vouches for this address; the admin proves it by setting a password from the link.
    user = await auth.createUser({ email, displayName: name || undefined, emailVerified: true });
  }
  const hasPassword = (user.providerData || []).some((p) => p.providerId === "password" || p.providerId === "google.com");
  let setupLink = null;
  if (!hasPassword) {
    try { setupLink = await auth.generatePasswordResetLink(email, { url: `https://${projectId()}.web.app/` }); }
    catch (e) { logger.warn("Couldn't make a set-password link", { err: e.message }); }
  }
  return { user, existed, hasPassword, setupLink };
}
async function checkOneClub(uid, email, code) {
  const prior = await db.collection("users").doc(uid).get();
  const other = prior.exists && prior.data().club && prior.data().club !== code;
  if (other && !isSuper({ email, email_verified: true })) {
    throw new HttpsError("failed-precondition", `${email} already belongs to another club.`);
  }
  return prior;
}

exports.createClub = onCall(async (req) => {
  const t = req.auth && req.auth.token;
  if (!isSuper(t)) throw new HttpsError("permission-denied", "Only the Super User can add clubs.");
  const d = req.data || {};
  const name = clean(d.name, 80), address = clean(d.address, 300);
  const contactName = clean(d.contactName, 80), contactEmail = clean(d.contactEmail, 200).toLowerCase();
  if (!name) throw new HttpsError("invalid-argument", "Enter the club's name.");
  if (!contactName) throw new HttpsError("invalid-argument", "Enter the main contact's name.");
  if (!EMAIL_RE.test(contactEmail)) throw new HttpsError("invalid-argument", "Enter the main contact's email address.");

  const { user, existed, hasPassword, setupLink } = await adminAccount(contactEmail, contactName);
  const prior = await checkOneClub(user.uid, contactEmail, null);
  const userRef = db.collection("users").doc(user.uid);

  let code = null;
  for (let tries = 0; tries < 5 && !code; tries++) {
    const c = newCode();
    const ref = db.collection("clubs").doc(c);
    try {
      await db.runTransaction(async (tx) => {
        if ((await tx.get(ref)).exists) throw new Error("taken");
        tx.set(ref, { code: c, name, createdAt: FieldValue.serverTimestamp(), branding: {} });
        // Contact details aren't public: only the club's admins and the Super User can read them.
        tx.set(ref.collection("private").doc("details"), { address, contactName, contactEmail });
        tx.set(ref.collection("members").doc(user.uid), { role: "admin", email: contactEmail, name: contactName, joinedAt: new Date().toISOString() });
        if (!prior.exists || !prior.data().club) tx.set(userRef, { club: c, email: contactEmail, name: contactName });
      });
      code = c;
    } catch (e) { if (e.message !== "taken") throw e; }
  }
  if (!code) throw new HttpsError("internal", "Couldn't make a unique club code. Try again.");
  logger.info("Club created", { code, admin: user.uid, existed });
  return { code, uid: user.uid, existed, hasPassword, setupLink };
});

// The Super User adds another admin to a club (or makes an existing member an admin).
exports.addClubAdmin = onCall(async (req) => {
  const t = req.auth && req.auth.token;
  if (!isSuper(t)) throw new HttpsError("permission-denied", "Only the Super User can add club admins.");
  const d = req.data || {};
  const code = clean(d.code, 12).toUpperCase(), name = clean(d.name, 80), email = clean(d.email, 200).toLowerCase();
  if (!name) throw new HttpsError("invalid-argument", "Enter the admin's name.");
  if (!EMAIL_RE.test(email)) throw new HttpsError("invalid-argument", "Enter the admin's email address.");
  const clubRef = db.collection("clubs").doc(code);
  if (!code || !(await clubRef.get()).exists) throw new HttpsError("not-found", "That club doesn't exist.");

  const { user, existed, hasPassword, setupLink } = await adminAccount(email, name);
  const prior = await checkOneClub(user.uid, email, code);
  const memberRef = clubRef.collection("members").doc(user.uid);
  const m = await memberRef.get();
  if (m.exists) await memberRef.update({ role: "admin" });
  else await memberRef.set({ role: "admin", email, name, joinedAt: new Date().toISOString() });
  if (!prior.exists || !prior.data().club) await db.collection("users").doc(user.uid).set({ club: code, email, name });
  logger.info("Club admin added", { code, admin: user.uid, existed });
  return { uid: user.uid, existed, hasPassword, setupLink };
});

// The Super User gets a fresh set-password link for one of a club's admins, to email them.
// It works whether or not they already have a password (it lets them set a new one).
exports.adminLink = onCall(async (req) => {
  const t = req.auth && req.auth.token;
  if (!isSuper(t)) throw new HttpsError("permission-denied", "Only the Super User can send admin links.");
  const d = req.data || {};
  const code = clean(d.code, 12).toUpperCase(), email = clean(d.email, 200).toLowerCase();
  if (!code || !EMAIL_RE.test(email)) throw new HttpsError("invalid-argument", "Choose a club and an email address.");
  let user;
  try { user = await getAuth().getUserByEmail(email); }
  catch (e) { if (e.code === "auth/user-not-found") throw new HttpsError("not-found", `${email} has no account yet. Add them as an admin first.`); throw e; }
  const m = await db.collection("clubs").doc(code).collection("members").doc(user.uid).get();
  if (!m.exists || m.data().role !== "admin") throw new HttpsError("failed-precondition", `${email} isn't an admin of this club. Add them as an admin first.`);
  const link = await getAuth().generatePasswordResetLink(email, { url: `https://${projectId()}.web.app/` });
  return { link, name: m.data().name || user.displayName || "", hasPassword: (user.providerData || []).some((p) => p.providerId === "password") };
});

/* ---------- invite emails ---------- */
// A Club Admin or Match Admin taps Invite: make the angler's personal join link and email it to them
// from the app's Gmail account. The address and its app password are Firebase secrets, set on the Mac with
//   firebase functions:secrets:set GMAIL_USER
//   firebase functions:secrets:set GMAIL_APP_PASSWORD
// (they're not in functions/.env, because that file is in the GitHub repo).
const { defineSecret } = require("firebase-functions/params");
const GMAIL_USER = defineSecret("GMAIL_USER");
const GMAIL_APP_PASSWORD = defineSecret("GMAIL_APP_PASSWORD");
const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
function inviteId() {
  const b = require("crypto").randomBytes(24);
  let s = "";
  for (let i = 0; i < 24; i++) s += ID_CHARS[b[i] % ID_CHARS.length];
  return s;
}
function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
// Same test as isMatchAdmin in firestore.rules: the Super User, or a Club/Match Admin with a confirmed email.
async function canInvite(t, code) {
  if (isSuper(t)) return true;
  if (!t || !t.email_verified) return false;
  const m = await db.collection("clubs").doc(code).collection("members").doc(t.uid).get();
  return m.exists && (m.data().role === "admin" || m.data().role === "match");
}
function inviteText(cn, name, link, to) {
  const subject = `Join ${cn} on Fishing Match Manager`;
  const text = `Hi ${name || ""},\n\nYou're invited to join ${cn} on Fishing Match Manager. You'll be able to see the peg draw, live weigh-in, results and match history.\n\nCreate your account here:\n${link}\n\nThe link is just for you (${to}).\n\n${cn}`;
  const html = `<p>Hi ${escHtml(name || "")},</p>` +
    `<p>You're invited to join <b>${escHtml(cn)}</b> on Fishing Match Manager. You'll be able to see the peg draw, live weigh-in, results and match history.</p>` +
    `<p><a href="${escHtml(link)}" style="display:inline-block;background:#2c5e3b;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Create your account</a></p>` +
    `<p style="color:#666;font-size:13px">Or open this link: ${escHtml(link)}<br>The link is just for you (${escHtml(to)}).</p>` +
    `<p>${escHtml(cn)}</p>`;
  return { subject, text, html };
}

exports.sendInvite = onCall({ secrets: [GMAIL_USER, GMAIL_APP_PASSWORD] }, async (req) => {
  const t = req.auth && req.auth.token;
  const d = req.data || {};
  const code = clean(d.club, 12).toUpperCase(), anglerId = clean(d.anglerId, 100);
  if (!code || !anglerId) throw new HttpsError("invalid-argument", "Choose an angler.");
  if (!(await canInvite(t, code))) throw new HttpsError("permission-denied", "Only club and match admins can send invites.");

  const clubRef = db.collection("clubs").doc(code);
  const [clubSnap, contactSnap, anglerSnap] = await Promise.all([
    clubRef.get(), clubRef.collection("contacts").doc(anglerId).get(), clubRef.collection("anglers").doc(anglerId).get(),
  ]);
  if (!clubSnap.exists) throw new HttpsError("not-found", "That club doesn't exist.");
  const to = contactSnap.exists ? String(contactSnap.data().email || "").trim().toLowerCase() : "";
  if (!EMAIL_RE.test(to)) throw new HttpsError("failed-precondition", "Add an email address first.");
  const cn = String(clubSnap.data().name || "").trim() || "Your club";
  const name = (anglerSnap.exists && anglerSnap.data().name) || clean(d.name, 80);

  const user = GMAIL_USER.value().trim(), pass = GMAIL_APP_PASSWORD.value().replace(/\s+/g, "");
  if (!user || !pass) throw new HttpsError("failed-precondition", "The app's email account isn't set up yet. Use Copy link for now.");

  // Make the new invite first, so the link in the email works as soon as it arrives.
  const id = inviteId(), now = new Date().toISOString(), old = contactSnap.data().invite;
  await db.collection("invites").doc(id).set({ club: code, clubName: cn, email: to, createdAt: now, invitedBy: t.uid });
  const link = `https://${projectId()}.web.app/join/${id}`;
  const msg = inviteText(cn, name, link, to);
  const nodemailer = require("nodemailer");
  const mail = nodemailer.createTransport({ service: "gmail", auth: { user, pass } });
  try {
    await mail.sendMail({
      from: { name: cn, address: user },
      to,
      replyTo: t.email || undefined, // replies go to the admin who sent the invite
      subject: msg.subject, text: msg.text, html: msg.html,
    });
  } catch (e) {
    await db.collection("invites").doc(id).delete().catch(() => {});
    logger.error("Invite email failed", { code, anglerId, err: e.message, smtp: e.responseCode });
    const auth = e.responseCode === 535 || e.responseCode === 534 || e.code === "EAUTH";
    throw new HttpsError("unavailable", auth
      ? "The app's email account wouldn't sign in. Use Copy link for now, and tell the app's owner."
      : "The email couldn't be sent. Try again, or use Copy link.");
  }
  // merge, so the angler's saved phone number stays
  await clubRef.collection("contacts").doc(anglerId).set({ email: to, invite: id, invitedAt: now }, { merge: true });
  if (old && old !== id) await db.collection("invites").doc(old).delete().catch(() => {});
  logger.info("Invite emailed", { code, anglerId, by: t.uid });
  return { invite: id, invitedAt: now, email: to };
});
