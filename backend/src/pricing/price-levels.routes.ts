import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { assignCustomer, checkMargin, createLevel, customersWithLevels, deleteLevel, levelPrices, listLevels, pricesForCustomer, setLevelPrices, setMinMargin, updateLevel } from "./price-levels.service.js";

const router = Router();
const ctx = (req: BusinessRequest) => ({ businessId: req.businessId! });
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];

router.get("/", ...auth, requirePermission("products.view"), run((req) => listLevels(ctx(req))));
router.post("/", ...auth, requirePermission("products.manage"), run((req) => createLevel(ctx(req), req.body ?? {}), 201));
router.put("/margin", ...auth, requirePermission("settings.manage"), run((req) => setMinMargin(ctx(req), req.body ?? {})));
router.post("/check", ...auth, requirePermission("sales.create"), run((req) => checkMargin(ctx(req), req.body ?? {})));
router.get("/customers", ...auth, requirePermission("customers.view"), run((req) => customersWithLevels(ctx(req))));
// What a customer pays on their level. The till calls this when a customer is chosen.
router.get("/for-customer/:id", ...auth, requirePermission("sales.create"), run((req) => pricesForCustomer(ctx(req), String(req.params.id))));
router.put("/customer/:id", ...auth, requirePermission("customers.manage"), run((req) => assignCustomer(ctx(req), String(req.params.id), req.body ?? {})));
router.put("/:id", ...auth, requirePermission("products.manage"), run((req) => updateLevel(ctx(req), String(req.params.id), req.body ?? {})));
router.delete("/:id", ...auth, requirePermission("products.manage"), run((req) => deleteLevel(ctx(req), String(req.params.id))));
router.get("/:id/prices", ...auth, requirePermission("products.view"), run((req) => levelPrices(ctx(req), String(req.params.id))));
router.put("/:id/prices", ...auth, requirePermission("products.manage"), run((req) => setLevelPrices(ctx(req), String(req.params.id), req.body ?? {})));

export default router;
