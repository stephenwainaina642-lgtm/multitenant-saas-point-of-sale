import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { handleCallback } from "./platform-mpesa.js";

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
export default router;
