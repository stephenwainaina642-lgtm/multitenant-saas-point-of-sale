# Setting up e-mail (makes "Forgot password?" work)

nexaPOS sends one kind of e-mail: the password-reset link. Without the settings below, the
"Forgot password?" screen says e-mail is not set up. (Staff can still be reset by the owner from
Employees, and owners by the platform admin.)

**On Render's free plan use Option 0.** Render blocks every SMTP port (25, 465, 587) on free services, so Options A and B below
time out there and nothing is ever sent. Option 0 sends over HTTPS (port 443), which is allowed.

## Option 0: Brevo over HTTPS (works on Render free; free for 300 e-mails a day)
1. Create a free account at https://www.brevo.com.
2. Add and verify the address the e-mails will come from: Brevo -> Senders, Domains & Dedicated IPs -> Senders -> Add a sender.
   Brevo sends a confirmation e-mail to that address; click the link in it. (A Gmail address works for a start.)
3. Create an API key: Brevo -> SMTP & API -> API Keys -> Generate a new API key. Copy it once. It goes only into Render.
4. In Render: your service -> Environment -> add:

   | Key | Value |
   |---|---|
   | `BREVO_API_KEY` | the API key from step 3 |
   | `MAIL_FROM` | `nexaPOS <the address you verified in step 2>` |
   | `APP_URL` | `https://multitenant-saas-point-of-sale.vercel.app` (no trailing slash) |

   Leave the `SMTP_*` settings out. If both are present, Brevo is used.
5. Save and deploy. Then follow "Test it" below. If Brevo refuses a message (for example the sender is not verified),
   Render -> Logs shows "Brevo refused the e-mail" with the reason.

Reset e-mails sent "from" a Gmail address through Brevo may land in Spam. When you have your own domain, verify it in Brevo
(Senders, Domains) and use an address on it for `MAIL_FROM`.

## Options A and B: SMTP (only where SMTP is allowed: your own server, a paid Render plan, Railway, a VPS)
You need an e-mail account that is allowed to send through SMTP. Pick ONE of the options.

## Option A: Gmail with an App Password (quickest, fine for a start)
Limit: about 500 e-mails a day, and the "from" address is the Gmail address.

1. Use a Google account for the business, e.g. `nexapos.mail@gmail.com`.
2. Turn on 2-Step Verification: https://myaccount.google.com/security
3. Create an App Password: https://myaccount.google.com/apppasswords
   - Name it "nexaPOS", click Create, copy the 16 letters (spaces do not matter).
   - Do not paste this password into any chat. It goes only into Render (step below).
4. In Render: your service -> Environment -> add:

   | Key | Value |
   |---|---|
   | `SMTP_HOST` | `smtp.gmail.com` |
   | `SMTP_PORT` | `587` |
   | `SMTP_SECURE` | `0` |
   | `SMTP_USER` | the Gmail address |
   | `SMTP_PASS` | the 16-letter app password |
   | `MAIL_FROM` | `nexaPOS <nexapos.mail@gmail.com>` |
   | `APP_URL` | `https://multitenant-saas-point-of-sale.vercel.app` (no trailing slash) |

5. Save. Render redeploys. If `SMTP_HOST` is set but `MAIL_FROM` or `APP_URL` is missing, the server
   refuses to start and the deploy log says so.

## Option B: a transactional e-mail service (better once you have customers)
Brevo, Resend, Mailgun, Amazon SES or Zoho all give you the same five values (host, port, user,
password, from-address). Use port `587` with `SMTP_SECURE=0`, or port `465` with `SMTP_SECURE=1`.
Their free tiers cover this use. Verify your own domain with them (SPF/DKIM) so reset e-mails do
not land in spam; Gmail App Passwords skip this because the mail is sent as Gmail.

## Test it
1. Open the site, click "Forgot password?", enter an owner's e-mail.
2. The page always replies "if that account exists, a link was sent" (it never reveals which e-mails
   are registered). The e-mail should arrive within a minute; check Spam the first time.
3. Click the link; it opens the site with a "choose a new password" form. Links work once and expire.
4. If nothing arrives: Render -> Logs, search for "mail" to see the error. Common causes: wrong app
   password, 2-Step Verification off, `SMTP_SECURE` wrong for the port, or `APP_URL` mistyped.

Reset requests are rate-limited, and setting a new password signs the user out everywhere.
