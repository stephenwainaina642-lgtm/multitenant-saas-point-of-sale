import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { createPack, deletePack, listPacks, updatePack } from "./packs.service.js";

const router = Router();
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];

router.get("/active", ...auth, requirePermission("sales.create"), run((req) => listPacks(req.businessId!, true)));
router.get("/", ...auth, requirePermission("products.view"), run((req) => listPacks(req.businessId!)));
router.post("/", ...auth, requirePermission("products.manage"), run((req) => createPack(req.businessId!, req.body ?? {}), 201));
router.put("/:id", ...auth, requirePermission("products.manage"), run((req) => updatePack(req.businessId!, String(req.params.id), req.body ?? {})));
router.delete("/:id", ...auth, requirePermission("products.manage"), run((req) => deletePack(req.businessId!, String(req.params.id)).then(() => ({ deleted: true }))));

export default router;
