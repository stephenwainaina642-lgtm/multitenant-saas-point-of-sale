# nexaPOS offline install (stage 2) - plan

Decisions from the owner (30 Nov 2026):
- Customers can sync their offline data to the cloud. Sync may be sold as a paid extra.
- Other PCs in the shop connect to the main PC (one server PC, several tills).

## Shape
- Server PC: installer bundles PostgreSQL + the backend, runs them as a background service, listens on the shop network (LAN) on a fixed port.
- Till PCs: the desktop app (or a browser) opens `http://<server PC address>:<port>`. No internet needed. The desktop app must accept a private-network http address (today it only accepts https or localhost).
- Windows Firewall: the installer asks permission to open the port for the private network only.
- Licence (Phase 7): installer asks for a licence file, bound to the server PC's device code. Modules in the licence decide features. "cloud-sync" is a module, so selling sync = issuing a licence with that module.

## Steps (each ends with something testable on a real Windows PC)
1. Bundled database + backend as a service, migrations applied on first start, till PCs can connect.
2. Automatic daily backups (to a folder the customer chooses, e.g. USB), restore button that never overwrites without confirmation.
3. Licence check at start-up and on the settings page; offline window and grace days as in docs/licensing.md.
4. Updates that keep the data (additive migrations only; backup is taken before every update).
5. Cloud sync (needs design sign-off first, see below).

## Cloud sync - proposed design, NOT approved yet (full proposal: docs/cloud-sync-design.md)
Sync touches sales, stock and money, so it needs the owner's approval before any code.
- Phase A, one-way: the offline shop pushes new and changed records to its cloud business. The cloud copy is for reports and backup. Sales and payments are append-only, so there is nothing to conflict. Safe first version.
- Phase B, two-way (later): changes made in the cloud reach the shop. Needs conflict rules for products, prices and stock counts (stock must be recomputed from movements, not overwritten).
- Each record needs a permanent unique id that is the same offline and in the cloud (today ids are database numbers, which differ between databases). This is a schema change and needs its own approved, additive migration.
- A cloud business that is also used online and offline at once is NOT supported in Phase A.
- Sync only runs while the licence has the cloud-sync module and the cloud subscription is active. Expiry never deletes data.

## Honest limits
- Windows installs cannot be run from the build sandbox; every step needs a test on a real PC.
- Multi-till over the shop network depends on the shop's Wi-Fi/cable. The server PC must be on for tills to work.

## Status: step 1 (30 Nov 2026)
Built: backend `LOCAL_SERVER=1` mode (plain http, no HSTS, non-Secure cookie, tills on the same address accepted, serves the web app), own migration runner, secrets generated on the PC, bundled PostgreSQL 17.12 started by the app, "nexaPOS Server" installer (GitHub Actions job `server`), till edition accepts a shop-network address (Help > Change server address).
Verified on Linux here: whole stack started from an empty folder, all 68 migrations applied, a business registered, server restarted, data still there (`desktop/server/selftest.js`), plus 3 API tests.
NOT verified: anything on Windows (embedded PostgreSQL on Windows, Windows Firewall prompt, the installer, a second PC connecting).
Known gaps for later steps:
- No update path yet (step 4); migrations run at start-up and refuse to continue if an applied migration changed or the database is newer than the app.
- Sign-up on the shop server is open only until the first business exists (done, tested).
- (Licence check: done in step 3, below.) The data folder is `C:\ProgramData\nexaPOS\data`; uninstalling keeps it.
- Plain http: browsers will not install the offline service worker on till PCs that use a LAN address, so the desktop till app is the supported till.

## Status: step 2, backups (30 Nov 2026)
Built: `desktop/server/backup.js`. Backups are made online from one consistent snapshot, saved as a checksummed `.nxb` file. Automatic once a day (checked hourly; first check a minute after start), plus Backups > Back up now. The newest 30 are kept; only files named `nexapos-backup-*.nxb` are ever removed. Default folder `C:\ProgramData\nexaPOS\backups`; Backups > Backup folder... can point at a USB drive.
Restore loads the file into a NEW database, checks it first (damaged files are refused before anything changes), then swaps names. The previous database is kept as `nexapos_before_restore_<time>`, never dropped, so a wrong restore can be undone by support. If the swap fails, the shop's data is put back.
Verified on Linux (`node server/backup-selftest.js`): backup, checksum, a deliberately damaged file refused with no change, restore returns the earlier state, later sign-ups work after restore (id counters reset), old database kept.
NOT verified on Windows. Not built: automatic copy to a second place; a backup made by a newer app cannot be restored into an older one (refused with a message).
Limit to tell customers: encrypted payment credentials saved in the app (M-Pesa etc.) are readable only with a key stored in `server-secrets.json` on that PC. Restoring onto a different PC needs those credentials entered again, unless that file is copied too.

## Status: step 3, licence check (30 Nov 2026)
Built: `backend/src/lib/local-licence.ts` (rules), `/api/local-licence` (state, install a file, check in), read-only guard on the shop server, licence limits for staff and branches, hourly-ish check-in (15 s after start, then every 6 hours), Settings > Licence panel and a top banner in the web app. The installer passes the PC's device code, the public key and the check-in address to the server.
Rules: no public key in the installer = licensing off (nothing enforced). With a key: no licence = 14-day trial from first start (LICENCE_TRIAL_DAYS), then read-only. A genuine licence for THIS PC follows docs/licensing.md (offline window, grace days, term end). A withdrawal learned at check-in makes the install read-only until a different valid licence is installed. A clock set back by more than a day makes it read-only. Read-only means viewing, exporting and signing in still work; nothing is deleted.
Verified on Linux: 17 new tests (rules, check-in with a fake server, and a real running shop server: trial, forged and wrong-PC files refused, valid file accepted, branch limit enforced, withdrawn -> read-only -> new licence lifts it). Full suite 719/719.
NOT verified: the new Settings > Licence screen was type-checked and built but not looked at in a browser; nothing on Windows.
Decisions made by me that you should confirm: the 14-day trial for unlicensed installs; terminal limits (tills active in the last 15 minutes, counted in memory) and the licence module list are now enforced; an empty module list means no restriction.
To switch licensing on: generate the key pair (docs/licensing.md), put the PUBLIC key in `desktop/build/edition-server.json` (`licencePublicKey`) and rebuild the server installer. The public key is not secret.

## First Windows test (30 Nov 2026): PostgreSQL 18 crashed
On a real Windows PC the bundled PostgreSQL 18 `initdb` crashed with 0xC0000005 in its last step (post-bootstrap initialization), with default locale, `--locale=C` and the builtin locale provider alike. Nothing was left behind (initdb removes the half-made folder). Locale is therefore not the cause. Switched the bundle to PostgreSQL 17.12 and set the database encoding to UTF8 (the default had picked WIN1252). Next result decides whether the cause was version 18 or the PC's security software.

## Second Windows test (30 Nov 2026): PostgreSQL 17 created the database; start refused for an administrator account
PostgreSQL 17.12 initialised fine (so 18 was the cause of the first crash). Then starting `postgres.exe` directly was refused: "Execution of PostgreSQL by a user with administrative permissions is not permitted". The app hung because that failure surfaced as an empty error that was never shown. Fixed: on Windows the database is started and stopped through PostgreSQL's own `pg_ctl` (it drops administrator rights safely, and stops gracefully instead of being force-killed), start has a 90-second limit, and errors are always shown with the database log's last lines. Verified on Linux as a normal user with the pg_ctl path forced (`NEXAPOS_PGCTL=1`); NOT verified on Windows.

## Status: step 4, updates (partly done, 30 Nov 2026)
Done and tested on Linux (`desktop/server/update-selftest.js`): when a new version brings database changes to an existing install, a safety backup is made first (`C:\ProgramData\nexaPOS\data\backups-before-update`); if that backup cannot be made, the update is NOT applied and the data is untouched; a fresh install or a restart with nothing new makes no extra backup. Migrations are additive only and the runner refuses a changed or unknown migration.
NOT done: delivering a new version to a PC (auto-update). That needs a place to host the installers and a decision on how customers get updates (automatic download, or you send them the installer). Today an update = run the new installer over the old one; the data folder is kept.

## Recovery code for the owner password (1 Dec 2026)
The offline install has no e-mail, so a forgotten owner password used to mean wiping the database. Now: at first sign-up the owner is shown a one-time recovery code (16 characters, 80 random bits) and cannot continue until they confirm they saved it. Only a salted scrypt hash is kept (`recovery.json` in the licence folder). On the sign-in page, Forgot password > "I am the owner: use my recovery code" sets a new password, ends every old session and gives a NEW code (the used one is dead). 5 wrong codes lock it for 15 minutes. The signed-in owner can make a new code in Settings > Recovery code after typing their password (the old code stops working). Staff passwords are still reset by the owner from Employees.
Limits: it protects the owner account only; businesses created before this build have no code until the owner makes one in Settings. Anyone holding the code can take over the owner account, so it must be kept away from the till. Verified: 7 API tests, and the sign-up > code > reset > new code > sign-in flow in a real browser against the shop server on Linux. The Settings box was built but not looked at in a browser; nothing on Windows.
