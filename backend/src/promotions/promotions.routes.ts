import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { activePromotions, createPromotion, deletePromotion, listPromotions, updatePromotion } from "./promotions.service.js";

const router = Router();
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];

// The till reads the running offers; managing them needs product management.
router.get("/active", ...auth, requirePermission("sales.create"), run((req) => activePromotions(req.businessId!)));
router.get("/", ...auth, requirePermission("products.view"), run((req) => listPromotions(req.businessId!)));
router.post("/", ...auth, requirePermission("products.manage"), run((req) => createPromotion(req.businessId!, req.body ?? {}), 201));
router.put("/:id", ...auth, requirePermission("products.manage"), run((req) => updatePromotion(req.businessId!, String(req.params.id), req.body ?? {})));
router.delete("/:id", ...auth, requirePermission("products.manage"), run((req) => deletePromotion(req.businessId!, String(req.params.id)).then(() => ({ deleted: true }))));

export default router;
