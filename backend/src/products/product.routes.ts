import { assignBarcodes } from "./product.service.js";
import { AppError } from "../lib/errors.js";
import { Router } from "express";
import type { NextFunction, Response } from "express";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import {
  getProductsController,
  createProductController,
  updateProductController,
  deleteProductController,
} from "./product.controller.js";

const router = Router();

router.get(
  "/",
  authenticate,
  requireBusinessAccess,
  requirePermission("products.view"),
  getProductsController
);

router.post(
  "/",
  authenticate,
  requireBusinessAccess,
  requirePermission("products.manage"),
  createProductController
);

router.post(
  "/assign-barcodes",
  authenticate,
  requireBusinessAccess,
  requirePermission("products.manage"),
  async (req: BusinessRequest, res: Response, next: NextFunction) => {
    try {
      const data = await assignBarcodes(String(req.businessId), req.body?.ids);
      res.json({ success: true, data });
    } catch (e) {
      if (e instanceof AppError) return res.status(e.status).json({ success: false, message: e.message });
      next(e);
    }
  }
);

router.put(
  "/:id",
  authenticate,
  requireBusinessAccess,
  requirePermission("products.manage"),
  updateProductController
);

router.delete(
  "/:id",
  authenticate,
  requireBusinessAccess,
  requirePermission("products.manage"),
  deleteProductController
);

export default router;