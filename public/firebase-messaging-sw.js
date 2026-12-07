/* Receives the "all out" push while the app is closed or the phone is locked.
   Messages carry a notification block, so the Firebase SDK shows them itself. */
importScripts("/vendor/firebase-12.19.0/firebase-app-compat.js");
importScripts("/vendor/firebase-12.19.0/firebase-messaging-compat.js");
importScripts("/__/firebase/init.js");
try { firebase.messaging(); } catch (e) { console.warn("Fishing Match Manager alerts not configured", e); }
self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
    for (var i = 0; i < list.length; i++) { if ("focus" in list[i]) return list[i].focus(); }
    return self.clients.openWindow("/#match");
  }));
});
