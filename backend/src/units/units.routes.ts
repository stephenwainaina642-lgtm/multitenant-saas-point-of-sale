import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { createUnit, deleteUnit, listUnits, updateUnit } from "./units.service.js";

const router = Router();
const ctx = (req: BusinessRequest) => ({ businessId: req.businessId! });
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];

router.get("/product/:id", ...auth, requirePermission("products.view"), run((req) => listUnits(ctx(req), String(req.params.id))));
router.post("/product/:id", ...auth, requirePermission("products.manage"), run((req) => createUnit(ctx(req), String(req.params.id), req.body ?? {}), 201));
router.put("/:id", ...auth, requirePermission("products.manage"), run((req) => updateUnit(ctx(req), String(req.params.id), req.body ?? {})));
router.delete("/:id", ...auth, requirePermission("products.manage"), run((req) => deleteUnit(ctx(req), String(req.params.id))));

export default router;
