import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { collectLayby, getLayby, listLaybys, payLayby } from "./layby.service.js";

const router = Router();
const actorOf = (req: BusinessRequest) => ({ userId: req.user!.userId, onlyOwnSales: !req.permissions?.has("sales.view_all") });
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};

router.get("/", authenticate, requireBusinessAccess, requirePermission("sales.create"), run((req) => listLaybys(req.businessId!, String(req.query.status ?? "open"), actorOf(req))));
router.get("/:id", authenticate, requireBusinessAccess, requirePermission("sales.create"), run((req) => getLayby(req.businessId!, String(req.params.id), actorOf(req))));
router.post("/:id/payments", authenticate, requireBusinessAccess, requirePermission("payments.create"), run((req) => payLayby(req.businessId!, String(req.params.id), actorOf(req), req.body ?? {}), 201));
router.post("/:id/collect", authenticate, requireBusinessAccess, requirePermission("sales.create"), run((req) => collectLayby(req.businessId!, String(req.params.id), actorOf(req))));
// Cancelling is the normal sale void: POST /api/sales/:id/void { reason, refundMethod } (needs sales.void).

export default router;
