import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { authenticate, receivePush } from "./sync.service.js";

/** Cloud only. A shop server pushes its records here with the long token the super admin gave it; no user sign-in is involved. */
const router = Router();
const limiter = rateLimit({ windowMs: 60_000, limit: Number(process.env.SYNC_PUSH_LIMIT) || 120, standardHeaders: "draft-7", legacyHeaders: false, handler: (_q, r) => { r.status(429).json({ success: false, message: "Too many requests. Please try again in a minute." }); } });

router.post("/push", limiter, async (req, res, next) => {
  try {
    const h = req.header("authorization") ?? "";
    const link = await authenticate(h.startsWith("Bearer ") ? h.slice(7).trim() : undefined);
    const data = await receivePush(link, req.body);
    res.json({ success: true, data });
  } catch (e) { next(e); }
});

export default router;
