import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess, type BusinessRequest } from "../auth/business.middleware.js";
import { billingSummaryFor } from "../platform/billing.js";
import { createRequest, getRequest, platformMpesaConfig } from "../platform/platform-mpesa.js";
import { createRequest as createPesapal, getRequest as getPesapal, platformPesapalConfig } from "../platform/platform-pesapal.js";

/**
 * What a business owner sees about their own subscription: plan, status, renewal date, limits and what they have used,
 * and receipts. Read-only and owner-only; it stays reachable when the subscription is restricted so it can be renewed.
 * Plan changes and payments are made by the platform owner, never from here.
 */
const router = Router();
const payLimiter = rateLimit({ windowMs: 60_000, limit: Number(process.env.PLATFORM_PAY_LIMIT) || 10, standardHeaders: "draft-7", legacyHeaders: false, handler: (_q, r) => { r.status(429).json({ success: false, message: "Too many requests. Please wait a minute." }); } });
router.get("/", authenticate, requireBusinessAccess, async (req: BusinessRequest, res, next) => {
  try {
    if (!req.isBusinessOwner) return res.status(403).json({ success: false, message: "Only the business owner can see billing" });
    res.json({ success: true, data: { ...(await billingSummaryFor(req.businessId!)), mpesaAvailable: platformMpesaConfig() !== null, pesapalAvailable: platformPesapalConfig() !== null } });
  } catch (e) { next(e); }
});

// Pay the subscription by M-Pesa. Owner only. The amount is decided by the server from the subscription.
router.post("/mpesa", authenticate, requireBusinessAccess, payLimiter, async (req: BusinessRequest, res, next) => {
  try {
    if (!req.isBusinessOwner) return res.status(403).json({ success: false, message: "Only the business owner can pay the subscription" });
    res.status(201).json({ success: true, data: await createRequest(req.businessId!, BigInt(req.user!.userId), req.body?.phone, req.body?.periods) });
  } catch (e) { next(e); }
});
router.get("/mpesa/:id", authenticate, requireBusinessAccess, async (req: BusinessRequest, res, next) => {
  try {
    if (!req.isBusinessOwner) return res.status(403).json({ success: false, message: "Only the business owner can see this" });
    res.json({ success: true, data: await getRequest(req.businessId!, String(req.params.id)) });
  } catch (e) { next(e); }
});

// Pay the subscription by card / mobile money on Pesapal's own page. Owner only; the server decides the amount.
router.post("/pesapal", authenticate, requireBusinessAccess, payLimiter, async (req: BusinessRequest, res, next) => {
  try {
    if (!req.isBusinessOwner) return res.status(403).json({ success: false, message: "Only the business owner can pay the subscription" });
    res.status(201).json({ success: true, data: await createPesapal(req.businessId!, BigInt(req.user!.userId), req.body?.periods) });
  } catch (e) { next(e); }
});
router.get("/pesapal/:id", authenticate, requireBusinessAccess, async (req: BusinessRequest, res, next) => {
  try {
    if (!req.isBusinessOwner) return res.status(403).json({ success: false, message: "Only the business owner can see this" });
    res.json({ success: true, data: await getPesapal(req.businessId!, String(req.params.id)) });
  } catch (e) { next(e); }
});
export default router;
