# Scheduler and reminders

## What runs
`POST /api/platform-jobs/run` (header `Authorization: Bearer <JOBS_TOKEN>`) runs one pass: subscription transitions, then reminders. The same pass runs from Super Admin > Automation > "Run checks now". Each pass is recorded in `platform_job_runs`; each reminder in `platform_reminders`.

## Setup (once)
1. Render > Environment: add `JOBS_TOKEN` = a long random value (24+ characters). Never paste it in chat. Without it the endpoint does not exist.
2. GitHub repo > Settings > Secrets and variables > Actions: add `JOBS_TOKEN` (same value) and `API_URL` (your Render address, e.g. `https://xxxx.onrender.com`).
3. `.github/workflows/scheduled-jobs.yml` then runs hourly (and can be run by hand from the Actions tab).
4. For e-mails: the SMTP variables, and `APP_URL` for the sign-in link.

## Guarantees
- Only one pass at a time (unique index on running rows; a run stuck for 10 minutes is marked failed).
- A reminder is never sent twice for the same renewal date; failed sends are retried up to 3 times.
- Nothing is deleted; expired businesses can still read and export.
- With no e-mail set up, reminders are held back without a record.
- Mail is at-least-once if the server dies in the middle of a send.
