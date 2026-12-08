import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { approveStocktake, cancelStocktake, countProduct, getStocktake, listStocktakes, removeLine, startStocktake } from "./stocktake.service.js";

const router = Router();
const ctx = (req: BusinessRequest) => ({ businessId: req.businessId!, branchId: req.branchId!, userId: BigInt(req.user!.userId) });
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];
const id = (req: BusinessRequest) => String(req.params.id);

router.get("/", ...auth, requirePermission("inventory.view"), run((req) => listStocktakes(ctx(req))));
router.get("/:id", ...auth, requirePermission("inventory.view"), run((req) => getStocktake(ctx(req), id(req))));
router.post("/", ...auth, requirePermission("inventory.adjust"), run((req) => startStocktake(ctx(req), req.body ?? {}), 201));
router.put("/:id/count", ...auth, requirePermission("inventory.adjust"), run((req) => countProduct(ctx(req), id(req), req.body ?? {})));
router.delete("/:id/lines/:productId", ...auth, requirePermission("inventory.adjust"), run((req) => removeLine(ctx(req), id(req), String(req.params.productId)).then(() => ({ removed: true }))));
router.post("/:id/approve", ...auth, requirePermission("inventory.adjust"), run((req) => approveStocktake(ctx(req), id(req))));
router.post("/:id/cancel", ...auth, requirePermission("inventory.adjust"), run((req) => cancelStocktake(ctx(req), id(req)).then(() => ({ cancelled: true }))));

export default router;
