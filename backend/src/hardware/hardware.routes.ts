import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { archiveSite, createNote, createSite, listLocations, listNotes, listSites, markDelivered, marginReport, recentSales, setLocations, siteStatement, updateSite } from "./hardware.service.js";

const router = Router();
const ctx = (req: BusinessRequest) => ({ businessId: req.businessId!, userId: BigInt(req.user!.userId) });
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];
const q = (v: unknown) => (typeof v === "string" ? v : "");

router.get("/sites", ...auth, requirePermission("sales.create", "customers.view"), run((req) => listSites(ctx(req), q(req.query.customerId) || undefined)));
router.post("/sites", ...auth, requirePermission("customers.manage"), run((req) => createSite(ctx(req), req.body ?? {}), 201));
router.get("/sites/:id/statement", ...auth, requirePermission("customers.view"), run((req) => siteStatement(ctx(req), String(req.params.id))));
router.put("/sites/:id", ...auth, requirePermission("customers.manage"), run((req) => updateSite(ctx(req), String(req.params.id), req.body ?? {})));
router.delete("/sites/:id", ...auth, requirePermission("customers.manage"), run((req) => archiveSite(ctx(req), String(req.params.id))));

router.get("/deliveries", ...auth, requirePermission("sales.view_all"), run((req) => listNotes(ctx(req))));
router.get("/deliveries/sales", ...auth, requirePermission("sales.view_all"), run((req) => recentSales(ctx(req), q(req.query.q))));
router.post("/deliveries", ...auth, requirePermission("sales.create"), run((req) => createNote(ctx(req), req.body ?? {}), 201));
router.post("/deliveries/:id/delivered", ...auth, requirePermission("sales.create"), run((req) => markDelivered(ctx(req), String(req.params.id), req.body ?? {})));

router.get("/margins", ...auth, requirePermission("reports.view"), run((req) => marginReport(ctx(req), q(req.query.from), q(req.query.to))));
router.get("/locations", ...auth, requirePermission("products.view"), run((req) => listLocations(ctx(req))));
router.put("/locations", ...auth, requirePermission("products.manage"), run((req) => setLocations(ctx(req), req.body ?? {})));

export default router;
