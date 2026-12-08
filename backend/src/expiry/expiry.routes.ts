import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { batchesFor, deleteBatch, expiringSoon, recordBatch } from "./expiry.service.js";

const router = Router();
const ctx = (req: BusinessRequest) => ({ businessId: req.businessId!, branchId: req.branchId!, userId: BigInt(req.user!.userId) });
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];

router.get("/soon", ...auth, requirePermission("inventory.view"), run((req) => expiringSoon(ctx(req), Number(req.query.days ?? 30))));
router.get("/product/:id", ...auth, requirePermission("inventory.view"), run((req) => batchesFor(ctx(req), String(req.params.id))));
router.post("/", ...auth, requirePermission("inventory.adjust"), run((req) => recordBatch(ctx(req), req.body ?? {}), 201));
router.delete("/:id", ...auth, requirePermission("inventory.adjust"), run((req) => deleteBatch(ctx(req), String(req.params.id)).then(() => ({ deleted: true }))));

export default router;
