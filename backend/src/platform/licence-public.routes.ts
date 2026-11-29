import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { checkIn } from "./licences.js";

/** Public: a connected local install renews its licence here. No sign-in, so it is rate limited and answers unknown licences and wrong devices identically. */
const router = Router();
const limiter = rateLimit({ windowMs: 60_000, limit: Number(process.env.LICENCE_CHECKIN_LIMIT) || 20, standardHeaders: "draft-7", legacyHeaders: false, handler: (_q, r) => { r.status(429).json({ success: false, message: "Too many requests. Please try again in a minute." }); } });
router.post("/check-in", limiter, async (req, res, next) => {
  try { res.json({ success: true, data: await checkIn(req.body?.licenceId, req.body?.deviceId) }); } catch (e) { next(e); }
});
export default router;
