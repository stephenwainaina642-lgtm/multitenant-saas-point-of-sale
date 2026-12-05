import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { dispensingRegister, listBatches, listClaims, moveClaim, listItems, receiveBatch, setItem } from "./pharmacy.js";
import { AppError } from "../lib/errors.js";

const router = Router();
const wrap = (fn: (req: BusinessRequest, res: Response) => Promise<unknown>) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req, res).catch((e) => (e instanceof AppError ? res.status(e.status).json({ success: false, message: e.message }) : next(e)));
};
const view = [authenticate, requireBusinessAccess, requirePermission("inventory.view")];
const change = [authenticate, requireBusinessAccess, requirePermission("inventory.adjust")];

router.get("/items", ...view, wrap(async (req, res) => { res.json({ success: true, data: await listItems(req.businessId!) }); }));
router.put("/items/:id", ...change, wrap(async (req, res) => { await setItem(req.businessId!, String(req.params.id), req.body ?? {}); res.json({ success: true, message: "Drug details saved" }); }));
router.get("/batches", ...view, wrap(async (req, res) => { res.json({ success: true, data: await listBatches(req.businessId!, req.query.all === "true") }); }));
router.post("/batches", ...change, wrap(async (req, res) => {
  await receiveBatch(req.businessId!, req.branchId, req.user!.userId, req.body ?? {});
  res.status(201).json({ success: true, message: "Batch received" });
}));
router.get("/dispensing", ...view, wrap(async (req, res) => {
  res.json({ success: true, data: await dispensingRegister(req.businessId!, req.query.from as string | undefined, req.query.to as string | undefined, req.query.controlled === "true") });
}));

router.get("/claims", ...view, wrap(async (req, res) => { res.json({ success: true, data: await listClaims(req.businessId!, req.query.status as string | undefined) }); }));
router.post("/claims/:id/status", authenticate, requireBusinessAccess, requirePermission("payments.create"), wrap(async (req, res) => {
  await moveClaim(req.businessId!, String(req.params.id), req.body ?? {});
  res.json({ success: true, message: "Claim updated" });
}));

export default router;
