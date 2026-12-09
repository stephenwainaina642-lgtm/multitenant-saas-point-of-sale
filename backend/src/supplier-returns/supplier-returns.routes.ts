import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { createReturn, getReturn, listReturns } from "./supplier-returns.service.js";

const router = Router();
const ctx = (req: BusinessRequest) => ({ businessId: req.businessId!, branchId: req.branchId!, userId: BigInt(req.user!.userId) });
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];

router.get("/", ...auth, requirePermission("purchases.view"), run((req) => listReturns(ctx(req))));
router.get("/:id", ...auth, requirePermission("purchases.view"), run((req) => getReturn(ctx(req), String(req.params.id))));
router.post("/", ...auth, requirePermission("purchases.create"), run((req) => createReturn(ctx(req), req.body ?? {}), 201));

export default router;
