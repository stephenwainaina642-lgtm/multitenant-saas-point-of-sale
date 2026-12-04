import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { etimsStatusForSale, registerAllProducts, retryPending, signDocument, syncStockMaster } from "./signing.js";
import { getZ, listZ, pluReport, xReport, zReport } from "./reports.js";
import { connectionFor } from "./settings.js";
import { activate, checkConnection, getSettings, saveSettings, setEnabled } from "./settings.js";

const router = Router();
const wrap = (fn: (req: BusinessRequest, res: Response) => Promise<unknown>) => (req: BusinessRequest, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const guard = [authenticate, requireBusinessAccess, requirePermission("settings.manage")];

router.get("/", ...guard, wrap(async (req, res) => { res.json({ success: true, data: await getSettings(req.businessId!) }); }));
router.put("/", ...guard, wrap(async (req, res) => { res.json({ success: true, message: "eTIMS settings saved", data: await saveSettings(req.businessId!, req.body ?? {}) }); }));
router.post("/activate", ...guard, wrap(async (req, res) => { res.json({ success: true, message: "Device activated with KRA", data: await activate(req.businessId!) }); }));
router.post("/check", ...guard, wrap(async (req, res) => { res.json({ success: true, message: "KRA connection works", data: await checkConnection(req.businessId!) }); }));
router.post("/enable", ...guard, wrap(async (req, res) => { res.json({ success: true, data: await setEnabled(req.businessId!, req.body?.enabled === true) }); }));

router.post("/retry", authenticate, requireBusinessAccess, requirePermission("sales.create"), wrap(async (req, res) => {
  res.json({ success: true, data: await retryPending(req.businessId!) });
}));

router.get("/sales/:id", authenticate, requireBusinessAccess, requirePermission("sales.create"), wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(404, "Sale not found");
  const [s] = await prisma.$queryRaw<{ id: bigint }[]>`select id from sales where public_id = ${id}::uuid and business_id = ${req.businessId!}`;
  if (!s) throw new AppError(404, "Sale not found");
  res.json({ success: true, data: await etimsStatusForSale(req.businessId!, s.id) });
}));

router.post("/sales/:id/retry", authenticate, requireBusinessAccess, requirePermission("sales.create"), wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(404, "Sale not found");
  const [s] = await prisma.$queryRaw<{ id: bigint }[]>`select id from sales where public_id = ${id}::uuid and business_id = ${req.businessId!}`;
  if (!s) throw new AppError(404, "Sale not found");
  await signDocument(req.businessId!, s.id, "NS");
  await signDocument(req.businessId!, s.id, "NC");
  res.json({ success: true, data: await etimsStatusForSale(req.businessId!, s.id) });
}));

router.get("/products", ...guard, wrap(async (req, res) => {
  const rows = await prisma.$queryRaw<{ public_id: string; name: string; tax_class: string; tracks_stock: boolean; kra_item_class_code: string | null; kra_item_code: string | null; kra_registered_at: Date | null }[]>`
    select public_id::text, name, tax_class, tracks_stock, kra_item_class_code, kra_item_code, kra_registered_at from products where business_id = ${req.businessId!} and is_active order by name limit 500`;
  res.json({ success: true, data: rows.map((r) => ({ id: r.public_id, name: r.name, taxClass: r.tax_class, tracksStock: r.tracks_stock, itemClassCode: r.kra_item_class_code, itemCode: r.kra_item_code, registered: Boolean(r.kra_registered_at) })) });
}));

router.put("/products/:id", ...guard, wrap(async (req, res) => {
  const id = String(req.params.id);
  const cls = String(req.body?.itemClassCode ?? "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(404, "Product not found");
  if (!/^[0-9]{10}$/.test(cls)) throw new AppError(400, "KRA item class codes are 10 digits, like 5059690800");
  // Changing the class means KRA must be told again: the item code stays, the registration mark is cleared.
  const n = await prisma.$executeRaw`update products set kra_item_class_code = ${cls}, kra_registered_at = null where public_id = ${id}::uuid and business_id = ${req.businessId!}`;
  if (!n) throw new AppError(404, "Product not found");
  res.json({ success: true, message: "Item class saved. KRA is told at the next sale or when you register products." });
}));

router.post("/products/register-all", ...guard, wrap(async (req, res) => {
  res.json({ success: true, data: await registerAllProducts(req.businessId!) });
}));

router.post("/stock/sync", ...guard, wrap(async (req, res) => {
  const conn = await connectionFor(req.businessId!);
  const codes = await prisma.$queryRaw<{ kra_item_code: string }[]>`select kra_item_code from products where business_id = ${req.businessId!} and is_active and tracks_stock and kra_registered_at is not null`;
  res.json({ success: true, data: await syncStockMaster(conn, req.businessId!, codes.map((c) => c.kra_item_code)) });
}));

const reportGuard = [authenticate, requireBusinessAccess, requirePermission("reports.view")];
router.get("/reports/x", ...reportGuard, wrap(async (req, res) => { res.json({ success: true, data: await xReport(req.businessId!) }); }));
router.post("/reports/z", ...reportGuard, wrap(async (req, res) => { res.status(201).json({ success: true, message: "Z report made", data: await zReport(req.businessId!, BigInt(req.user!.userId)) }); }));
router.get("/reports/z", ...reportGuard, wrap(async (req, res) => { res.json({ success: true, data: await listZ(req.businessId!) }); }));
router.get("/reports/z/:no", ...reportGuard, wrap(async (req, res) => {
  const n = Number(req.params.no);
  if (!Number.isInteger(n) || n < 1) throw new AppError(404, "Z report not found");
  res.json({ success: true, data: await getZ(req.businessId!, n) });
}));
router.get("/reports/plu", ...reportGuard, wrap(async (req, res) => {
  res.json({ success: true, data: await pluReport(req.businessId!, String(req.query.from ?? ""), String(req.query.to ?? "")) });
}));

export default router;
