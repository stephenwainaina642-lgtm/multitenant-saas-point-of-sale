# Licences for local (offline) installs

## What exists
- **Super Admin > Licences:** issue a licence bound to one computer, download the signed file, edit terms (terminals, maintenance end), change the device (customer replaced their PC), revoke (reason required). Every action is in the licence's history and the admin activity log.
- **`POST /api/licences/check-in`** (public, rate limited): a connected install sends `{ licenceId, deviceId }` and gets a fresh signed file with a new offline window, or `{ status: "revoked" }`. An unknown licence and a wrong device get the same 404, so licences cannot be enumerated.
- **`src/lib/licence.ts`:** `verifyFile` (checks the Ed25519 signature before reading anything) and `licenceState` (valid, check-in due, check-in overdue, expired, wrong device; whether maintenance is still included). The future installer uses these with the PUBLIC key.
- One active licence per device is enforced by the database.

## Setup (once)
1. On your own computer, in `backend`: `node scripts/licence-keygen.mjs`.
2. Put the PRIVATE line in Render as `LICENSE_SIGNING_KEY` and redeploy. Never paste it in chat, e-mail or the repository. Keep a safe copy: if it is lost, installers that carry the old public key reject new licences; if it leaks, anyone can make licences.
3. The PUBLIC key is shown in Super Admin > Licences and goes inside the installer.

## How a licence behaves on the customer's computer
- Works until `validUntil` (the offline days you chose, default 30) with no internet.
- After that it keeps working for `graceDays` (default 14) while asking the user to connect, then becomes read-only: viewing and exporting still work, nothing is deleted.
- A fixed-term licence turns read-only on its end date, whatever the offline window says.
- Each successful check-in extends the window and picks up revocation.
- Moving to a new computer: the customer sends the new device code, you press Change device and send the new file; the old computer fails the check.

## Honest limits
- No installable local app exists yet, so **nothing enforces licences today**. Terminal limits in a licence are carried in the file and can only be enforced by that future app.
- A licence stops edited, forged and copied files. It cannot stop someone who patches the installed program, and a computer that never goes online learns about a revocation only when its offline window ends.
- Clock changes: the installer should remember the latest date it has seen and treat an earlier clock as tampering.
- Cloud customers do not use licences; their access is the subscription (Phases 1 to 4).
