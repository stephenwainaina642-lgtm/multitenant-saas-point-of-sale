import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { etimsStatusForSale, retryPending, signDocument } from "./signing.js";
import { activate, checkConnection, getSettings, saveSettings, setEnabled } from "./settings.js";

const router = Router();
const wrap = (fn: (req: BusinessRequest, res: Response) => Promise<unknown>) => (req: BusinessRequest, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const guard = [authenticate, requireBusinessAccess, requirePermission("settings.manage")];

router.get("/", ...guard, wrap(async (req, res) => { res.json({ success: true, data: await getSettings(req.businessId!) }); }));
router.put("/", ...guard, wrap(async (req, res) => { res.json({ success: true, message: "eTIMS settings saved", data: await saveSettings(req.businessId!, req.body ?? {}) }); }));
router.post("/activate", ...guard, wrap(async (req, res) => { res.json({ success: true, message: "Device activated with KRA", data: await activate(req.businessId!) }); }));
router.post("/check", ...guard, wrap(async (req, res) => { res.json({ success: true, message: "KRA connection works", data: await checkConnection(req.businessId!) }); }));
router.post("/enable", ...guard, wrap(async (req, res) => { res.json({ success: true, data: await setEnabled(req.businessId!, req.body?.enabled === true) }); }));

router.post("/retry", authenticate, requireBusinessAccess, requirePermission("sales.create"), wrap(async (req, res) => {
  res.json({ success: true, data: await retryPending(req.businessId!) });
}));

router.get("/sales/:id", authenticate, requireBusinessAccess, requirePermission("sales.create"), wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(404, "Sale not found");
  const [s] = await prisma.$queryRaw<{ id: bigint }[]>`select id from sales where public_id = ${id}::uuid and business_id = ${req.businessId!}`;
  if (!s) throw new AppError(404, "Sale not found");
  res.json({ success: true, data: await etimsStatusForSale(req.businessId!, s.id) });
}));

router.post("/sales/:id/retry", authenticate, requireBusinessAccess, requirePermission("sales.create"), wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(404, "Sale not found");
  const [s] = await prisma.$queryRaw<{ id: bigint }[]>`select id from sales where public_id = ${id}::uuid and business_id = ${req.businessId!}`;
  if (!s) throw new AppError(404, "Sale not found");
  await signDocument(req.businessId!, s.id, "NS");
  await signDocument(req.businessId!, s.id, "NC");
  res.json({ success: true, data: await etimsStatusForSale(req.businessId!, s.id) });
}));

export default router;
