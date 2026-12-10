import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { ageing, setTerms, statement } from "./credit.service.js";

const router = Router();
const ctx = (req: BusinessRequest) => ({ businessId: req.businessId! });
const run = (fn: (req: BusinessRequest) => Promise<unknown>) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];

router.get("/ageing", ...auth, requirePermission("customers.view"), run((req) => ageing(ctx(req))));
router.get("/statement/:id", ...auth, requirePermission("customers.view"), run((req) => statement(ctx(req), String(req.params.id))));
router.put("/terms/:id", ...auth, requirePermission("customers.manage"), run((req) => setTerms(ctx(req), String(req.params.id), req.body ?? {})));

export default router;
