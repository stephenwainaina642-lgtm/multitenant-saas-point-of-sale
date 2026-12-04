import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { handleCallback } from "./platform-mpesa.js";
import { handleIpn } from "./platform-pesapal.js";

/** Public (Safaricom cannot sign in). Safe because the URL carries a secret token and a callback never pays by itself. */
const router = Router();
const limiter = rateLimit({ windowMs: 60_000, limit: Number(process.env.MPESA_CALLBACK_LIMIT) || 120, standardHeaders: "draft-7", legacyHeaders: false, handler: (_q, r) => { r.status(429).json({ success: false, message: "Too many requests" }); } });
router.post("/mpesa/:token", limiter, (req, res, next) => {
  handleCallback(String(req.params.token), req.body)
    .then((found) => {
      if (!found) { res.status(404).json({ success: false, message: "Not found" }); return; }
      res.json({ ResultCode: 0, ResultDesc: "Accepted" });
    })
    .catch(next);
});

// Pesapal's notification (a GET). It only triggers a status check at Pesapal; it never pays by itself.
router.all("/pesapal", limiter, (req, res, next) => {
  const q = { ...req.query, ...(typeof req.body === "object" && req.body ? req.body : {}) } as Record<string, unknown>;
  const trackingId = q.OrderTrackingId, reference = q.OrderMerchantReference;
  handleIpn(trackingId, reference)
    .then(() => res.json({ orderNotificationType: String(q.OrderNotificationType ?? "IPNCHANGE").slice(0, 20), orderTrackingId: String(trackingId ?? "").slice(0, 100), orderMerchantReference: String(reference ?? "").slice(0, 50), status: 200 }))
    .catch(next);
});
// Where the customer lands after paying. Says nothing about success: the app finds that out from Pesapal itself.
router.get("/pesapal/return", limiter, (_req, res) => {
  res.status(200).type("html").send(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment submitted</title>` +
    `<body style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;text-align:center"><h1 style="font-size:1.4rem">Thank you</h1>` +
    `<p>Your payment is being confirmed. You can close this page and go back to nexaPOS: your subscription updates as soon as Pesapal confirms it.</p></body></html>`
  );
});

export default router;
