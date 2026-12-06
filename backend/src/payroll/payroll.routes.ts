import { Router } from "express";
import type { NextFunction, Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { AppError } from "../lib/errors.js";
import * as svc from "./payroll.service.js";

const router = Router();
const callbackLimiter = rateLimit({ windowMs: 60_000, limit: Number(process.env.MPESA_CALLBACK_LIMIT) || 120, standardHeaders: "draft-7", legacyHeaders: false, handler: (_q, r) => { r.status(429).json({ success: false, message: "Too many requests" }); } });
const pinLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false, keyGenerator: (req) => `${(req as BusinessRequest).businessId ?? ""}:${ipKeyGenerator(req.ip ?? "")}`, handler: (_q, r) => { r.status(429).json({ success: false, message: "Too many requests. Wait a minute." }); } });

// Safaricom calls these. No sign-in: the business's secret token in the address and our own originator id identify the payout.
const accepted = { ResultCode: 0, ResultDesc: "Accepted" };
router.post("/callbacks/b2c/result/:token", callbackLimiter, async (req, res) => { await svc.handleCallback(String(req.params.token), "result", req.body).catch(() => undefined); res.json(accepted); });
router.post("/callbacks/b2c/timeout/:token", callbackLimiter, async (req, res) => { await svc.handleCallback(String(req.params.token), "timeout", req.body).catch(() => undefined); res.json(accepted); });

/** Payroll is for the business owner only (and the Payroll module, checked by requireBusinessAccess). */
function ownerOnly(req: BusinessRequest, res: Response, next: NextFunction) {
  if (!req.isBusinessOwner) return res.status(403).json({ success: false, message: "Only the business owner can use payroll." });
  next();
}
const guard = [authenticate, requireBusinessAccess, ownerOnly];
const wrap = (fn: (req: BusinessRequest, res: Response) => Promise<unknown>) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req, res).catch((e) => (e instanceof AppError ? res.status(e.status).json({ success: false, message: e.message }) : next(e)));
};
const uid = (req: BusinessRequest) => BigInt(req.user!.userId);
const id = (req: BusinessRequest, k = "id") => String(req.params[k]);

router.get("/settings", ...guard, wrap(async (req, res) => { res.json({ success: true, data: await svc.getSettings(req.businessId!) }); }));
router.put("/settings", ...guard, pinLimiter, wrap(async (req, res) => { await svc.saveSettings(req.businessId!, req.body ?? {}); res.json({ success: true, message: "Payout settings saved" }); }));
router.put("/pin", ...guard, pinLimiter, wrap(async (req, res) => { await svc.setPin(req.businessId!, req.body ?? {}); res.json({ success: true, message: "Payout PIN saved" }); }));
router.post("/settings/test", ...guard, pinLimiter, wrap(async (req, res) => { await svc.testConnection(req.businessId!); res.json({ success: true, message: "Safaricom accepted the saved credentials" }); }));

router.get("/employees", ...guard, wrap(async (req, res) => { res.json({ success: true, data: await svc.listEmployees(req.businessId!) }); }));
router.post("/employees", ...guard, wrap(async (req, res) => { res.status(201).json({ success: true, data: { id: await svc.createEmployee(req.businessId!, uid(req), req.body ?? {}) } }); }));
router.put("/employees/:id", ...guard, wrap(async (req, res) => { await svc.updateEmployee(req.businessId!, uid(req), id(req), req.body ?? {}); res.json({ success: true, message: "Employee saved" }); }));

router.get("/runs", ...guard, wrap(async (req, res) => { res.json({ success: true, data: await svc.listRuns(req.businessId!) }); }));
router.post("/runs", ...guard, wrap(async (req, res) => { res.status(201).json({ success: true, data: { id: await svc.createRun(req.businessId!, uid(req), req.body?.period) } }); }));
router.get("/runs/:id", ...guard, wrap(async (req, res) => { res.json({ success: true, data: await svc.getRun(req.businessId!, id(req)) }); }));
router.put("/runs/:id/items/:itemId", ...guard, wrap(async (req, res) => { await svc.editItem(req.businessId!, uid(req), id(req), id(req, "itemId"), req.body ?? {}); res.json({ success: true, message: "Saved" }); }));
router.post("/runs/:id/approve", ...guard, pinLimiter, wrap(async (req, res) => { await svc.approveRun(req.businessId!, uid(req), id(req), req.body?.pin); res.json({ success: true, message: "Payroll approved" }); }));
router.post("/runs/:id/cancel", ...guard, wrap(async (req, res) => { await svc.cancelRun(req.businessId!, uid(req), id(req)); res.json({ success: true, message: "Payroll cancelled" }); }));
router.post("/runs/:id/pay", ...guard, pinLimiter, wrap(async (req, res) => { res.json({ success: true, data: await svc.payRun(req.businessId!, uid(req), id(req), req.body?.pin) }); }));
router.post("/runs/:id/items/:itemId/pay", ...guard, pinLimiter, wrap(async (req, res) => { res.json({ success: true, data: await svc.payRun(req.businessId!, uid(req), id(req), req.body?.pin, id(req, "itemId")) }); }));
router.post("/runs/:id/items/:itemId/mark", ...guard, pinLimiter, wrap(async (req, res) => { await svc.markItem(req.businessId!, uid(req), id(req), id(req, "itemId"), req.body ?? {}); res.json({ success: true, message: "Saved" }); }));

export default router;
