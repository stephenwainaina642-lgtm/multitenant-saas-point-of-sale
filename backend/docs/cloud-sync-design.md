# Cloud sync for shop servers: design for approval

Status: PROPOSAL. No code written. Sync touches sales, stock and money and needs new database columns/tables, so it needs your explicit approval first.

## What the customer gets
A shop that runs nexaPOS Server offline can also see its sales, stock and reports in the cloud app (phone, anywhere), and has an off-site copy of its records. Sold as an extra: the licence has the "cloud-sync" module.

## Phase A (proposed first version): one-way push, shop to cloud
- The shop server pushes new and changed records to the cloud. The cloud copy is for viewing, reports and backup. Nobody edits it.
- Each shop gets its own dedicated cloud business (a "mirror"). A mirror is never used for live selling, so nothing can conflict. This is the key simplification. A business used live in the cloud AND offline at once is not supported.
- Phase B (two-way, changes made in the cloud reach the shop) is later and needs conflict rules. Not part of this approval.

## How it works
1. Identity. Almost every business table already has a permanent unique id (`public_id`, a UUID): products, customers, sales, payments, expenses, branches, categories, suppliers, purchases, invoices, quotations, stock transfers, shifts. The cloud mirror stores the shop's `public_id` as the record's `public_id`, so the same sale is the same sale on both sides and a re-push can never create a duplicate.
   Missing and needed: `inventory_movements`, `branch_stock`, `refunds`, `tax_rates` get a `public_id` (additive column, filled automatically for old rows).
2. What is sent.
   - Never-changing records (sales and their items, payments, stock movements, refunds, expenses): sent once, in id order, after a saved watermark.
   - Records that change (products, prices, customers, categories, branches): sent when `updated_at` is newer than the watermark.
   - Current stock per branch is sent as a read-only snapshot; the cloud also receives every stock movement, so stock history matches.
   - NOT sent, ever: passwords and sign-in data, 2FA, recovery code, saved M-Pesa/Pesapal credentials, licence files, server secrets.
3. Delivery. Batches of up to 500 rows over https to `POST /api/sync/push`, in dependency order (categories, products, customers, sales, payments...), each batch in one cloud transaction. The shop moves its watermark forward only after the cloud confirms the batch. If the internet drops, the shop keeps selling and carries on from the watermark later. First sync of an existing shop (backfill) runs in the background in small batches and can be stopped and resumed.
4. Safety checks on the cloud side. Every record is validated. A sale that already exists with different totals is NOT overwritten: it is rejected and listed as a "difference" for the super admin (this protects financial records). Sales and payments are append-only. Totals of each batch are checked against the rows received. Writes are limited to the one mirror business linked to that shop's token.
5. Authentication. The super admin links a licence to a mirror business and the shop gets a long random sync token (stored hashed in the cloud, revocable, never shown again). Sync only runs while the licence has the cloud-sync module and the subscription is active. Expiry stops syncing; it never deletes anything on either side.
6. Visibility. Shop: Settings > Licence shows "Cloud sync: last synced 10:32, nothing waiting" or "waiting: 120 records (no internet)". Super admin: per shop, last push, rows waiting, differences found.

## Decisions I need from you
1. Approve these additive database changes (nothing existing is altered or dropped):
   - Shop and cloud: `public_id` column on `inventory_movements`, `branch_stock`, `refunds`, `tax_rates`.
   - Shop: new table `sync_state` (watermarks, install id).
   - Cloud: new table `sync_links` (licence, mirror business, token hash, last push, counters) and `sync_differences` (rejected records for review).
2. Mirror business per shop (recommended) versus pushing into a business that is also used live. Recommended: mirror.
3. Staff in the cloud copy. Sales say who sold. Staff accounts and passwords stay in the shop. Option 1 (recommended): create name-only placeholder staff in the mirror that cannot sign in. Option 2: show "Shop staff" with no names.
4. Deletions. Phase A does not delete anything in the cloud when something is deactivated or removed in the shop (deactivation syncs as an update). Hard deletes in the shop will not disappear from the cloud. OK?
5. Price of the add-on, because of storage cost (see below).

## Cost and limits (important because of the free hosting)
- A sale with 3 items is about 2 KB in the database. About 10,000 sales a year is about 20 MB per shop per year. At 20 syncing shops that is about 400 MB a year, which is close to the free Supabase 500 MB limit. Sync should be priced so that it pays for a bigger database before that point.
- Render free tier sleeps and is slow; pushes are batched and retried, so this works but the first sync of a large shop can take a while.

## Failure cases and what happens
- No internet for days: records queue; sync catches up in order.
- Shop restored from an older backup: re-pushed rows are recognised by `public_id` and ignored. If the cloud has records the shop no longer has, they are kept and flagged, never deleted automatically.
- Same record sent twice, or a batch cut off halfway: safe (idempotent, all-or-nothing per batch).
- Cloud down: shop is unaffected.

## Build plan if approved (about 5 working sessions)
1. Migrations and ids, shop and cloud (1)
2. Cloud push endpoint, validation and mapping, with tests on two local databases (2)
3. Shop sender, watermarks, retries, status in Settings (1)
4. Super admin: link licence to mirror, token, status and differences (1)
Tests will cover: re-push creates no duplicates, a cut batch rolls back, a wrong or revoked token is refused, a changed sale total is rejected, a large backfill is fast, a restore from an older backup, and that no credentials or password hashes ever leave the shop.
NOT testable from the build sandbox: a real Windows shop pushing to the real Render/Supabase. That needs one live pilot shop.

## Not included
Two-way sync, merging two live copies, syncing staff logins, syncing saved credentials, automatic deletion in the cloud.

## Status: built (steps 1 to 4)

Built and tested, not yet run against a real shop over the internet.

**Switching it on for a shop**
1. The shop owner gets a normal cloud account through the invite flow. Leave it empty (no products or sales): it becomes the cloud copy.
2. Super Admin > Licences > the shop's licence > Cloud copy. Choose that business, press Connect and make token. The token is shown once; only a hash is stored.
3. Give the token to the shop owner. In the shop app: Settings > Cloud copy > paste the token > Save token. The shop server sends its records every 2 minutes; "Copy now" does it at once. The first copy sends everything in batches of 500.
4. Watch progress and differences in the same Super Admin panel. A new token replaces the old one at once (use it if the shop computer is replaced). Stop cloud copy keeps what is already in the cloud.

**Rules that hold**
- One way only: shop to cloud. The cloud never changes the shop.
- Sales, payments, refunds and stock movements are never overwritten. A changed total is listed as a difference for review.
- Nothing is deleted in the cloud when it is deleted in the shop.
- Passwords, sign-in data and licence files never leave the shop; staff arrive as names only and cannot sign in to the cloud copy.
- Cloud stock follows the pushed branch stock (the database calculates it); negative branch stock shows as 0 in the cloud.
- The sync token is separate from the licence file. The cloud checks the licence is active (and, for term licences, not expired past its grace days).

**Still to do:** a pilot with one real shop; a cloud-side screen where the owner reads the copy on a phone is the normal app signed in to the copy business (no new screen was built).
