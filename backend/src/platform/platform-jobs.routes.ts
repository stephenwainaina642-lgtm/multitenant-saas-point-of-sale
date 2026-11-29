import crypto from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { platformMailer } from "../auth/password-reset.js";
import { runJobs } from "./jobs.js";

/**
 * The trigger for scheduled work. A scheduler (GitHub Actions) calls it with a long secret in JOBS_TOKEN.
 * With no JOBS_TOKEN set the endpoint does not exist, and a wrong token changes nothing.
 */
const router = Router();
const limiter = rateLimit({ windowMs: 60_000, limit: 12, standardHeaders: "draft-7", legacyHeaders: false, handler: (_q, r) => { r.status(429).json({ success: false, message: "Too many requests" }); } });
const same = (a: string, b: string) => { const x = crypto.createHash("sha256").update(a).digest(); const y = crypto.createHash("sha256").update(b).digest(); return crypto.timingSafeEqual(x, y); };

router.post("/run", limiter, async (req, res, next) => {
  try {
    const expected = process.env.JOBS_TOKEN?.trim();
    if (!expected || expected.length < 24) return void res.status(404).json({ success: false, message: "Not found" });
    const given = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    if (!given || !same(given, expected)) return void res.status(401).json({ success: false, message: "Unauthorised" });
    const { config, send } = platformMailer();
    const run = await runJobs("schedule", { send, appUrl: config.appUrl });
    res.json({ success: true, data: { status: run.status, summary: run.summary, error: run.error } });
  } catch (e) { next(e); }
});
export default router;
