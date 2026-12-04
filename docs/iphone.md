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

## Document scanner on the web (2.15.1)

- Android keeps ML Kit (`QuickRecorder.scanUpload / captureDocument / scanPages`). Everything else uses `components/scan/ScannerModal.jsx`, opened with
  `scanWeb({ mode: 'pages' | 'single', pageLimit, title, vault })` (`lib/scan/scanBus.js`; `ScannerHost` is mounted once in App and lazy-loads the modal).
- Engine `lib/scan/scanEngine.js` = OpenCV.js (`@techstark/opencv-js`, free, ~10 MB): Canny + contours → the biggest 4-corner outline (fallback: tilted box), perspective warp,
  enhance (color = flat-field lighting fix, bw = adaptive threshold, original). It is loaded with a <script> tag from `opencv.js?url` ONLY when a scanner opens.
  **Never `import()` or `await` the library through the bundler**: its CommonJS wrapper makes the module "thenable" and the page hangs forever (found the hard way).
  `loadCv()` resolves `{ cv }` (wrapped) for the same reason.
- Live view: rear camera, a check every ~240 ms, outline on an overlay canvas, auto shot after ~1.2 s of holding still (Auto can be switched off). Grab the video frame BEFORE
  stopping the camera. No camera / denied / OpenCV can't load → "Take Photo / Choose from library" (same pipeline; without OpenCV the whole picture is used and it says so).
- Where it is used: Attach sheet (`scanWebInto`: 1 page → JPG attachment, several → `uploadNoteScanPages` = one scan, the server builds the PDF), + menu (`scanWebNewDocument` →
  `POST /api/quick/document`, kind scan — the receipt / document path), PagesEditor add pages / retake, Vault `DocEditor` (front / back, `vault: true`).
- Vault rule: pictures are only in memory (blobs revoked on close); the scanner makes no network calls and writes nothing to IndexedDB / localStorage / caches (`scan.test.mjs`
  checks the source); the caller uploads to `/api/vault/files` only. There is no OCR on the web (Android has ML Kit on device).
- Tests: `node --test src/lib/scan/scan.test.mjs`; browser: Edge + a camera stand-in (a canvas stream of a sample receipt) for the live view, edge detection, auto shot and enhance;
  Playwright WebKit (iPhone 15) for the fallback, pages, upload and the Vault. **Playwright's WebKit on Windows crashes when it loads OpenCV's wasm**, so the WebKit run blocks the
  OpenCV file on purpose (it also proves the scanner degrades gracefully). Real Safari must be checked by hand.

## Test

- `node --test ios.test.js` (backend folder), `node --test src/lib/ios.test.mjs` (frontend).
- Browser: Playwright WebKit with the iPhone 15 profile (layout, Settings → iPhone, Shortcut key, offline navigation) and Edge with a
  WebAuthn virtual authenticator (Face ID offer, Vault unlock, app lock, offline app shell). Scripts are in the session scratchpad, not git.
- Real iPhone checklist: see the release report (Face ID prompt, push, Siri, Home Screen install).
