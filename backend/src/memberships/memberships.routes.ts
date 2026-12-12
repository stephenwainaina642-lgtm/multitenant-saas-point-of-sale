import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { adjust, archivePlan, cancel, checkIn, createPlan, freeze, listMembers, listPlans, summary, todaysCheckIns, unfreeze, updatePlan } from "./memberships.service.js";

const router = Router();
const ctx = (req: BusinessRequest) => ({ businessId: req.businessId!, userId: BigInt(req.user!.userId) });
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];

router.get("/plans", ...auth, requirePermission("sales.create", "products.view"), run((req) => listPlans(ctx(req))));
router.post("/plans", ...auth, requirePermission("products.manage"), run((req) => createPlan(ctx(req), req.body ?? {}), 201));
router.put("/plans/:id", ...auth, requirePermission("products.manage"), run((req) => updatePlan(ctx(req), String(req.params.id), req.body ?? {})));
router.delete("/plans/:id", ...auth, requirePermission("products.manage"), run((req) => archivePlan(ctx(req), String(req.params.id))));

router.get("/summary", ...auth, requirePermission("customers.view", "sales.create"), run((req) => summary(ctx(req))));
router.get("/members", ...auth, requirePermission("customers.view", "sales.create"), run((req) => listMembers(ctx(req), { state: req.query.state, q: req.query.q })));
router.get("/checkins/today", ...auth, requirePermission("customers.view", "sales.create"), run((req) => todaysCheckIns(ctx(req))));
router.post("/checkin", ...auth, requirePermission("customers.view", "sales.create"), run((req) => checkIn(ctx(req), req.body ?? {})));
router.post("/members/:id/freeze", ...auth, requirePermission("customers.manage"), run((req) => freeze(ctx(req), String(req.params.id))));
router.post("/members/:id/unfreeze", ...auth, requirePermission("customers.manage"), run((req) => unfreeze(ctx(req), String(req.params.id))));
router.post("/members/:id/cancel", ...auth, requirePermission("customers.manage"), run((req) => cancel(ctx(req), String(req.params.id))));
router.post("/members/:id/adjust", ...auth, requirePermission("customers.manage"), run((req) => adjust(ctx(req), String(req.params.id), req.body ?? {})));

export default router;
