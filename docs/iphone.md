# iPhone / web app (2.15.0)

Minal uses an iPhone (Safari, added to the Home Screen). The same web app serves her; this page is what is different.

## Why the Vault was missing

The Vault was always in the web menu (Lite and full: `Sidebar.jsx` `LITE_NAV` / `TOP_NAV`, route `/vault`) — there is no plan check or
native-only check. The Home Screen app on iOS keeps the old JavaScript in memory for days (it only reloads after it is closed from
the app switcher), and 2.14.0 shipped the same day. Fix: the service worker cache is bumped (`pocket-archive-shell-v2`) so the next launch
fetches the new build, and the CHANGELOG tells her to close and reopen the app once. (2.15.0 also shows the Vault password / Face ID unlock on the web.)

## Face ID (WebAuthn passkeys, user verification REQUIRED)

- `passkeys.js`: registration, sign-in, `unlockOptions` / `verifyUnlock` (single-use challenge, 5 min, `requireUserVerification: true`).
  A passkey on the iPhone = Face ID / Touch ID (iCloud Keychain). RP ID = the domain the page shows.
- Vault on the web: `POST /api/vault/unlock/webauthn/options` + `/unlock/webauthn` → the same 5-minute `X-Vault-Token` (and `purpose: 'export'`
  for the fresh single-use export proof). Password (+ 2FA) stays as the fallback. Not available to the Android app (it has the Keystore key).
- App lock on the web: `POST /api/auth/lock/options|verify` (returns `ok` only). Per device (`pa_webAppLock`), locks on a cold open and after 20 s away.
  It needs a connection to unlock (the check is on the server). "Sign out" is the password fallback.
- After a password login on iOS, `FaceIdOffer` asks once ("Not now" = 30 days). `Settings → iPhone → Face ID` does the same.

## Notifications (Web Push, VAPID — no Firebase)

- `webpush.js` (library `web-push`): `CONFIG_DIR/vapid.json` (0600, made once, never returned), `push-subs.json`, `push-sent.json`.
  Endpoints must be https on Apple / Google / Mozilla / Windows push hosts. A 404/410 removes the subscription.
- Reminders: the server checks every 30 s and pushes a due, not-done reminder once (up to 15 min late). Shared lists: `sharing.noteWritten` →
  `webpush.noteChanged` (not for your own change; respects Settings → notify mode "off" and quiet hours).
- Never the Vault: `notify()` refuses a `/vault` link, `sw.js` ignores a `/vault` URL, and `ios.test.js` checks that neither module imports the vault.
- Client: `lib/pushClient.js`; the permission prompt must come from a tap and iOS needs the Home Screen app (iOS 16.4+).

## Siri / Apple Shortcut

- `shortcut.js`: `POST /api/shortcut/capture` with header `X-Capture-Key: pak_…` (or `Authorization: Bearer pak_…`) and `{ "text": "…" }`
  → `quick.captureTyped` (the normal typed-note pipeline, source `shortcut`). Only a SHA-256 of the key is stored (`shortcut-keys.json`);
  shown once; rate limited (30/min per key, 60 per 10 min per address, 10 wrong keys per 10 min). Revoke in Settings → iPhone.
- The key can only add notes for its owner. It is not a login, reads nothing, cannot reach the Vault, and is never logged.

## Offline

- `public/sw.js`: app shell (network first, cached `/`) + hashed assets. API calls are never cached by the worker.
- `lib/webCache.js` (+ `webCachePolicy.js`): every successful note read is kept in IndexedDB for this user; with no connection those reads answer
  from the copy and `WebOfflineBanner` says "Offline — showing your notes as of …" (read-only: writes fail). Notes, lists, projects only — never the
  Vault, accounts, push, the capture key, admin data or media. Wiped on sign-out. Stored in the browser's own storage (not encrypted, unlike the Android app).

## Test

- `node --test ios.test.js` (backend folder), `node --test src/lib/ios.test.mjs` (frontend).
- Browser: Playwright WebKit with the iPhone 15 profile (layout, Settings → iPhone, Shortcut key, offline navigation) and Edge with a
  WebAuthn virtual authenticator (Face ID offer, Vault unlock, app lock, offline app shell). Scripts are in the session scratchpad, not git.
- Real iPhone checklist: see the release report (Face ID prompt, push, Siri, Home Screen install).
