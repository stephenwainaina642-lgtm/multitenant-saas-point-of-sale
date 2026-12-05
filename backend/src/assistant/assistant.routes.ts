import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { AppError } from "../lib/errors.js";
import { ask } from "./assistant.js";

const router = Router();
router.post("/ask", authenticate, requireBusinessAccess, requirePermission("reports.view"), async (req: BusinessRequest, res: Response, next: NextFunction) => {
  try { res.json({ success: true, data: await ask(req.businessId!, req.body?.question) }); }
  catch (e) { if (e instanceof AppError) return res.status(e.status).json({ success: false, message: e.message }); next(e); }
});
export default router;
