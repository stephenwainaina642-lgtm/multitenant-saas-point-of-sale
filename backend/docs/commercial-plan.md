# nexaPOS Commercial Control Centre: audit and phased plan

Date: 2026-11-28. Source: the 26-section brief. Status: Phases 1, 2 (invitation offers), 3 part 1 (platform M-Pesa) and 4 built and tested; Pesapal for the platform, Phases 5 to 7 not started.

## 1. Audit: what already exists in the Super Admin

| Brief area | Today |
|---|---|
| Super Admin sign-in, TOTP 2FA, session cut-off | Built (single platform admin role, no staff roles) |
| Business list, usage, suspend / reactivate, approve / reject, reset owner | Built |
| Delete (hide) / restore / erase forever | Built (2026-11-28) |
| Package per business (retail, hotel) + optional modules | Built, but fixed in code (`lib/packages.ts`), not editable data, no prices or limits |
| Registration invitations (single use, expiry, revoke, auto-approve) | Built (`business_invites`); no price or package terms attached |
| Quotations, services price list, premium print layout | Built (`platform_quotes*`). Documented as quotations, not tax invoices |
| Admin audit log | Built (`platform_audit_logs`); actions only, not sign-ins |
| Employee invite links with PIN | Built (business level) |
| M-Pesa (C2B, STK) and Pesapal | Built, but for a BUSINESS collecting from ITS customers, using each business's own credentials |
| Subscriptions, billing cycles, renewals, grace period, reminders | Not present |
| Platform payments / receipts / refunds / revenue (MRR, ARR, churn) | Not present |
| Background jobs / scheduler | Not present (no cron, no job table) |
| Licensing (local installs), installation / training tracking, support tickets | Not present |
| Platform staff roles beyond one admin | Not present |
| Entitlement limits (locations, terminals, employees) enforced on the backend | Not present (only module on/off is enforced) |

Hosting facts that shape the design: backend on Render free (sleeps, so no in-process timers; manual deploy), Supabase free (no automatic backups), Vercel for the site. So scheduled work must be database-backed and triggered from outside (free option: a GitHub Actions schedule calling a secured endpoint).

## 2. Phases (each ends with tests, a browser check, a backup-then-migrate step for you, and a report)

1. **Packages, subscriptions, manual payments, entitlements.** Editable packages (prices, trial, limits, features), a subscription per business with explicit states (trial, pending payment, active, past due, grace, suspended, cancelled, expired) and history, manual payment recording and approval (cash, bank, M-Pesa paybill statement), receipts, backend enforcement of limits (employees, branches, modules), grace-period policy that restricts but never deletes data, and a renewal page shown to a restricted business. This phase delivers the commercial core with no payment-provider dependency.
2. **Customer links and portal.** Hashed, expiring, revocable, single-use links tied to customer + package + price; branded landing page; customer billing page (status, history, receipts, renew).
3. **Provider payments.** Platform's own M-Pesa Daraja STK and Pesapal checkout, server-side verification, duplicate-callback protection, automatic activation / renewal. Needs your platform credentials (see section 3).
4. **Scheduler and reminders.** DB-backed job table, idempotent renewal / expiry / grace jobs, reminders by e-mail (and SMS / WhatsApp once a provider is chosen), message templates.
5. **Revenue dashboard and commercial documents.** MRR, ARR, revenue by package / method, churn, upcoming renewals, CSV export; subscription invoices and receipts with PDF print.
6. **Operations.** Installation and training tracking, support tickets, integration health page, platform staff roles with permissions, global settings.
7. **Licensing for local installs** (ties to the Electron installer): signed offline licence files, device binding, revalidation period.

## 3. What only you can provide (cannot be built around)

- A platform M-Pesa Paybill/Till with Daraja credentials, and a Pesapal merchant account, in nexaPOS's own name (separate from any customer's).
- An SMS provider (e.g. Africa's Talking) and/or WhatsApp Business provider, if you want those channels. E-mail needs the SMTP variables on Render.
- Card tokenisation / automatic recurring card billing needs a provider whose product supports it on your merchant account. Not assumed; ordinary STK Push is not a recurring debit.
- Decisions: real package names and prices, trial length, grace-period days.

## 4. Safety rules for all phases

Additive migrations only; backup before each; no existing business data changed; existing businesses start with a free "legacy / active" subscription so nobody is locked out when Phase 1 ships; money never marked paid from a browser redirect; every activation is idempotent; every privileged action audited.


## 5. Phase 1: what exists now (2026-11-28)

**Super Admin, new tabs and screens:** Plans (create, edit, archive, delete if unused), Payments (all businesses; approve, reject, mark refunded, print receipt), and a Subscription button on every business (assign or change plan, record payment, edit terms, extend, suspend, reactivate, cancel, full history).

**Rules enforced on the server**
- Plan limits (staff including the owner and pending sign-in links, branches) stop new additions only; nobody already there is removed.
- A subscription becomes active only by an approved payment or an explicit complimentary grant. Approving is idempotent (a double click or retry cannot extend twice) and two approvals at once each add their own period.
- Dates move a subscription on its own: active, then grace (default 7 days, configurable per plan and per customer), then expired. After that, changes return HTTP 402 while reading and exporting still work and the owner's billing screen stays open. Nothing is ever deleted.
- A payment never lifts a deliberate suspension. A refund marks the payment only; it does not remove paid time.
- Businesses with no subscription ("legacy") are unlimited and never restricted, so deploying this locks nobody out.
- Payments and history have no link to the business, so "Erase forever" keeps the platform's revenue record.

**Business owner:** a banner when the trial or period is ending, in grace, or restricted; Settings > Subscription shows plan, renewal date, usage against limits and receipts. Sales made offline wait in the queue while a subscription is restricted and send after renewal.

**Not in Phase 1 (by design):** provider payments (Daraja/Pesapal for nexaPOS's own account), automatic reminders and scheduled transitions, customer links and portal, revenue charts, installation/training tracking, tickets, platform staff roles, licensing. A plan's features today are the existing four modules plus the two limits; terminal count, API access and similar entitlements have nothing to enforce yet and are not offered.

**To deploy:** back up, run `npx prisma migrate deploy --config prisma7.config.ts` (adds 4 tables, 1 sequence, changes nothing existing), redeploy Render manually, let Vercel redeploy.


## 6. Phase 3, first part: nexaPOS's own M-Pesa STK (2026-11-29)

Owners can pay their subscription by M-Pesa from Settings > Subscription (amount decided by the server; confirmed by Safaricom's own status query; approved once; held for a person when anything is unclear). The platform's credentials are server environment variables only; see `docs/platform-mpesa.md`. Super Admin > Payments shows whether it is set up. Tested against a fake Safaricom (success, cancelled, duplicate and forged callbacks, amount mismatch, reused receipt, rate limit, isolation) and in a browser. **Not yet tested against real Safaricom: that needs your credentials set on Render, sandbox first.** Pesapal checkout for the platform is not built yet.

## 7. Phase 4: scheduler and reminders (2026-11-29)

A database-backed job pass, started from outside (GitHub Actions hourly, or Super Admin > Automation > Run checks now), because the free host sleeps and cannot keep a timer. It (1) moves subscriptions whose dates ran out to grace and then expired, with history and audit rows, and (2) sends the one renewal reminder each paying business is due: 14/7/3/1 days before, on the date, 1 and 3 days overdue, and the last grace day. Safe to repeat: one run at a time (database unique index), guarded state changes, and a reminder is claimed by a unique row (business, kind, renewal date, channel) before sending; failed sends retry up to 3 times; after downtime only the latest applicable reminder goes out. No data is deleted and no money is taken. Messages are editable in the Automation tab. **E-mail only: SMS and WhatsApp are not built (no provider).** If e-mail is not set up, reminders are held back and sent once it works. See `docs/scheduler.md`.

## 8. Phase 2: invitation links that carry the offer (2026-11-29)

The existing single-use, expiring, PIN-protected invitation link can now carry the commercial offer: plan, billing cycle (monthly, annual, one-time), how it starts (free trial, waiting for first payment, complimentary), trial days and the agreed price. The price is fixed when the link is made, so changing the plan's list price later does not change an offer already sent. The sign-up page shows the customer their plan and price before they register. When they sign up, the subscription is created in the same database transaction as the business, so a failed sign-up leaves nothing half-made. If the plan was archived or switched off in the meantime, sign-up stops with a clear message and the link stays usable. The plan's features are added to the package's own features (a hotel keeps its hotel modules). A plan an invitation points at cannot be deleted (archive it). Links without an offer behave exactly as before. Migration `20270101090000_invite_offer` (nullable columns only). The customer billing page (status, history, receipts, pay by M-Pesa) already exists from Phase 1 under Settings > Subscription. Also added: an "Add the standard nexaPOS plans" button that creates the brochure price list without touching existing plans.

## 9. Phase 5: revenue dashboard (2026-11-29)

Super Admin > Revenue: monthly and yearly recurring revenue, paying customers, money collected in a chosen period (by method and plan), a 12-month chart, payments waiting for approval and refunds shown apart, new and lost customers (the rate is approximate and says so), trials ending soon, renewals due in 30 days (including ones already late), and a CSV download of approved and refunded payments (spreadsheet-formula safe). Every figure is computed on the server from subscriptions, approved payments and subscription history; the page explains how. No migration. **Not built yet:** subscription invoices as PDFs (receipts exist from Phase 1 and say they are not tax invoices; a proper invoice needs your decision on KRA e-invoicing/eTIMS and your company details), revenue by country or sales agent (not recorded).

## 10. Phase 6 (first part): support, installation and training, connection health (2026-11-29)

**Support tickets.** The business owner (only) opens requests from Settings > Help and support and reads replies; every call is tied to the business in the request, so one business cannot see another's. It stays open when a subscription is restricted (a business that cannot work can still ask for help and pay). Limits: 10 new requests and 30 messages per business per hour. Super Admin > Operations > Support requests: list by status, read the conversation, reply, set priority and status; a reply is also e-mailed to the owner when e-mail is set up, and shows as "New reply" in their app either way. Replies and changes are in the admin activity log. Tickets belong to the business and are removed with it on "Erase forever".

**Installation and training jobs.** Super Admin > Operations > Installation and training: customer (signed up or not), kind (installation, training, data import, other), date, fee, who is assigned, notes; requested, scheduled, done, cancelled; finished work cannot be reopened. Like payments, these are platform records and are kept when a business is erased. The fee is a record only: it does not bill anyone.

**Payment connection health.** Read-only list of each business's M-Pesa and Pesapal connection: switched on or not, last connection test (a test only counts for the settings it ran against), paid and failed or unconfirmed payments in the last 7 days; connections that are on but untested or failing are highlighted. Keys and secrets are never read or shown.

Migration `20270102090000_operations` (3 new tables; nothing existing changed).

**Deliberately not built yet, and why**
- **Platform staff roles.** Letting people other than you sign in to the Super Admin changes who can reach every customer's data and your money. It needs your decisions first (who, what each role may do, how they sign in, whether 2FA is mandatory). I will propose a design and wait for your approval instead of building it blind.
- **Global settings page.** Today the settings that matter (company details on quotations, mail, M-Pesa keys) live in their own places or in server variables; a second copy in a database page would create two sources of truth. To be decided with you.
- Notifications to you when a ticket arrives (the Operations tab shows the count; no e-mail to you yet).

## 11. Phase 7: licences for local installs (2026-11-29)

Signed (Ed25519) licence files bound to one device, issued and managed in Super Admin > Licences, plus a public check-in endpoint and a verification library for the future installer. Perpetual or fixed-term, offline window and grace period, optional maintenance end date, limits (staff, branches, terminals) and features copied from a plan, device change, revoke with a reason, full history. The signing key lives only in the server environment (`LICENSE_SIGNING_KEY`, made once with `scripts/licence-keygen.mjs`). Migration `20270103090000_licences` (2 new tables). **Not enforced anywhere yet because there is no local installer**: see `docs/licensing.md` for exactly what a licence does and does not protect. The Electron / Windows installer itself is a separate project.
