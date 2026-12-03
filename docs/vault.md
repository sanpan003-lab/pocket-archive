# Vault (2.14.0)

Secure personal documents: passport, ID, driver's license, insurance cards, SSN card, birth certificates, vehicle
registration, other. Organized by person (Me, Minal, Riyaan, Mom, Dad + "Add person").

## Security model ("simpler": account login + biometric, no separate passphrase)

| Layer | What |
| --- | --- |
| At rest on the NAS | AES-256-GCM, random 96-bit IV per blob, auth tag stored with the blob. AAD binds a blob to its purpose, owner and name. |
| Keys | One master key `vault.key` (64 hex chars, mode 0600) in the **config folder** (`/data/config/vault.key` in the container = `/volume1/pocket-archive-app/config/vault.key` on the NAS). Per-user data key = `HKDF-SHA256(master, salt, "user:<id>")`. The master key is never logged and never returned by any API. |
| Files | `ARCHIVE/users/<id>/_vault/<random>.bin` (no type or person in names). All metadata in one `vault.json.enc`. Activity log `audit.enc` (one sealed line per event, ids only). |
| Unlock | Short-lived (5 min) unlock token in `X-Vault-Token`, bound to the session / device that earned it. **Phone:** a Keystore EC key that signs only after fingerprint / face / device PIN; the server verifies the signature over a fresh nonce, so a stolen device token alone can never open the Vault (enrolling the key needs the account password once, +2FA code if on). **Web:** the account password again (+2FA). |
| Never works | Capture-only (app-locked) token; plain device token without an unlock; `?mt=` media tokens; a token from another session or user. |
| Limits | Password attempts 5 / 10 min, biometric attempts 8 / 10 min, 600 requests / min / user, 15 MB per file. |
| Export | One document as PDF, only with a **fresh single-use proof** (new fingerprint prompt / password, valid 60 s). The file is not encrypted (the UI warns). |
| Sharing | Per document, read-only, revocable. Recipients see it under "Shared with me" after unlocking their own Vault; every view is in the owner's activity log. |
| Audit | Vault → Settings → Activity: opened, viewed, added, edited, deleted, exported, shared, unshared, failed unlocks, enrolments — with device + time. |

## Hard exclusions (each has a test in `vault.test.js`)

- **AI:** `aiGate.assertNotVault()` is the first line of every function that calls Claude or Gemini and blocks by the item's
  *source* (`source: 'vault'`, `vault: true`, `kind: 'vault'`), by path (`…/_vault/…`) and by marked bytes. A test fails if an AI call
  site has no guard, if an AI module imports the vault, or if the real `transcribe()` accepts a vault path.
- **Not in** search, filters, timeline, widget, watch, Quick Capture, smart append, calendar, offline sync, `pocket_sync.py`
  or git: structural test (no reference to the vault in those modules / Android widget, watch and sync code) + runtime test
  (search and feeds never return vault text).
- **Live stream:** `/api/events` only ever carries `event: vault` with `{"type":"vault"}`.
- **Notifications:** expiry reminders say "<Doc type> for <person> expires on <date>" — no numbers (`src/lib/vault.test.mjs`).
- **Git:** `vault.key`, `_vault/`, `vault.json.enc`, `audit.enc`, `vault-devices.json`, `vault-shares.json`, `*.key` are in `.gitignore`
  and blocked by `.githooks/pre-commit`.

## If `vault.key` is lost

The server **refuses to create a new key when `_vault` data exists** (it would make every document unreadable). The Vault is
off, an alert shows in Settings → Admin and on the Vault screen, and nothing is deleted. Restore `vault.key` from the backup and restart.
**Back the key up** (and keep it OUT of the NAS backup of the same data if you can):

```powershell
# from the PC (the NAS config share, or scp):
scp sunnyadmin@192.168.5.195:/volume1/pocket-archive-app/config/vault.key "H:\My Drive\Keys\PocketArchive\vault.key"
```

## Backups

There is no recurring `_backups` job in the code (`_backups/` was written once by the 2.0 migration). The server now copies every
user's `_vault` folder **as is (still encrypted)** to `ARCHIVE/_backups/vault-<date>/` on start (after a minute) and daily, keeping 7.
A NAS-level backup of `ARCHIVE` (Hyper Backup) covers `_vault` automatically. Backups are useless without `vault.key`.

## Phone

- Biometric prompt **every time** the Vault opens (even if the app is unlocked); locks when you leave the screen, after 60 s in the
  background, and 5 min after unlocking. `FLAG_SECURE` on all Vault screens (no screenshots, blank Recents thumbnail).
- Scanner (auto-crop) for front/back, or photo / PDF import. **On-device** ML Kit text recognition (bundled model, no network)
  suggests name, number and dates; you confirm before saving.
- Numbers masked (`•••• 1234`) until **Show** (hides again after 20 s); **Copy** marks the clip sensitive (Android 13+) and clears it after 30 s.
- **Show card**: full screen, maximum brightness, screen kept on, swipe between sides.
- Expiry reminders are local alarms (work offline, survive reboot): passport 6 months + 1 month, others 60 + 14 days, editable per document.
- Offline: the Vault is cached in the SQLCipher database (pictures as encrypted rows, decoded in memory only) and opens behind the same prompt (read-only).

## Device test (before every release that touches the Vault)

Needs the phone (R3GL105L1RV) on USB, no call, and a PA Debug build pointed at a TEST server with a fake archive (`adb reverse`).
`VaultPlugin.setTestMode` (debug builds only) makes the key sign without a prompt so the flow can be driven over adb; the release
build has no such path. Check by hand with the release build: the prompt appears; screenshots are blocked; Recents shows a blank card;
airplane mode (+ Wi-Fi off) opens the offline copy behind the prompt; a document expiring in a few days fires its reminder within ~1 minute
of unlocking; share to a test account, then revoke.

## Tests

`node --test vault.test.js` (run in the backend folder with `node_modules`): 23 tests — encrypt/decrypt round trip, unique IVs, tamper
(every byte), wrong user / owner / file name / master key, key created once and never replaced, missing key + data = Vault OFF,
AI block (source, path, bytes, call sites), exclusions, API (locked / capture token / device token / forged token), rate limit, biometric
enrol + signed challenge + replay + forged signature, no JPEG header or plaintext on disk, tamper on disk, SSE payload, search and feeds,
sharing + revoke + audit, export proof, delete, backup, `.gitignore` + hook.
`node --test frontend/src/lib/vault.test.mjs`: notification text has no numbers, reminder defaults, masking, OCR suggestions.
