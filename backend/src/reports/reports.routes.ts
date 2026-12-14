import { Router } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { getBusyHoursController, getInsightsController, getReportsController, getVatReportController } from "./reports.controller.js";

const router = Router();

router.get(
  "/",
  authenticate,
  requireBusinessAccess,
  requirePermission("reports.view"),
  getReportsController
);

router.get(
  "/vat",
  authenticate,
  requireBusinessAccess,
  requirePermission("reports.view"),
  getVatReportController
);

router.get(
  "/insights",
  authenticate,
  requireBusinessAccess,
  requirePermission("reports.view"),
  getInsightsController
);

router.get(
  "/busy-hours",
  authenticate,
  requireBusinessAccess,
  requirePermission("reports.view"),
  getBusyHoursController
);

export default router;
