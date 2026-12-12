import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { archiveEmpty, createEmpty, listEmpties, recentMovements, recordMovement, updateEmpty } from "./empties.service.js";
import { getSettings, linkTots, listProducts, listTots, openBottles, saveSettings, setAlcohol, totReport, unlinkTots } from "./liquor.service.js";

const router = Router();
const ctx = (req: BusinessRequest) => ({ businessId: req.businessId!, branchId: req.branchId!, userId: BigInt(req.user!.userId) });
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];

// The till reads the rules; the owner sets them.
router.get("/settings", ...auth, requirePermission("sales.create", "products.view"), run((req) => getSettings(ctx(req))));
router.put("/settings", ...auth, requirePermission("settings.manage"), run((req) => saveSettings(ctx(req), req.body ?? {})));
router.get("/products", ...auth, requirePermission("products.view"), run((req) => listProducts(ctx(req))));
router.put("/products", ...auth, requirePermission("products.manage"), run((req) => setAlcohol(ctx(req), req.body ?? {})));
router.get("/tots", ...auth, requirePermission("products.view"), run((req) => listTots(ctx(req))));
router.post("/tots", ...auth, requirePermission("products.manage"), run((req) => linkTots(ctx(req), req.body ?? {}), 201));
router.get("/tots/report", ...auth, requirePermission("inventory.view"), run((req) => totReport(ctx(req))));
router.post("/tots/:id/open", ...auth, requirePermission("inventory.adjust"), run((req) => openBottles(ctx(req), String(req.params.id), req.body ?? {})));
router.delete("/tots/:id", ...auth, requirePermission("products.manage"), run((req) => unlinkTots(ctx(req), String(req.params.id))));

// Returnable crates and bottles: the types and their deposit, the stock held, and what moved.
router.get("/empties", ...auth, requirePermission("sales.create", "products.view"), run((req) => listEmpties(ctx(req))));
router.get("/empties/movements", ...auth, requirePermission("inventory.view"), run((req) => recentMovements(ctx(req))));
router.post("/empties", ...auth, requirePermission("products.manage"), run((req) => createEmpty(ctx(req), req.body ?? {}), 201));
router.put("/empties/:id", ...auth, requirePermission("products.manage"), run((req) => updateEmpty(ctx(req), String(req.params.id), req.body ?? {})));
router.delete("/empties/:id", ...auth, requirePermission("products.manage"), run((req) => archiveEmpty(ctx(req), String(req.params.id))));
router.post("/empties/:id/move", ...auth, requirePermission("inventory.adjust"), run((req) => recordMovement(ctx(req), String(req.params.id), req.body ?? {})));

export default router;
