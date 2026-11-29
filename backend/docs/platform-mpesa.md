# nexaPOS's own M-Pesa (subscription payments)

This is separate from the M-Pesa each business connects to take money from its own customers. It is how **nexaPOS collects subscription fees**: the owner opens Settings > Subscription, enters a Safaricom number, and gets an STK prompt on that phone.

## How it stays safe
- The amount is worked out by the server from the subscription. The browser only chooses the phone and how many months or years.
- A callback from Safaricom is only a hint. A payment is approved only after Safaricom's own status query says it succeeded.
- A payment is approved once, no matter how many callbacks or polls arrive.
- Anything unclear (a different amount, a receipt already used, no answer for 20 minutes) stays **pending** in Super Admin > Payments for a person to decide. Money is never silently credited or dropped.
- The credentials exist only as server environment variables. They are never stored in the database, shown in the browser, or returned by any API.

## Set it up (Render > your backend > Environment)
Never paste these values into chat, email or the repo.

| Variable | Value |
|---|---|
| `PLATFORM_MPESA_CONSUMER_KEY` | From your Daraja app on https://developer.safaricom.co.ke |
| `PLATFORM_MPESA_CONSUMER_SECRET` | Same Daraja app |
| `PLATFORM_MPESA_SHORTCODE` | Your paybill number (or the till's store/head-office number) |
| `PLATFORM_MPESA_PASSKEY` | The Lipa Na M-Pesa Online passkey Safaricom gives you for that shortcode |
| `PLATFORM_MPESA_ENV` | `sandbox` while testing, `production` when live (default `sandbox`) |
| `PLATFORM_MPESA_TYPE` | `paybill` (default) or `till` |
| `PLATFORM_MPESA_TILL` | Only for `till`: the till number, if different from the shortcode |
| `PUBLIC_API_URL` | Your backend's public address, e.g. `https://<service>.onrender.com`. Safaricom calls back here, so it must be `https://` |

Until the four required `PLATFORM_MPESA_*` values are set, owners do not see the M-Pesa button and Super Admin > Payments says "not set up". After saving, Render redeploys.

## Going live
1. Test in `sandbox` first (Daraja gives sandbox keys and a test shortcode, 174379).
2. Get your own paybill/till approved for Lipa Na M-Pesa Online (STK) on the Daraja portal and note its passkey.
3. Switch `PLATFORM_MPESA_ENV` to `production` and use the production key, secret, shortcode and passkey.
4. Make one small real payment and check it appears approved with a receipt number in Super Admin > Payments.

## When something looks wrong
- **"Not set up"** in Payments: a required variable is missing; the page lists which.
- **Prompt never arrives**: wrong phone, or the shortcode is not enabled for STK. Check the Daraja portal.
- **Payment stays pending after the owner paid**: open Super Admin > Payments, compare with the M-Pesa statement, and approve it by hand (with a reason) if the money is there.
