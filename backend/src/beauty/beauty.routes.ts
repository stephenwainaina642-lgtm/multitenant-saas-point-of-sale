import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { archiveStylist, clientsOverview, commissionReport, createAppointment, createService, getProfile, listAppointments, listServices, listStylists, markServices, removeService, saveProfile, saveStylist, updateAppointment, updateService } from "./beauty.service.js";

const router = Router();
const ctx = (req: BusinessRequest) => ({ businessId: req.businessId!, userId: BigInt(req.user!.userId) });
const run = (fn: (req: BusinessRequest) => Promise<unknown>, status = 200) => (req: BusinessRequest, res: Response, next: NextFunction) => {
  fn(req).then((data) => res.status(status).json({ success: true, data })).catch(next);
};
const auth = [authenticate, requireBusinessAccess];
const q = (v: unknown) => (typeof v === "string" ? v : "");
const body = (req: BusinessRequest) => (req.body ?? {}) as Record<string, unknown>;

router.get("/stylists", ...auth, requirePermission("sales.create", "customers.view"), run((req) => listStylists(ctx(req))));
router.post("/stylists", ...auth, requirePermission("settings.manage"), run((req) => saveStylist(ctx(req), body(req)), 201));
router.put("/stylists/:id", ...auth, requirePermission("settings.manage"), run((req) => saveStylist(ctx(req), body(req), String(req.params.id))));
router.delete("/stylists/:id", ...auth, requirePermission("settings.manage"), run((req) => archiveStylist(ctx(req), String(req.params.id))));

router.get("/services", ...auth, requirePermission("sales.create", "products.view"), run((req) => listServices(ctx(req))));
router.post("/services", ...auth, requirePermission("products.manage"), run((req) => createService(ctx(req), body(req)), 201));
router.post("/services/mark", ...auth, requirePermission("products.manage"), run((req) => markServices(ctx(req), body(req))));
router.put("/services/:id", ...auth, requirePermission("products.manage"), run((req) => updateService(ctx(req), String(req.params.id), body(req))));
router.delete("/services/:id", ...auth, requirePermission("products.manage"), run((req) => removeService(ctx(req), String(req.params.id))));

router.get("/commission", ...auth, requirePermission("reports.view"), run((req) => commissionReport(ctx(req), q(req.query.from), q(req.query.to))));

router.get("/appointments", ...auth, requirePermission("sales.create"), run((req) => listAppointments(ctx(req), q(req.query.day))));
router.post("/appointments", ...auth, requirePermission("sales.create"), run((req) => createAppointment(ctx(req), body(req)), 201));
router.put("/appointments/:id", ...auth, requirePermission("sales.create"), run((req) => updateAppointment(ctx(req), String(req.params.id), body(req))));

router.get("/clients", ...auth, requirePermission("customers.view"), run((req) => clientsOverview(ctx(req), q(req.query.days))));
router.get("/clients/:id", ...auth, requirePermission("customers.view"), run((req) => getProfile(ctx(req), String(req.params.id))));
router.put("/clients/:id", ...auth, requirePermission("customers.manage"), run((req) => saveProfile(ctx(req), String(req.params.id), body(req))));

export default router;
