/* ---------- Firebase: clubs, accounts, roles and time-up alerts ---------- */
var CFG = window.MATCHDAY_CONFIG || {};
var LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
var fs = null, auth = null, fns = null, me = null, isSuper = false;
var clubCode = null, club = null, role = null; // role: "super" | "admin" | "match" (Match Admin) | "user" | null (viewer)
var members = [], allClubs = [];
var acct = { panel: false, busy: false };
var gate = { view: "signin", busy: false, msg: "", err: "" };
var TOKEN_KEY = "mdm.pushToken", CLUB_KEY = "fmm.club", LINK_EMAIL = "fmm.linkEmail", LINK_NAME = "fmm.linkName";
var EMAIL_LINK = false; // "Email me a sign-in link": set true once Email link sign-in is switched on in Firebase Auth
var linkHref = null; // an email sign-in link opened on a device that doesn't know the email yet
var CODE_RE = /^[A-Z0-9]{3,12}$/;
readOnly = true; // until sign-in shows a club admin

function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
function isIos() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); }
function standalone() { return (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true; }
function alertSupport() {
  if (!CFG.vapidKey && !LOCAL) return "not-set-up";
  if ("serviceWorker" in navigator && "Notification" in window && "PushManager" in window) return "ok";
  return isIos() && !standalone() ? "ios-install" : "none";
}
function normCode(s) { return String(s || "").trim().toUpperCase().replace(/\s+/g, ""); }
function joinToken() { var m = location.pathname.match(/^\/join\/([A-Za-z0-9]{20,40})\/?$/); return m ? m[1] : null; }
function inviteUrl(id) { return location.origin + "/join/" + id; }
function openClub(code) { lsSet(CLUB_KEY, code); location.href = "/"; }
function clubRef(code) { return fs.collection("clubs").doc(code || clubCode); }
function errText(e) {
  var c = (e && e.code) || "";
  var map = {
    "auth/invalid-credential": "That email and password don't match.", "auth/wrong-password": "That email and password don't match.",
    "auth/invalid-login-credentials": "That email and password don't match.",
    "auth/user-not-found": "There's no account with that email.", "auth/invalid-email": "Enter a valid email address.",
    "auth/missing-email": "Enter your email address.",
    "auth/operation-not-allowed": "Email-link sign-in isn't switched on yet. Ask the app's owner, or use a password.",
    "auth/invalid-action-code": "That sign-in link has expired or was already used. Ask for a new one.", "auth/expired-action-code": "That sign-in link has expired. Ask for a new one.", "auth/missing-password": "Enter your password.",
    "auth/email-already-in-use": "There's already an account with that email. Sign in instead.",
    "auth/weak-password": "Use a password of at least 6 characters.", "auth/too-many-requests": "Too many tries. Wait a few minutes and try again.",
    "auth/network-request-failed": "No connection. Check your signal and try again.",
    "auth/operation-not-allowed": "Email sign-in isn't switched on for this app yet."
  };
  return map[c] || (e && e.message ? e.message.replace(/^Firebase:\s*/, "") : String(e));
}

/* The app writes through this wrapper, scoped to the current club. A write resolves once
   Firestore has it locally, so the app keeps working with no signal on the bank. */
function wrapDb(real, code) {
  function late(p) {
    p.catch(function (e) {
      if (e && e.code === "permission-denied") { readOnly = true; render(); renderAcct(); toast("That change wasn't saved. Only club admins can make changes."); }
    });
    return Promise.race([p, new Promise(function (r) { setTimeout(r, 800); })]);
  }
  return {
    collection: function (col) {
      var c = real.collection("clubs").doc(code).collection(col);
      return {
        onSnapshot: function (a, b) { return c.onSnapshot({ includeMetadataChanges: true }, a, b); },
        doc: function (id) {
          var d = c.doc(id);
          return {
            set: function (v) { return late(d.set(v)); },
            update: function (v) { return late(d.update(v)); },
            delete: function () { return late(d.delete()); }
          };
        }
      };
    }
  };
}

/* Start-up watchdog. If finding your club hangs (seen in Safari when its saved copy of the database gets stuck),
   offer Reload / Clear saved data instead of "Loading…" for ever. */
var NOCACHE_KEY = "fmm.noCache", bootTimer = null, resolving = true;
function noCache() { var t = +lsGet(NOCACHE_KEY) || 0; return Date.now() - t < 864e5; } // skip the offline copy for a day after a reset
function watchdog(on) {
  resolving = on; clearTimeout(bootTimer);
  var o = document.getElementById("boot-stall"); if (o) o.remove();
  if (on) bootTimer = setTimeout(bootStalled, 15000);
}
function bootStalled() {
  if (!resolving || document.getElementById("boot-stall")) return;
  var d = document.createElement("div");
  d.id = "boot-stall"; d.setAttribute("role", "alert");
  d.style.cssText = "position:fixed;left:12px;right:12px;bottom:12px;z-index:50;max-width:560px;margin:0 auto;display:grid;gap:10px;padding:14px;border-radius:12px;background:var(--bg,#fff);border:2px solid #b5651d;box-shadow:0 4px 18px rgba(0,0,0,.2)";
  d.innerHTML = "<p style=\"margin:0\">The app can't reach your club's data in this browser. Reload to try again. If that doesn't help, clear this browser's saved copy of the data. You stay signed in and nothing is lost: the club's data is kept online.</p>" +
    '<div class="row"><button class="btn primary" type="button" data-boot="reload">Reload</button><button class="btn" type="button" data-boot="reset">Clear saved data and reload</button></div>';
  document.body.appendChild(d);
}
function resetCache() {
  lsSet(NOCACHE_KEY, String(Date.now())); // next start skips the offline copy, even if clearing it below gets stuck
  var go = function () { location.reload(); };
  setTimeout(go, 4000);
  var p = fs ? fs.terminate().then(function () { return fs.clearPersistence(); }) : Promise.resolve();
  p.catch(function () {}).then(function () {
    if (!window.indexedDB || !indexedDB.databases) return;
    return indexedDB.databases().then(function (dbs) {
      dbs.forEach(function (x) { if (x.name && x.name.indexOf("firestore/") === 0) indexedDB.deleteDatabase(x.name); });
    });
  }).catch(function () {}).then(function () {
    try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf("firestore_") === 0) localStorage.removeItem(k); }); } catch (e) {}
    go();
  });
}
document.addEventListener("click", function (ev) {
  var b = ev.target.closest && ev.target.closest("[data-boot]"); if (!b) return;
  b.disabled = true;
  if (b.getAttribute("data-boot") === "reset") resetCache(); else location.reload();
});

function boot() {
  watchdog(true);
  if (!window.firebase) { state.error = "The app couldn't load. Check your connection and reload."; render(); return; }
  fetch("/__/firebase/init.json").then(function (r) { if (!r.ok) throw new Error("config " + r.status); return r.json(); })
    .catch(function (e) { if (LOCAL) return { projectId: "demo-matchday", apiKey: "demo-key", authDomain: location.host }; throw e; })
    .then(function (cfg) {
      // Sign-in redirects work best when the auth helper is on the same site as the app.
      if (/\.(web\.app|firebaseapp\.com)$/.test(location.hostname)) cfg.authDomain = location.hostname;
      if (LOCAL && !cfg.apiKey) cfg.apiKey = "demo-key";
      firebase.initializeApp(cfg);
      fs = firebase.firestore();
      fs.settings({ ignoreUndefinedProperties: true });
      auth = firebase.auth();
      fns = firebase.app().functions("europe-west2");
      if (LOCAL) {
        fs.useEmulator("127.0.0.1", 8080);
        auth.useEmulator("http://127.0.0.1:9099", { disableWarnings: true });
        fns.useEmulator("127.0.0.1", 5001);
      }
      // Invite links skip the offline copy too: they're opened once, often in a fresh tab from an email,
      // which is where the browser's saved copy most often gets stuck and joining hangs until a reload.
      if (LOCAL || noCache() || joinToken()) return null;
      // If the browser's storage doesn't answer within 6 seconds, carry on without the offline copy.
      return Promise.race([fs.enablePersistence({ synchronizeTabs: true }).catch(function () {}), new Promise(function (r) { setTimeout(r, 6000); })]);
    })
    .then(function () { return finishLink(); })
    .then(function () {
      auth.getRedirectResult().catch(function (e) { toast("Couldn't sign in (" + (e.code || e.message) + ")"); });
      var first = true;
      auth.onAuthStateChanged(function (u) {
        var was = me && me.uid; me = u;
        if (first) { first = false; resolveClub(); return; }
        if ((u && u.uid) !== was) resolveClub();
      });
      if (firebase.messaging && firebase.messaging.isSupported && firebase.messaging.isSupported()) {
        try { firebase.messaging().onMessage(function (p) { var n = (p && p.notification) || {}; toast((n.title || "Fishing Match Manager") + (n.body ? ": " + n.body : "")); }); } catch (e) {}
      }
    })
    .catch(function (e) { state.error = "The app couldn't connect (" + (e.message || e) + "). Reload to try again."; render(); });
}

/* The Super User is the only account the database lets list every club. */
function checkSuper() {
  if (!me || !me.emailVerified) return Promise.resolve(false);
  return fs.collection("clubs").limit(200).get().then(function (snap) {
    allClubs = snap.docs.map(function (d) { var o = d.data(); o.code = d.id; return o; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    return true;
  }, function () { return false; });
}

/* Which club to show: your own club. The Super User can open any club. */
var invite = null, inviteId = null;
function resolveClub() {
  var tok = joinToken();
  watchdog(true);
  if (tok) { resolveInvite(tok); return; }
  var mine = me ? fs.collection("users").doc(me.uid).get().then(function (s) { return s.exists ? s.data().club : null; }, function () { return null; }) : Promise.resolve(null);
  Promise.all([mine, checkSuper()]).then(function (r) {
    var own = r[0]; isSuper = r[1];
    if (!me) { showGate("signin"); return; }
    if (isSuper) { showGate("super"); return; }
    var code = own;
    if (!code) { showGate("noclub"); return; }
    if (clubCode && code !== clubCode) { location.href = "/"; return; }
    return clubRef(code).get().then(function (s) {
      if (!s.exists) { lsSet(CLUB_KEY, null); gate.err = "That club no longer exists."; showGate(isSuper ? "super" : "noclub"); return; }
      enterClub(code, s.data());
    });
  }).catch(function (e) { gate.err = errText(e); showGate(me ? "noclub" : "signin"); })
    .then(function () { watchdog(false); });
}
/* Opening an invite link. The start-up watchdog stays on until a screen is shown, so a lookup that
   hangs offers Reload / Clear saved data instead of "Loading…" for ever. */
function resolveInvite(tok) {
  fs.collection("invites").doc(tok).get().then(function (s) {
    if (!s.exists) { watchdog(false); gate.err = "This invite has already been used or was cancelled. Sign in, or ask your club admin for a new invite."; history.replaceState(null, "", "/"); showGate("signin"); return; }
    invite = s.data(); inviteId = tok;
    if (me && String(me.email).toLowerCase() === String(invite.email).toLowerCase()) { acceptInvite(me, me.displayName || lsGet(LINK_NAME)); return; }
    watchdog(false);
    if (me) { gate.err = "This invite is for " + invite.email + ", but you're signed in as " + me.email + "."; }
    showGate(me ? "wrongacct" : "invite");
  }, function (e) { watchdog(false); gate.err = errText(e); showGate("signin"); });
}
/* Joining shows its own screen, so progress and any error are on show (they used to be drawn on a hidden screen). */
function acceptInvite(u, name) {
  watchdog(true);
  gate.msg = ""; showGate("joining");
  return gateBusy(joinClub(u, invite.club, name, inviteId).then(function () {
    return fs.collection("invites").doc(inviteId).delete().catch(function () {});
  }).then(function () { lsSet(CLUB_KEY, invite.club); toast("Welcome to " + invite.clubName + "!"); location.href = "/"; }))
    .then(function () { if (gate.err) watchdog(false); });
}

var started = false, memberUnsub = null, membersUnsub = null;
function enterClub(code, data) {
  hideGate();
  clubCode = code; club = data; lsSet(CLUB_KEY, code);
  applyBrand();
  if (!started) {
    started = true;
    start(wrapDb(fs, code));
    clubRef(code).onSnapshot(function (s) { if (s.exists) { club = s.data(); applyBrand(); renderAcct(); } });
  }
  watchRole();
  refreshToken();
}

function watchRole() {
  if (memberUnsub) { memberUnsub(); memberUnsub = null; }
  if (membersUnsub) { membersUnsub(); membersUnsub = null; }
  role = null; members = [];
  function done() {
    readOnly = !(role === "super" || ((role === "admin" || role === "match") && me && me.emailVerified));
    if (role === "super" || role === "admin" || role === "match") { watchMembers(); watchContacts(); }
    if (typeof route === "function") route(); else render();
    renderAcct();
  }
  if (!me) { done(); return; }
  if (isSuper) { role = "super"; done(); return; }
  memberUnsub = clubRef().collection("members").doc(me.uid).onSnapshot(function (s) {
    var had = !!myMember;
    myMember = s.exists ? s.data() : null;
    if (myMember && !had) loadMyContact();
    role = myMember ? myMember.role : null; done();
  }, function () { role = null; done(); });
}
function watchMembers() {
  if (membersUnsub) return;
  membersUnsub = clubRef().collection("members").onSnapshot(function (snap) {
    members = snap.docs.map(function (d) { var o = d.data(); o.uid = d.id; return o; })
      .sort(function (a, b) { return (ROLE_ORDER[a.role] || 9) - (ROLE_ORDER[b.role] || 9) || String(a.name || a.email).localeCompare(String(b.name || b.email)); });
    renderAcct();
  }, function () {});
}

/* ---------- anglers' emails and invites (admins only) ---------- */
var contacts = {}, contactsUnsub = null;
function watchContacts() {
  if (contactsUnsub) return;
  contactsUnsub = clubRef().collection("contacts").onSnapshot(function (snap) {
    contacts = {}; snap.docs.forEach(function (d) { contacts[d.id] = d.data(); }); render(); if (acct.panel) renderAcct();
  }, function () {});
}
function randomId(n) {
  var abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", out = "", b = new Uint8Array(n);
  crypto.getRandomValues(b); for (var i = 0; i < n; i++) out += abc[b[i] % abc.length];
  return out;
}
// An angler's email and phone number (admins only). patch: { email?, phone? }
function saveContact(anglerId, patch) {
  var c = contacts[anglerId] || {}, ref = clubRef().collection("contacts").doc(anglerId);
  var email = patch.email !== undefined ? String(patch.email || "").trim().toLowerCase() : (c.email || "");
  var phone = patch.phone !== undefined ? String(patch.phone || "").trim().slice(0, 30) : (c.phone || "");
  if (!email && !phone) return ref.delete();
  var body = { email: email };
  if (phone) body.phone = phone;
  if (email && c.invite && c.email === email) { body.invite = c.invite; body.invitedAt = c.invitedAt; } // a changed email needs a new invite
  return ref.set(body);
}
function setContact(anglerId, email) { return saveContact(anglerId, { email: email }); }
function inviteMail(to, name, link) {
  var cn = (club && club.name) || "our club";
  var subject = "Join " + cn + " on Fishing Match Manager";
  var body = "Hi " + (name || "") + ",\n\nYou're invited to join " + cn + " on Fishing Match Manager. You'll be able to see the peg draw, live weigh-in, results and match history.\n\nCreate your account here:\n" + link + "\n\nThe link is just for you (" + to + ").\n\n" + cn;
  return "mailto:" + encodeURIComponent(to) + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
}
function sendInvite(anglerId, name) {
  var c = contacts[anglerId];
  if (!c || !c.email) { toast("Add an email address first"); return; }
  var id = randomId(24), now = new Date().toISOString();
  var old = c.invite;
  // Open the email straight away, while the tap still counts as the user's action.
  location.href = inviteMail(c.email, name, inviteUrl(id));
  fs.collection("invites").doc(id).set({ club: clubCode, clubName: (club && club.name) || "", email: c.email, createdAt: now, invitedBy: me ? me.uid : "" })
    .then(function () { return clubRef().collection("contacts").doc(anglerId).set({ email: c.email, invite: id, invitedAt: now }); })
    .then(function () { if (old) fs.collection("invites").doc(old).delete().catch(function () {}); })
    .catch(function (e) { toast("Couldn't create the invite (" + (e.code || e.message) + ")"); });
}
function copyInvite(anglerId) {
  var c = contacts[anglerId];
  if (c && c.invite) copyText(inviteUrl(c.invite), "Invite link copied. It only works for " + c.email + ".");
}
window.FMM = {
  isAdmin: function () { return role === "admin" || role === "super" || role === "match"; }, // anglers, contact details, invites
  matchOnly: function () { return role === "match"; },
  resultsOnly: function () { return role === "user"; }, // members see results only // Match Admin: no waters, branding or members
  contact: function (id) { return contacts[id] || null; },
  joined: function (email) { email = String(email || "").toLowerCase(); return !!email && members.some(function (m) { return m.email === email; }); },
  setEmail: setContact,
  setPhone: function (id, phone) { return saveContact(id, { phone: phone }); },
  saveContact: saveContact,
  invite: sendInvite,
  copyInvite: copyInvite
};

var BRAND_DEFAULT = "#1f6b4a";
function brandOf(c) { var b = (c && c.branding) || {}; return { logo: b.logo || "", logoW: b.logoW || 0, logoH: b.logoH || 0, colour: /^#[0-9a-f]{6}$/i.test(b.colour || "") ? b.colour : "" }; }
function textOn(hex) {
  var n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) < 160 ? "#ffffff" : "#16231c";
}
function applyBrand() {
  var name = (club && club.name) || "", b = brandOf(club), root = document.documentElement.style;
  window.APP_BRAND = { clubName: name, clubCode: clubCode, logo: b.logo, logoW: b.logoW, logoH: b.logoH, colour: b.colour };
  document.title = name ? name + " · Fishing Match Manager" : "Fishing Match Manager";
  if (b.colour) { root.setProperty("--accent", b.colour); root.setProperty("--accent-fg", textOn(b.colour)); }
  else { root.removeProperty("--accent"); root.removeProperty("--accent-fg"); }
  var meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute("content", b.colour || BRAND_DEFAULT);
  var h1 = document.querySelector("header.top h1");
  if (h1) h1.innerHTML = name ? (b.logo ? '<img class="club-logo" src="' + esc(b.logo) + '" alt="">' : "") + '<span class="club-title">' + esc(name) + '<small>Fishing Match Manager</small></span>' : "Fishing Match Manager";
}

/* ---------- club branding (admins): name, logo, colour ---------- */
var brandDraft = null; // { name, logo, logoW, logoH, colour } while editing
function brandForm() {
  var d = brandDraft || (brandDraft = Object.assign({ name: (club && club.name) || "" }, brandOf(club)));
  var col = d.colour || BRAND_DEFAULT, dis = acct.busy ? " disabled" : "";
  return '<section class="station"><div class="station-head"><h3>Club branding</h3><span class="aside">Shown to everyone in your club</span></div>' +
    '<div class="brand-preview" style="background:' + esc(col) + ";color:" + textOn(col) + '">' + (d.logo ? '<img class="club-logo" src="' + esc(d.logo) + '" alt="">' : "") +
      '<span class="club-title">' + esc(d.name || "Club name") + "<small>Fishing Match Manager</small></span></div>" +
    '<form data-brand-form class="gate-form">' +
    '<div class="field"><label for="br-name">Club name</label><input type="text" id="br-name" maxlength="80" value="' + esc(d.name) + '"' + dis + "></div>" +
    '<div class="field"><label>Logo</label><div class="row"><label class="btn">' + (d.logo ? "Change logo" : "Upload logo") + '<input type="file" id="br-logo" accept="image/*" hidden></label>' +
      (d.logo ? '<button class="btn" type="button" data-brand="no-logo">Remove logo</button>' : "") + '</div><p class="small muted">A square or wide picture works best. It\'s shrunk to fit, so any size is fine.</p></div>' +
    '<div class="field"><label for="br-colour">Club colour</label><div class="row"><input type="color" id="br-colour" value="' + esc(col) + '"' + dis + '>' +
      (d.colour ? '<button class="btn" type="button" data-brand="no-colour">Use the standard green</button>' : "") + '</div><p class="small muted">Used for the top bar, buttons and the results PDF.</p></div>' +
    '<div class="row"><button class="btn primary"' + dis + ">" + (acct.busy ? "Saving…" : "Save branding") + '</button><button class="btn" type="button" data-brand="reset">Undo changes</button></div></form></section>';
}
// Shrink a picture (a file, or a web address that allows it) to at most 320px, as a data URL.
function shrinkLogo(src, done) {
  var img = new Image(), url = typeof src === "string" ? src : URL.createObjectURL(src);
  if (typeof src === "string") img.crossOrigin = "anonymous";
  img.onload = function () {
    try {
      var max = 320, k = Math.min(1, max / Math.max(img.width, img.height)), w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
      var c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d").drawImage(img, 0, 0, w, h);
      var png = c.toDataURL("image/png"), data = png.length < 180000 ? png : c.toDataURL("image/jpeg", 0.85);
      done({ logo: data, logoW: w, logoH: h });
    } catch (e) { toast("That website doesn't let other sites use its picture. Save the picture and upload it instead."); }
    if (typeof src !== "string") URL.revokeObjectURL(url);
  };
  img.onerror = function () { if (typeof src !== "string") URL.revokeObjectURL(url); toast("Couldn't read that picture"); };
  img.src = url;
}
function readLogo(file) {
  if (!/^image\//.test(file.type)) { toast("Choose a picture file"); return; }
  shrinkLogo(file, function (r) { Object.assign(brandDraft, r); renderAcct(); });
}
function saveBrand() {
  var d = brandDraft, name = val("br-name");
  if (!name) { toast("Enter the club's name"); return; }
  var branding = {};
  if (d.logo) { branding.logo = d.logo; branding.logoW = d.logoW; branding.logoH = d.logoH; }
  if (d.colour) branding.colour = d.colour;
  acct.busy = true; renderAcct();
  clubRef().update({ name: name, branding: branding }).then(function () { brandDraft = null; toast("Branding saved"); },
    function (e) { toast("Couldn't save (" + (e.code || e.message) + ")"); }).then(function () { acct.busy = false; renderAcct(); });
}
document.addEventListener("click", function (ev) {
  var b = ev.target.closest && ev.target.closest("[data-brand]"); if (!b || !brandDraft) return;
  ev.preventDefault();
  var k = b.getAttribute("data-brand");
  if (k === "no-logo") { brandDraft.logo = ""; brandDraft.logoW = brandDraft.logoH = 0; }
  else if (k === "no-colour") brandDraft.colour = "";
  else if (k === "reset") brandDraft = null;
  renderAcct();
});
document.addEventListener("submit", function (ev) {
  var f = ev.target.closest && ev.target.closest("[data-brand-form]"); if (!f) return;
  ev.preventDefault(); saveBrand();
});
document.addEventListener("input", function (ev) {
  if (!brandDraft || !ev.target) return;
  if (ev.target.id === "br-name") { brandDraft.name = ev.target.value; var t = document.querySelector(".brand-preview .club-title"); if (t) t.firstChild.textContent = ev.target.value || "Club name"; }
  if (ev.target.id === "br-colour") { brandDraft.colour = ev.target.value; var pv = document.querySelector(".brand-preview"); if (pv) { pv.style.background = ev.target.value; pv.style.color = textOn(ev.target.value); } }
});
document.addEventListener("change", function (ev) {
  if (ev.target && ev.target.id === "br-logo" && ev.target.files[0]) { readLogo(ev.target.files[0]); ev.target.value = ""; }
  if (ev.target && ev.target.id === "br-colour" && brandDraft) renderAcct();
});

/* ---------- sign-in, sign-up and join ---------- */
function googleSignIn() {
  var p = new firebase.auth.GoogleAuthProvider();
  p.setCustomParameters({ prompt: "select_account" });
  var redirect = standalone() || /Android|iPhone|iPad|iPod/.test(navigator.userAgent);
  (redirect ? auth.signInWithRedirect(p) : auth.signInWithPopup(p)).catch(function (e) {
    if (e && e.code === "auth/popup-closed-by-user") return;
    gate.err = errText(e); renderGate();
  });
}
function val(id) { var el = document.getElementById(id); return el ? el.value.trim() : ""; }
function gateBusy(p) {
  gate.busy = true; gate.err = ""; renderGate();
  return p.catch(function (e) { gate.err = errText(e); }).then(function () { gate.busy = false; if (gateShown()) renderGate(); });
}
function joinClub(u, code, name, inv) {
  var mref = fs.collection("clubs").doc(code).collection("members").doc(u.uid);
  return mref.get().then(function (s) { return s.exists; }, function () { return false; }).then(function (exists) {
    if (exists) return;
    return mref.set({ role: "user", email: String(u.email).toLowerCase(), name: name || u.displayName || "", joinedAt: new Date().toISOString(), invite: inv });
  }).then(function () {
    return fs.collection("users").doc(u.uid).set({ club: code, email: u.email, name: name || u.displayName || "" });
  });
}
/* ---------- sign in with an emailed link (no password) ---------- */
function linkSettings() { return { url: location.origin + (inviteId ? "/join/" + inviteId : "/"), handleCodeInApp: true }; }
function sendLink(email, name) {
  email = String(email || "").trim().toLowerCase();
  if (!email) { gate.err = "Enter your email address."; renderGate(); return; }
  lsSet(LINK_EMAIL, email); if (name) lsSet(LINK_NAME, name);
  gateBusy(auth.sendSignInLinkToEmail(email, linkSettings()).then(function () {
    gate.msg = "We've emailed a sign-in link to " + email + ". Open it on this phone to sign in. It can take a minute or two, so check your spam folder too.";
  }));
}
function cleanLinkUrl() { history.replaceState(null, "", location.pathname); }
function finishLink(email) {
  var href = linkHref || location.href;
  if (!auth.isSignInWithEmailLink(href)) return Promise.resolve();
  email = email || lsGet(LINK_EMAIL);
  if (!email) { linkHref = href; cleanLinkUrl(); return Promise.resolve(); } // ask for the email on the sign-in screen
  return auth.signInWithEmailLink(email, href).then(function (cred) {
    linkHref = null; cleanLinkUrl(); lsSet(LINK_EMAIL, null);
    var name = lsGet(LINK_NAME); lsSet(LINK_NAME, null);
    if (name && cred.user && !cred.user.displayName) return cred.user.updateProfile({ displayName: name }).catch(function () {});
  }, function (e) { linkHref = null; cleanLinkUrl(); gate.err = errText(e); });
}
function doSignUp() {
  var name = val("g-name"), pw = (document.getElementById("g-pw") || {}).value || "";
  if (!name) { gate.err = "Enter your name."; renderGate(); return; }
  gateBusy(auth.createUserWithEmailAndPassword(invite.email, pw).then(function (cred) {
    var u = cred.user;
    return u.updateProfile({ displayName: name }).then(function () {
      u.sendEmailVerification().catch(function () {});
      return acceptInvite(u, name);
    });
  }));
}
function doSignIn() {
  var email = val("g-email"), pw = (document.getElementById("g-pw") || {}).value || "";
  gateBusy(auth.signInWithEmailAndPassword(email, pw).then(function () {}));
}
function doForgot() {
  var email = val("g-email");
  gateBusy(auth.sendPasswordResetEmail(email).then(function () { gate.msg = "If there's an account for " + email + ", we've emailed it a link to set a new password."; gate.view = "signin"; }));
}

/* ---------- the sign-in screen ---------- */
function gateShown() { return document.body.classList.contains("gated"); }
function showGate(view) { gate.view = view || gate.view; document.body.classList.add("gated"); renderGate(); }
function hideGate() { document.body.classList.remove("gated"); var g = document.getElementById("gate"); if (g) g.innerHTML = ""; }
function renderGate() {
  var g = document.getElementById("gate"); if (!g) return;
  var v = gate.view, dis = gate.busy ? " disabled" : "", h = "";
  h += '<div class="gate-card' + (v === "super" ? " wide" : "") + '"><div class="gate-brand"><img src="/icons/icon-192.png" alt="" width="40" height="40"><h1>Fishing Match Manager</h1></div>';
  if (gate.msg) h += '<div class="banner">' + esc(gate.msg) + "</div>";
  if (gate.err) h += '<div class="banner warn" role="alert">' + esc(gate.err) + "</div>";
  var emailF = '<div class="field"><label for="g-email">Email</label><input type="email" id="g-email" autocomplete="email" required' + dis + "></div>";
  var pwF = function (auto) { return '<div class="field"><label for="g-pw">Password</label><input type="password" id="g-pw" autocomplete="' + auto + '" minlength="6" required' + dis + "></div>"; };
  if (v === "signin" && linkHref) {
    h += "<p>To finish signing in, enter the email address the link was sent to.</p>" +
      '<form data-gate="link-finish" class="gate-form">' + emailF + '<button class="btn primary big"' + dis + ">" + (gate.busy ? "Signing in…" : "Sign in") + "</button></form>";
  } else if (v === "signin") {
    h += '<form data-gate="signin" class="gate-form">' + emailF + pwF("current-password") +
      '<button class="btn primary big"' + dis + ">" + (gate.busy ? "Signing in…" : "Sign in") + "</button></form>" +
      (EMAIL_LINK ? '<div class="gate-alt"><button class="btn" type="button" data-gate-act="send-link"' + dis + '>Email me a sign-in link instead</button></div>' : "") +
      '<div class="gate-links"><button class="linkbtn" data-gate-go="forgot">Forgot password?</button></div>' +
      '<p class="small muted">New to your club\'s app? Ask your club admin to email you an invite. <button class="linkbtn" type="button" data-howto>How to join</button></p>';
  } else if (v === "invite") {
    h += "<p>You've been invited to join <b>" + esc(invite.clubName) + "</b>.</p>" +
      '<form data-gate="signup" class="gate-form"><div class="field"><label for="g-name">Your name</label><input type="text" id="g-name" autocomplete="name" required' + dis + "></div>" +
      '<div class="field"><label for="g-email">Email</label><input type="email" id="g-email" value="' + esc(invite.email) + '" readonly></div>' + pwF("new-password") +
      '<button class="btn primary big"' + dis + ">" + (gate.busy ? "Creating…" : "Create account") + "</button></form>" +
      (EMAIL_LINK ? '<div class="gate-alt"><button class="btn" type="button" data-gate-act="join-link"' + dis + ">Join without a password: email me a link</button></div>" : "") +
      '<div class="gate-links"><button class="linkbtn" data-gate-go="signin">I already have an account</button></div>';
  } else if (v === "joining") {
    h += gate.err ? "<p>Couldn't join <b>" + esc(invite && invite.clubName) + "</b> as <b>" + esc(me && me.email) + "</b>.</p>" +
      '<div class="gate-alt"><button class="btn primary" data-gate-act="join-retry"' + dis + '>Try again</button></div>' +
      '<div class="gate-links"><button class="linkbtn" data-gate-act="sign-out">Sign out</button></div>'
      : "<p>Joining <b>" + esc(invite && invite.clubName) + "</b>…</p>";
  } else if (v === "forgot") {
    h += '<p class="muted">Enter your email and we\'ll send a link to set a new password.</p><form data-gate="forgot" class="gate-form">' + emailF +
      '<button class="btn primary big"' + dis + '>Send link</button></form><div class="gate-links"><button class="linkbtn" data-gate-go="signin">Back to sign in</button></div>';
  } else if (v === "noclub" || v === "wrongacct") {
    if (v === "noclub" && me && !me.emailVerified) h += "<p>You're signed in as <b>" + esc(me.email) + "</b>. Please confirm your email address first: we'll email you a link. Open it, then come back and tap <b>I've confirmed it</b>.</p>" +
      '<div class="gate-alt"><button class="btn primary" data-gate-act="verify"' + dis + '>Send confirmation email</button><button class="btn" data-gate-act="reload">I\'ve confirmed it</button></div>' +
      '<div class="gate-links"><button class="linkbtn" data-gate-act="sign-out">Sign out</button></div>';
    else if (v === "noclub") h += "<p>You're signed in as <b>" + esc(me && me.email) + "</b>, but this account isn't in a club yet. Ask your club admin to email you an invite, then open the link in it.</p>";
    if (!(v === "noclub" && me && !me.emailVerified)) h += '<div class="gate-links"><button class="linkbtn" data-gate-act="sign-out">Sign out</button></div>';
  } else if (v === "super") {
    h += superConsole();
  }
  h += "</div>";
  g.innerHTML = h;
}
document.addEventListener("submit", function (ev) {
  var f = ev.target.closest && ev.target.closest("[data-gate]"); if (!f) return;
  ev.preventDefault();
  var k = f.getAttribute("data-gate");
  if (k === "signin") doSignIn(); else if (k === "signup") doSignUp(); else if (k === "forgot") doForgot();
  else if (k === "link-finish") { var em = val("g-email"); gateBusy(finishLink(em).then(function () { if (auth.currentUser) resolveClub(); })); }
});
document.addEventListener("click", function (ev) {
  var go = ev.target.closest && ev.target.closest("[data-gate-go]");
  if (go) { ev.preventDefault(); gate.view = go.getAttribute("data-gate-go"); gate.err = ""; gate.msg = ""; renderGate(); return; }
  var a = ev.target.closest && ev.target.closest("[data-gate-act]"); if (!a) return;
  ev.preventDefault();
  var k = a.getAttribute("data-gate-act");
  if (k === "google") googleSignIn();
  else if (k === "send-link") sendLink(val("g-email"));
  else if (k === "join-link") { var nm = val("g-name"); if (!nm) { gate.err = "Enter your name."; renderGate(); return; } sendLink(invite.email, nm); }
  else if (k === "join-retry" && me && invite) acceptInvite(me, me.displayName || lsGet(LINK_NAME));
  else if (k === "verify" && me) gateBusy(me.sendEmailVerification().then(function () { gate.msg = "Sent to " + me.email + ". Open the link in it, then tap I've confirmed it."; }));
  else if (k === "reload" && me) me.reload().then(function () { return me.getIdToken(true); }).then(function () { location.reload(); });
  else if (k === "sign-out") { lsSet(CLUB_KEY, null); auth.signOut().then(function () { location.href = "/"; }); }
});

/* ---------- Super User console: clubs and their admins (not the club screens) ---------- */
var sup = { open: null, adding: false, busy: false, link: null, details: {}, admins: {}, hasLegacy: null };
function loadClubs() {
  return fs.collection("clubs").limit(500).get().then(function (snap) {
    allClubs = snap.docs.map(function (d) { var o = d.data(); o.code = d.id; return o; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
  });
}
var adminsUnsub = null;
function openSupClub(code) {
  sup.open = sup.open === code ? null : code; sup.link = null;
  if (adminsUnsub) { adminsUnsub(); adminsUnsub = null; }
  if (sup.open) {
    clubRef(code).collection("private").doc("details").get().then(function (d) { sup.details[code] = d.exists ? d.data() : {}; renderGate(); }, function () {});
    adminsUnsub = clubRef(code).collection("members").where("role", "==", "admin").onSnapshot(function (snap) {
      sup.admins[code] = snap.docs.map(function (d) { var o = d.data(); o.uid = d.id; return o; }).sort(function (a, b) { return String(a.name || a.email).localeCompare(String(b.name || b.email)); });
      renderGate();
    }, function () {});
    if (sup.hasLegacy === null) fs.collection("matches").limit(1).get().then(function (q) { sup.hasLegacy = !q.empty; renderGate(); }, function () { sup.hasLegacy = false; });
  }
  renderGate();
}
function setupMail(n) {
  var body = "Hi " + (n.name || "there") + ",\n\nYou're an admin for " + n.club + " on Fishing Match Manager.\n\n" + (n.reset ? "Set a new password here (it works once, within about an hour):\n" : "Set your password here:\n") + n.link +
    "\n\nThen sign in at " + location.origin + "/ with " + n.email + ". From the Anglers tab you can add your anglers and invite them.\n";
  return "mailto:" + encodeURIComponent(n.email) + "?subject=" + encodeURIComponent("Your " + n.club + " admin account") + "&body=" + encodeURIComponent(body);
}
function linkBox(n) {
  return '<div class="sup-link"><p><b>Send ' + esc(n.name) + " their link to " + (n.reset ? "sign in" : "set a password") + ".</b> " + (n.reset ? "It lets them set a new password, then sign in. " : "") + "It works once and expires after about an hour, so send it now.</p>" +
    '<div class="row"><a class="btn primary" href="' + esc(setupMail(n)) + '">Email it to ' + esc(n.name) + "</a>" +
    '<button class="btn" type="button" data-sup="copy-link">Copy link</button><button class="linkbtn" type="button" data-sup="done-link">Done</button></div></div>';
}
function superConsole() {
  var dis = sup.busy ? " disabled" : "", h = "";
  h += '<div class="station-head"><h2>Clubs</h2><span class="aside">' + allClubs.length + " club" + (allClubs.length === 1 ? "" : "s") + " · Super User</span></div>";
  if (sup.link && sup.link.isNewClub) h += linkBox(sup.link);
  if (sup.adding) {
    h += '<form data-sup-form="add-club" class="gate-form sup-box"><div class="station-head"><h3>Add New Club</h3></div>' +
      '<div class="field"><label for="nc-name">Club name</label><input type="text" id="nc-name" required maxlength="80"' + dis + "></div>" +
      '<div class="field"><label for="nc-addr">Address</label><textarea id="nc-addr" rows="3" maxlength="300"' + dis + "></textarea></div>" +
      '<div class="field"><label for="nc-cname">Main contact</label><input type="text" id="nc-cname" required maxlength="80" autocomplete="off"' + dis + "></div>" +
      '<div class="field"><label for="nc-cemail">Main contact\'s email</label><input type="email" id="nc-cemail" required autocomplete="off"' + dis + "></div>" +
      '<p class="small muted">The main contact becomes the club\'s first admin. You\'ll get a link to send them to set their password.</p>' +
      '<div class="row"><button class="btn primary"' + dis + ">" + (sup.busy ? "Adding…" : "Add club") + '</button><button class="btn" type="button" data-sup="cancel-add">Cancel</button></div></form>';
  } else h += '<div class="row"><button class="btn primary" type="button" data-sup="start-add">Add New Club</button></div>';
  if (!allClubs.length) h += '<p class="muted">No clubs yet.</p>';
  h += '<div class="sup-list">' + allClubs.map(function (c) {
    var open = sup.open === c.code, out = '<div class="sup-club' + (open ? " open" : "") + '"><button class="sup-head" type="button" data-sup="toggle" data-code="' + esc(c.code) + '" aria-expanded="' + open + '"><b>' + esc(c.name) + '</b><span class="muted small">' + esc(c.code) +
      (c.createdAt && c.createdAt.toDate ? " · added " + esc(c.createdAt.toDate().toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })) : "") + "</span></button>";
    if (open) {
      var d = sup.details[c.code] || {}, admins = sup.admins[c.code];
      out += '<div class="sup-body">';
      out += '<form data-sup-form="details" class="gate-form"><h3>Club details</h3>' +
        '<div class="field"><label for="ed-name">Club name</label><input type="text" id="ed-name" maxlength="80" value="' + esc(c.name) + '"' + dis + "></div>" +
        '<div class="field"><label for="ed-addr">Address</label><textarea id="ed-addr" rows="3" maxlength="300"' + dis + ">" + esc(d.address || "") + "</textarea></div>" +
        '<div class="field"><label for="ed-cname">Main contact</label><input type="text" id="ed-cname" maxlength="80" value="' + esc(d.contactName || "") + '"' + dis + "></div>" +
        '<div class="field"><label for="ed-cemail">Main contact\'s email</label><input type="email" id="ed-cemail" value="' + esc(d.contactEmail || "") + '"' + dis + "></div>" +
        '<div class="row"><button class="btn"' + dis + ">Save details</button>" +
        (d.contactEmail ? '<button class="btn" type="button" data-sup="send-link" data-email="' + esc(d.contactEmail) + '" data-name="' + esc(d.contactName || "") + '"' + dis + ">Send email/link to " + esc(d.contactName || d.contactEmail) + "</button>" : "") + "</div></form>";
      out += "<h3>Admins</h3>";
      if (sup.link && !sup.link.isNewClub && sup.link.code === c.code) out += linkBox(sup.link);
      if (!admins) out += '<p class="muted small">Loading…</p>';
      else if (!admins.length) out += '<p class="muted">No admins. Add one below.</p>';
      else out += '<ul class="org-list">' + admins.map(function (a) {
        var k = "unadmin-" + a.uid;
        return "<li><span>" + esc(a.name || a.email) + ' <span class="muted small">' + esc(a.email) + "</span></span>" +
          '<span class="row"><button class="btn sm" type="button" data-sup="send-link" data-email="' + esc(a.email) + '" data-name="' + esc(a.name || "") + '"' + dis + ">Send email/link</button>" +
          '<button class="btn sm danger' + (armed(k) ? " confirm" : "") + '" type="button" data-sup="unadmin" data-uid="' + esc(a.uid) + '"' + dis + ">" + (armed(k) ? "Tap again" : "Remove as admin") + "</button></span></li>";
      }).join("") + "</ul>";
      out += '<form data-sup-form="add-admin" class="row sup-add"><input type="text" id="aa-name" placeholder="Name" aria-label="New admin\'s name" maxlength="80" required' + dis + '>' +
        '<input type="email" id="aa-email" placeholder="Email" aria-label="New admin\'s email" required autocomplete="off"' + dis + '><button class="btn"' + dis + ">" + (sup.busy ? "Adding…" : "Add admin") + "</button></form>";
      out += '<p class="small muted">Removing an admin keeps them in the club as an ordinary member.</p>';
      if (sup.hasLegacy) out += '<h3>Original data</h3><p class="small">Copy the anglers, waters and matches from before clubs existed into ' + esc(c.name) + '. Records with the same id are overwritten; the originals stay as they are.</p>' +
        '<div class="row"><button class="btn' + (armed("legacy-" + c.code) ? " confirm" : "") + '" type="button" data-sup="legacy" data-code="' + esc(c.code) + '"' + dis + ">" + (armed("legacy-" + c.code) ? "Tap again to copy" : "Copy original data into this club") + "</button></div>";
      out += supBrandForm(c, dis);
      out += "</div>";
    }
    return out + "</div>";
  }).join("") + "</div>";
  h += '<div class="gate-links"><span class="small muted">' + esc(me && me.email) + '</span><span class="row"><button class="linkbtn" type="button" data-howto>How to</button><button class="linkbtn" data-gate-act="sign-out">Sign out</button></span></div>';
  return h;
}
function supCall(fn, data) { sup.busy = true; renderGate(); return fns.httpsCallable(fn)(data).then(function (r) { return r.data || {}; }).finally(function () { sup.busy = false; renderGate(); }); }
function addClub() {
  var data = { name: val("nc-name"), address: val("nc-addr"), contactName: val("nc-cname"), contactEmail: val("nc-cemail").toLowerCase() };
  supCall("createClub", data).then(function (r) {
    sup.adding = false;
    if (r.setupLink) sup.link = { isNewClub: true, code: r.code, club: data.name, name: data.contactName, email: data.contactEmail, link: r.setupLink };
    else toast(data.name + " added. " + data.contactName + " already has an account, so they can sign in now.");
    return loadClubs().then(function () { renderGate(); });
  }).catch(function (e) { toast("Couldn't add the club: " + errText(e)); });
}
function addAdmin(code) {
  var c = allClubs.find(function (x) { return x.code === code; }) || {};
  var data = { code: code, name: val("aa-name"), email: val("aa-email").toLowerCase() };
  supCall("addClubAdmin", data).then(function (r) {
    if (r.setupLink) sup.link = { code: code, club: c.name, name: data.name, email: data.email, link: r.setupLink };
    else toast(data.name + " is now an admin and can sign in with their existing password.");
    renderGate();
  }).catch(function (e) { toast("Couldn't add the admin: " + errText(e)); });
}
function sendAdminLink(code, email, name) {
  var c = allClubs.find(function (x) { return x.code === code; }) || {};
  supCall("adminLink", { code: code, email: email }).then(function (r) {
    sup.link = { code: code, club: c.name, name: name || r.name || email, email: email, link: r.link, reset: true };
    renderGate();
  }).catch(function (e) { toast("Couldn't make the link: " + errText(e)); });
}
/* Super User: a club's logo and colour (club admins can change these too) */
var supBrand = null; // { code, logo, logoW, logoH, colour }
function supBrandForm(c, dis) {
  if (!supBrand || supBrand.code !== c.code) supBrand = Object.assign({ code: c.code }, brandOf(c));
  var d = supBrand, col = d.colour || BRAND_DEFAULT;
  return '<h3>Branding</h3><div class="brand-preview" style="background:' + esc(col) + ";color:" + textOn(col) + '">' + (d.logo ? '<img class="club-logo" src="' + esc(d.logo) + '" alt="">' : "") +
      '<span class="club-title">' + esc(c.name) + "<small>Fishing Match Manager</small></span></div>" +
    '<form data-sup-form="brand" class="gate-form">' +
    '<div class="field"><label>Logo</label><div class="row"><label class="btn">' + (d.logo ? "Change logo" : "Upload logo") + '<input type="file" id="sb-logo" accept="image/*" hidden></label>' +
      (d.logo ? '<button class="btn" type="button" data-sup="sb-no-logo">Remove logo</button>' : "") + "</div>" +
      '<div class="row sup-add"><input type="url" id="sb-logo-url" placeholder="Or paste the logo\'s web address" aria-label="Logo web address"' + dis + '><button class="btn" type="button" data-sup="sb-url"' + dis + ">Use it</button></div></div>" +
    '<div class="field"><label for="sb-colour">Club colour</label><div class="row"><input type="color" id="sb-colour" value="' + esc(col) + '"' + dis + '>' +
      '<input type="text" id="sb-hex" value="' + esc(col) + '" maxlength="7" aria-label="Colour code" style="max-width:7.5em"' + dis + '>' +
      (d.colour ? '<button class="btn" type="button" data-sup="sb-no-colour">Standard green</button>' : "") + "</div></div>" +
    '<div class="row"><button class="btn primary"' + dis + ">" + (sup.busy ? "Saving…" : "Save branding") + "</button></div></form>";
}
function saveSupBrand(code) {
  var d = supBrand, branding = {};
  if (!d || d.code !== code) return;
  if (d.logo) { branding.logo = d.logo; branding.logoW = d.logoW; branding.logoH = d.logoH; }
  if (d.colour) branding.colour = d.colour;
  sup.busy = true; renderGate();
  clubRef(code).update({ branding: branding }).then(function () { supBrand = null; return loadClubs(); })
    .then(function () { toast("Branding saved"); }, function (e) { toast("Couldn't save (" + (e.code || e.message) + ")"); })
    .then(function () { sup.busy = false; renderGate(); });
}
document.addEventListener("change", function (ev) {
  var t = ev.target; if (!t || !supBrand) return;
  if (t.id === "sb-logo" && t.files[0]) { var f = t.files[0]; t.value = ""; shrinkLogo(f, function (r) { Object.assign(supBrand, r); renderGate(); }); }
  if (t.id === "sb-colour") { supBrand.colour = t.value; renderGate(); }
  if (t.id === "sb-hex") { var v = t.value.trim(); if (v[0] !== "#") v = "#" + v; if (/^#[0-9a-f]{6}$/i.test(v)) { supBrand.colour = v.toLowerCase(); renderGate(); } else toast("Enter a colour code like #2E709B"); }
});
function saveDetails(code) {
  var name = val("ed-name");
  if (!name) { toast("Enter the club's name"); return; }
  var det = { address: val("ed-addr"), contactName: val("ed-cname"), contactEmail: val("ed-cemail").toLowerCase() };
  sup.busy = true; renderGate();
  Promise.all([clubRef(code).update({ name: name }), clubRef(code).collection("private").doc("details").set(det)])
    .then(function () { sup.details[code] = det; return loadClubs(); }).then(function () { toast("Saved"); }, function (e) { toast("Couldn't save (" + (e.code || e.message) + ")"); })
    .then(function () { sup.busy = false; renderGate(); });
}
var LEGACY = ["anglers", "waters", "matches"];
function copyLegacy(code) {
  var got = {}, c = allClubs.find(function (x) { return x.code === code; }) || {};
  sup.busy = true; renderGate();
  Promise.all(LEGACY.map(function (col) { return fs.collection(col).get().then(function (s) { got[col] = s.docs; }); })).then(function () {
    var writes = [];
    LEGACY.forEach(function (col) { got[col].forEach(function (d) { writes.push([col, d.id, d.data()]); }); });
    if (!writes.length) { toast("There's no original data to copy."); return; }
    var chunks = []; for (var i = 0; i < writes.length; i += 400) chunks.push(writes.slice(i, i + 400));
    return Promise.all(chunks.map(function (ch) { var b = fs.batch(); ch.forEach(function (w) { b.set(clubRef(code).collection(w[0]).doc(w[1]), w[2]); }); return b.commit(); }))
      .then(function () { toast("Copied " + got.anglers.length + " anglers, " + got.waters.length + " waters and " + got.matches.length + " matches into " + c.name + ". The originals are untouched."); });
  }).catch(function (e) { toast("Copy failed (" + (e.code || e.message) + ")"); }).then(function () { sup.busy = false; renderGate(); });
}
function armSup(k) { arm(k); renderGate(); setTimeout(renderGate, 4100); }
document.addEventListener("click", function (ev) {
  var b = ev.target.closest && ev.target.closest("[data-sup]"); if (!b) return;
  ev.preventDefault();
  var code = b.getAttribute("data-code"), uid = b.getAttribute("data-uid");
  switch (b.getAttribute("data-sup")) {
    case "start-add": sup.adding = true; sup.link = null; renderGate(); break;
    case "cancel-add": sup.adding = false; renderGate(); break;
    case "toggle": openSupClub(code); break;
    case "copy-link": if (sup.link) copyText(sup.link.link, "Link copied"); break;
    case "done-link": sup.link = null; renderGate(); break;
    case "send-link": sendAdminLink(sup.open, b.getAttribute("data-email"), b.getAttribute("data-name")); break;
    case "unadmin":
      if (!armed("unadmin-" + uid)) return armSup("unadmin-" + uid); ui.armed = null;
      clubRef(sup.open).collection("members").doc(uid).update({ role: "user" }).then(function () { toast("Removed as admin. They're still a member."); }, function (e) { toast("Couldn't change it (" + e.code + ")"); });
      break;
    case "legacy": if (!armed("legacy-" + code)) return armSup("legacy-" + code); ui.armed = null; copyLegacy(code); break;
    case "sb-no-logo": if (supBrand) { supBrand.logo = ""; supBrand.logoW = supBrand.logoH = 0; renderGate(); } break;
    case "sb-no-colour": if (supBrand) { supBrand.colour = ""; renderGate(); } break;
    case "sb-url": var u = val("sb-logo-url"); if (!/^https:\/\//.test(u)) { toast("Paste a web address starting https://"); break; }
      shrinkLogo(u, function (r) { if (supBrand) { Object.assign(supBrand, r); renderGate(); } }); break;
  }
});
document.addEventListener("submit", function (ev) {
  var f = ev.target.closest && ev.target.closest("[data-sup-form]"); if (!f) return;
  ev.preventDefault();
  var k = f.getAttribute("data-sup-form");
  if (k === "add-club") addClub(); else if (k === "add-admin") addAdmin(sup.open); else if (k === "details") saveDetails(sup.open); else if (k === "brand") saveSupBrand(sup.open);
});

/* ---------- club admins: members ---------- */
/* ---------- your own details (name and phone), kept on your member record ---------- */
var myMember = null, meDraft = null, myContact = null;
// Your entry on the Anglers tab (matched by email), so your phone number stays the same in both places.
// The database only shows it to you once your email address is confirmed.
function loadMyContact() {
  myContact = null;
  if (!me || !me.emailVerified || !clubCode) return;
  clubRef().collection("contacts").where("email", "==", String(me.email).toLowerCase()).limit(1).get().then(function (snap) {
    if (snap.empty) return;
    myContact = { id: snap.docs[0].id, phone: snap.docs[0].data().phone || "" };
    if (meDraft && !meDraft.dirty) meDraft = null;
    if (acct.panel) renderAcct();
  }, function () {});
}
function myPhone() { return myContact ? myContact.phone : (myMember && myMember.phone) || ""; }
function detailsForm() {
  var d = meDraft || (meDraft = { name: (myMember && myMember.name) || (me && me.displayName) || "", phone: myPhone() });
  var dis = acct.busy ? " disabled" : "";
  return '<section class="station"><div class="station-head"><h3>Your details</h3><span class="aside">Only your club\'s admins can see your phone number</span></div>' +
    '<form data-me-form class="gate-form">' +
    '<div class="field"><label for="me-name">Name</label><input type="text" id="me-name" data-me="name" maxlength="80" autocomplete="name" required value="' + esc(d.name) + '"' + dis + "></div>" +
    '<div class="field"><label for="me-email">Email</label><input type="email" id="me-email" value="' + esc(me && me.email) + '" readonly></div>' +
    '<div class="field"><label for="me-phone">Phone number</label><input type="tel" id="me-phone" data-me="phone" maxlength="30" autocomplete="tel" value="' + esc(d.phone) + '"' + dis + "></div>" +
    '<div class="row"><button class="btn primary"' + dis + ">" + (acct.busy ? "Saving…" : "Save details") + "</button></div></form></section>";
}
function memberPhone(m) {
  for (var id in contacts) if (contacts[id] && contacts[id].email === String(m.email || "").toLowerCase()) return contacts[id].phone || "";
  return m.phone || "";
}
function saveDetails() {
  if (!me || !myMember || !meDraft) return;
  var name = String(meDraft.name || "").trim().slice(0, 80), phone = String(meDraft.phone || "").trim().slice(0, 30);
  if (!name) { toast("Enter your name"); return; }
  acct.busy = true; renderAcct();
  var del = firebase.firestore.FieldValue.delete();
  clubRef().collection("members").doc(me.uid).update({ name: name, phone: phone || del })
    .then(function () {
      fs.collection("users").doc(me.uid).update({ name: name }).catch(function () {});
      if (myContact && myContact.phone !== phone) {
        var cid = myContact.id;
        clubRef().collection("contacts").doc(cid).update({ phone: phone || del })
          .then(function () { if (myContact && myContact.id === cid) myContact.phone = phone; }, function () {});
      }
      return me.updateProfile({ displayName: name }).catch(function () {});
    })
    .then(function () { meDraft = null; toast("Your details are saved"); }, function (e) { toast("Couldn't save (" + (e.code || e.message) + ")"); })
    .then(function () { acct.busy = false; renderAcct(); });
}
document.addEventListener("input", function (ev) { var k = ev.target && ev.target.getAttribute && ev.target.getAttribute("data-me"); if (k && meDraft) { meDraft[k] = ev.target.value; meDraft.dirty = true; } });
document.addEventListener("submit", function (ev) { var f = ev.target.closest && ev.target.closest("[data-me-form]"); if (!f) return; ev.preventDefault(); saveDetails(); });

function setRole(uid, r) { clubRef().collection("members").doc(uid).update({ role: r }).catch(function (e) { toast("Couldn't change it (" + e.code + ")"); }); }
function removeMember(uid) { clubRef().collection("members").doc(uid).delete().catch(function (e) { toast("Couldn't remove (" + e.code + ")"); }); }

/* ---------- time-up alerts (web push) ---------- */
function swReg() { return navigator.serviceWorker.register("/firebase-messaging-sw.js"); }
function saveToken(tok) {
  var old = lsGet(TOKEN_KEY);
  var plat = isIos() ? "ios" : /Android/.test(navigator.userAgent) ? "android" : "other";
  var p = fs.collection("pushTokens").doc(tok).set({ token: tok, createdAt: new Date().toISOString(), platform: plat, club: clubCode });
  if (old && old !== tok) fs.collection("pushTokens").doc(old).delete().catch(function () {});
  lsSet(TOKEN_KEY, tok);
  return p;
}
function enableAlerts() {
  var sup = alertSupport();
  if (sup !== "ok") { acct.panel = true; renderAcct(); return; }
  acct.busy = true; renderAcct();
  Notification.requestPermission().then(function (perm) {
    if (perm !== "granted") throw new Error("blocked");
    return swReg();
  }).then(function (reg) {
    return firebase.messaging().getToken({ vapidKey: CFG.vapidKey, serviceWorkerRegistration: reg });
  }).then(function (tok) {
    if (!tok) throw new Error("no token");
    saveToken(tok).catch(function () {});
    toast("Alerts on. This phone will be told at all out.");
  }).catch(function (e) {
    if (e && e.message === "blocked") toast("Notifications are blocked for Fishing Match Manager. Allow them in your phone's settings, then try again.");
    else toast("Couldn't turn on alerts (" + (e.code || e.message || e) + ")");
  }).then(function () { acct.busy = false; renderAcct(); });
}
function disableAlerts() {
  var tok = lsGet(TOKEN_KEY);
  lsSet(TOKEN_KEY, null);
  if (tok) fs.collection("pushTokens").doc(tok).delete().catch(function () {});
  try { firebase.messaging().deleteToken().catch(function () {}); } catch (e) {}
  toast("Alerts off for this phone"); renderAcct();
}
function refreshToken() {
  if (!clubCode || !lsGet(TOKEN_KEY) || alertSupport() !== "ok" || Notification.permission !== "granted") return;
  swReg().then(function (reg) { return firebase.messaging().getToken({ vapidKey: CFG.vapidKey, serviceWorkerRegistration: reg }); })
    .then(function (tok) { if (tok) saveToken(tok).catch(function () {}); }).catch(function () {});
}
function alertsOn() { return !!lsGet(TOKEN_KEY) && "Notification" in window && Notification.permission === "granted"; }

/* ---------- backup and import (this club only) ---------- */
var COLS = ["anglers", "waters", "matches"];
function downloadBackup() {
  var out = { club: clubCode };
  COLS.forEach(function (c) { out[c] = {}; state[c].forEach(function (d) { var o = Object.assign({}, d); delete o.id; out[c][d.id] = o; }); });
  var blob = new Blob([JSON.stringify(out, null, 1)], { type: "application/json" });
  var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "fishing-match-manager-" + clubCode.toLowerCase() + "-backup-" + today() + ".json";
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
}
function importFile(file) {
  var rd = new FileReader();
  rd.onload = function () {
    var data; try { data = JSON.parse(rd.result); } catch (e) { toast("That file isn't a Fishing Match Manager backup"); return; }
    var writes = [];
    COLS.forEach(function (c) { var g = data[c] || {}; Object.keys(g).forEach(function (id) { if (/^[A-Za-z0-9_-]{1,100}$/.test(id) && g[id] && typeof g[id] === "object") writes.push([c, id, g[id]]); }); });
    if (!writes.length) { toast("Nothing to import in that file"); return; }
    var chunks = []; for (var i = 0; i < writes.length; i += 400) chunks.push(writes.slice(i, i + 400));
    Promise.all(chunks.map(function (ch) { var b = fs.batch(); ch.forEach(function (w) { b.set(clubRef().collection(w[0]).doc(w[1]), w[2]); }); return b.commit(); }))
      .then(function () { var n = {}; writes.forEach(function (w) { n[w[0]] = (n[w[0]] || 0) + 1; }); toast("Imported " + (n.anglers || 0) + " anglers, " + (n.waters || 0) + " waters, " + (n.matches || 0) + " matches"); },
            function (e) { toast("Import failed (" + (e.code || e.message) + ")"); });
  };
  rd.readAsText(file);
}

/* ---------- account bar and club panel ---------- */
var ROLE_NAME = { super: "Super User", admin: "Club Admin", match: "Match Admin", user: "Member" };
var ROLE_ORDER = { admin: 1, match: 2, user: 3 };
function renderAcct() {
  var bar = document.getElementById("acct"), panel = document.getElementById("acct-panel");
  if (!bar || !panel || !clubCode) return;
  var sup = alertSupport(), on = alertsOn(), admin = role === "admin" || role === "super", h = "";
  h += '<span class="who"><b>' + esc((club && club.name) || clubCode) + "</b>" + (me ? " · " + esc(me.displayName || me.email) + " · " + (ROLE_NAME[role] || "Viewer") : " · results") + "</span>";
  if (on) h += '<button class="btn sm on" type="button" data-acct="alerts-off">Alerts on</button>';
  else h += '<button class="btn sm" type="button" data-acct="alerts-on"' + (acct.busy ? " disabled" : "") + ">" + (acct.busy ? "Turning on…" : "Get time-up alerts") + "</button>";
  h += '<button class="btn sm' + (acct.panel ? " on" : "") + '" type="button" data-acct="panel" aria-expanded="' + acct.panel + '">' + (role === "super" ? "Clubs" : admin ? "Club" : "Edit details") + "</button>";
  h += '<button class="btn sm" type="button" data-howto>How to</button>';
  h += me ? '<button class="btn sm" type="button" data-acct="sign-out">Sign out</button>' : '<button class="btn sm primary" type="button" data-acct="sign-in">Sign in</button>';
  bar.innerHTML = h;

  panel.hidden = !acct.panel;
  if (!acct.panel) { panel.innerHTML = ""; return; }
  var p = "";
  if (me && myMember) p += detailsForm();
  if (me && !me.emailVerified && (role === "admin" || role === "match")) p += '<div class="banner warn">Confirm your email address to make changes. <button class="linkbtn" type="button" data-acct="verify">Send the email again</button></div>';
  if (admin) {
    p += '<section class="station"><div class="station-head"><h3>' + esc((club && club.name) || "") + '</h3><span class="aside">Club code <b>' + esc(clubCode) + "</b></span></div>" +
      '<p>Invite anglers from the <a href="#anglers">Anglers</a> tab: add their email, then tap <b>Invite</b>. Only members can see the club\'s results.</p></section>';
    p += brandForm();
    p += '<section class="station"><div class="station-head"><h3>Members</h3><span class="aside">Match Admins run matches and look after anglers. Club Admins can also change waters, branding and members.</span></div><ul class="org-list">' +
      (members.length ? members.map(function (m) {
        var self = me && m.uid === me.uid;
        return "<li><span>" + esc(m.name || m.email) + ' <span class="muted small">' + esc(m.email) + (memberPhone(m) ? " · " + esc(memberPhone(m)) : "") + "</span>" + (self ? " · <b>" + esc(ROLE_NAME[m.role] || "Member") + "</b>" : "") + '</span><span class="row">' +
          (self ? "" : '<select data-acct-role data-uid="' + esc(m.uid) + '" aria-label="' + esc(m.name || m.email) + ' role">' +
            [["user", "Member"], ["match", "Match Admin"], ["admin", "Club Admin"]].map(function (o) { return '<option value="' + o[0] + '"' + ((m.role || "user") === o[0] ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") + "</select>" +
            '<button class="btn sm danger' + (armed("rm-" + m.uid) ? " confirm" : "") + '" type="button" data-acct="rm" data-uid="' + esc(m.uid) + '">' + (armed("rm-" + m.uid) ? "Tap again" : "Remove") + "</button>") + "</span></li>";
      }).join("") : '<li class="muted">No members yet.</li>') + "</ul></section>";
    p += '<section class="station"><div class="station-head"><h3>Backup</h3></div><div class="row"><button class="btn" type="button" data-acct="backup">Download backup</button>' +
      '<label class="btn">Import backup<input type="file" accept="application/json,.json" id="import-file" hidden></label></div>' +
      '<p class="muted">Import adds or replaces anglers, waters and matches with the same ids in this club. Nothing else is deleted.</p></section>';
  }
  p += '<section class="station"><div class="station-head"><h3>Time-up alerts</h3></div>';
  if (sup === "ios-install") p += "<p>On iPhone, alerts only work from the Home Screen app (iOS 16.4 or later). Tap the Share button, choose <b>Add to Home Screen</b>, open Match Manager from your Home Screen, then tap <b>Get time-up alerts</b>.</p>";
  else if (sup === "not-set-up") p += "<p>Alerts aren't set up on this site yet.</p>";
  else if (sup === "none") p += "<p>This browser can't receive alerts. Try Chrome on Android, or the Home Screen app on iPhone.</p>";
  else p += "<p>" + (on ? "This phone will get a notification at all out, even when locked." : "Tap <b>Get time-up alerts</b> and allow notifications. This phone will then be told at all out, even when locked.") +
    " Silent mode or a Focus can still mute it, so set a phone alarm as well.</p>";
  p += "</section>";
  panel.innerHTML = p;
}
// Going to another tab closes the club panel.
window.addEventListener("hashchange", function () { if (acct.panel) { acct.panel = false; renderAcct(); } });
document.addEventListener("click", function (ev) { var t = ev.target.closest && ev.target.closest("header.top [data-tab]"); if (t && acct.panel) { acct.panel = false; renderAcct(); } });
function armPanel(k) { arm(k); renderAcct(); setTimeout(renderAcct, 4100); }
document.addEventListener("click", function (ev) {
  var b = ev.target.closest && ev.target.closest("[data-acct]"); if (!b) return;
  var uid = b.getAttribute("data-uid");
  switch (b.getAttribute("data-acct")) {
    case "sign-in": gate.view = "signin"; gate.err = ""; showGate(); break;
    case "sign-out": auth.signOut().then(function () { location.href = "/"; }); break;
    case "alerts-on": enableAlerts(); break;
    case "alerts-off": disableAlerts(); break;
    case "panel": acct.panel = !acct.panel; meDraft = null; renderAcct(); break;
    case "verify": if (me) me.sendEmailVerification().then(function () { toast("Sent. Open the link, then reload this page."); }, function (e) { toast(errText(e)); }); break;
    case "role": setRole(uid, b.getAttribute("data-role")); break;
    case "rm": if (!armed("rm-" + uid)) return armPanel("rm-" + uid); ui.armed = null; removeMember(uid); break;
    case "backup": downloadBackup(); break;
  }
});
document.addEventListener("change", function (ev) {
  if (ev.target && ev.target.hasAttribute && ev.target.hasAttribute("data-acct-role")) { setRole(ev.target.getAttribute("data-uid"), ev.target.value); return; }
  if (ev.target && ev.target.id === "import-file" && ev.target.files[0]) { importFile(ev.target.files[0]); ev.target.value = ""; }
});
boot();

/* ---------- How to: a guide for each role ---------- */
var HOWTO = [
  { id: "member", title: "Anglers (members)", body:
    "<h4>Joining your club</h4><ol><li>Your club admin adds your email and taps <b>Invite</b>. You get an email with a personal link.</li>" +
    "<li>Open the link, enter your name, then " + (EMAIL_LINK ? "either <b>create a password</b> or tap <b>Join without a password: email me a link</b> and open the link we send you." : "choose a password and tap <b>Create account</b>.") + "</li></ol>" +
    "<p>The invite only works for the email it was sent to, and only once. You can't sign up without one: only the anglers your club names can get in.</p>" +
    "<h4>Signing in later</h4><p>Use your email and password." + (EMAIL_LINK ? " Or tap <b>Email me a sign-in link instead</b> and open the link on the same phone. If you open it somewhere else, it asks for your email first." : " Forgotten it? Tap <b>Forgot password?</b> and we'll email you a link to set a new one.") + "</p>" +
    "<h4>Your details</h4><p>Tap <b>Edit details</b> to change your name or add your phone number. Only your club's admins can see your number.</p>" +
    "<h4>What you can see</h4><p>The <b>Results</b> tab: every finished match for your club, searchable, with a PDF of each. You can't change anything.</p>" +
    "<h4>Time-up alerts</h4><p>Tap <b>Get time-up alerts</b> and allow notifications. On iPhone, first add the app to your Home Screen (Share, then Add to Home Screen) and open it from there.</p>" },
  { id: "match", title: "Match Admins", body:
    "<p>Match Admins run match day and look after the anglers list. They can't change waters and pegs, branding or members.</p>" +
    "<h4>Running a match</h4><ol><li><b>Match day</b>: choose the water and date, then tick who's fishing. Leave out any pegs you don't want in this match.</li>" +
    "<li>Tap <b>Draw pegs for …</b> to give each angler a random peg.</li><li>At the bottom of the page, tap <b>Start timer: all in now</b>. Phones with alerts on are told at all out.</li>" +
    "<li>Enter each weight in <b>lb, oz and dr</b>, or tick DNW for anyone who didn't weigh.</li><li>Tap <b>Finish match and save results</b>. The results appear in weight order.</li></ol>" +
    "<h4>Results</h4><p>Each finished match has a <b>PDF</b> button and a ready-made <b>Facebook post</b> to copy. If a weight was wrong, tap <b>Reopen to correct weights</b>.</p>" +
    "<h4>Anglers</h4><p>Add anglers with their email and contact number, then tap <b>Invite</b> to email them their link from your own email app. " +
    "<b>Import a list of anglers</b> takes one per line: name, email, number (paste from a spreadsheet or choose a CSV file).</p>" },
  { id: "admin", title: "Club Admins", body:
    "<p>Club Admins can do everything a Match Admin can, plus the club's set-up.</p>" +
    "<h4>Waters and pegs</h4><p>On <b>Waters</b>, add each lake or river with its number of pegs. Tap a peg to take it out of every draw there, and tap again to bring it back.</p>" +
    "<h4>Members and roles</h4><p>Tap <b>Club</b>, then use the dropdown beside each member: <b>Member</b> (results only), <b>Match Admin</b> or <b>Club Admin</b>. Remove takes them out of the club.</p>" +
    "<h4>Branding</h4><p>Under <b>Club</b>, <b>Club branding</b> sets the club name, logo and colour. Everyone in the club sees it in the top bar, the buttons and the results PDF.</p>" +
    "<h4>Backup</h4><p><b>Download backup</b> saves the club's anglers, waters and matches to a file.</p>" }
];
function howtoOrder() {
  var first = role === "super" || isSuper || role === "admin" ? "admin" : role === "match" ? "match" : "member";
  return [first];
}
function openHowto() {
  var el = document.getElementById("howto");
  if (!el) { el = document.createElement("div"); el.id = "howto"; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", "How to"); document.body.appendChild(el); }
  var open = howtoOrder()[0];
  el.innerHTML = '<div class="howto-card"><div class="station-head"><h2>How to use Fishing Match Manager</h2><button class="btn sm" type="button" data-howto-close>Close</button></div>' +
    HOWTO.map(function (s) { return "<details" + (s.id === open ? " open" : "") + "><summary>" + s.title + "</summary><div class=\"howto-body\">" + s.body + "</div></details>"; }).join("") + "</div>";
  el.hidden = false; document.body.classList.add("howto-open");
}
function closeHowto() { var el = document.getElementById("howto"); if (el) el.hidden = true; document.body.classList.remove("howto-open"); }
document.addEventListener("click", function (ev) {
  if (ev.target.closest && ev.target.closest("[data-howto]")) { ev.preventDefault(); openHowto(); return; }
  if (ev.target.closest && ev.target.closest("[data-howto-close]")) { ev.preventDefault(); closeHowto(); return; }
  if (ev.target && ev.target.id === "howto") closeHowto();
});
document.addEventListener("keydown", function (ev) { if (ev.key === "Escape") closeHowto(); });
