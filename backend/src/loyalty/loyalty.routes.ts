import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { AppError } from "../lib/errors.js";
import prisma from "../lib/prisma.js";
import { adjustPoints, loyaltySettings } from "./loyalty.js";

const router = Router();
const wrap = (fn: (req: BusinessRequest, res: Response) => Promise<unknown>) => (req: BusinessRequest, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
/** The API shows customers by public id; find the row id inside this business only. */
async function customerRowId(businessId: bigint, publicId: string): Promise<bigint> {
  if (!/^[0-9a-f-]{36}$/i.test(publicId)) throw new AppError(404, "Customer not found");
  const [c] = await prisma.$queryRaw<{ id: bigint }[]>`select id from customers where public_id = ${publicId}::uuid and business_id = ${businessId}`;
  if (!c) throw new AppError(404, "Customer not found");
  return c.id;
}
const money = (c: bigint) => Number(c) / 100;

router.get("/", authenticate, requireBusinessAccess, requirePermission("sales.create"), wrap(async (req, res) => {
  const s = await prisma.$transaction((tx) => loyaltySettings(tx, req.businessId!));
  res.json({ success: true, data: { enabled: s.enabled, spendPerPoint: money(s.spendPerPointCents), pointValue: money(s.pointValueCents) } });
}));

router.put("/", authenticate, requireBusinessAccess, requirePermission("settings.manage"), wrap(async (req, res) => {
  const { enabled, spendPerPoint, pointValue } = req.body ?? {};
  const spend = Number(spendPerPoint), value = Number(pointValue);
  if (typeof enabled !== "boolean") throw new AppError(400, "Say whether loyalty is on or off");
  if (!Number.isFinite(spend) || spend < 1 || spend > 1_000_000) throw new AppError(400, "Spend per point must be between 1 and 1,000,000");
  if (!Number.isFinite(value) || value <= 0 || value > 10_000) throw new AppError(400, "Point value must be above 0 and at most 10,000");
  await prisma.$executeRaw`update businesses set loyalty_enabled = ${enabled}, loyalty_spend_per_point = ${spend.toFixed(2)}::numeric, loyalty_point_value = ${value.toFixed(2)}::numeric where id = ${req.businessId!}`;
  res.json({ success: true, message: "Loyalty settings saved", data: { enabled, spendPerPoint: spend, pointValue: value } });
}));

router.get("/customers/:id", authenticate, requireBusinessAccess, requirePermission("sales.create"), wrap(async (req, res) => {
  const id = await customerRowId(req.businessId!, String(req.params.id));
  const [c] = await prisma.$queryRaw<{ points: number }[]>`select loyalty_points as points from customers where id = ${id} and business_id = ${req.businessId!}`;
  if (!c) throw new AppError(404, "Customer not found");
  const events = await prisma.$queryRaw<{ kind: string; points: number; balance_after: number; note: string | null; created_at: Date }[]>`
    select kind, points, balance_after, note, created_at from loyalty_events where customer_id = ${id} and business_id = ${req.businessId!} order by id desc limit 20`;
  res.json({ success: true, data: { points: c.points, events } });
}));

router.post("/customers/:id/adjust", authenticate, requireBusinessAccess, requirePermission("customers.manage"), wrap(async (req, res) => {
  const id = await customerRowId(req.businessId!, String(req.params.id));
  const points = Number(req.body?.points);
  const note = String(req.body?.note ?? "").trim().slice(0, 200);
  if (!Number.isInteger(points) || points === 0 || Math.abs(points) > 1_000_000) throw new AppError(400, "Points must be a whole number, not zero");
  if (!note) throw new AppError(400, "Add a short reason");
  const balance = await prisma.$transaction((tx) => adjustPoints(tx, req.businessId!, id, points, note, BigInt(req.user!.userId)));
  res.json({ success: true, message: "Points updated", data: { points: balance } });
}));

export default router;
