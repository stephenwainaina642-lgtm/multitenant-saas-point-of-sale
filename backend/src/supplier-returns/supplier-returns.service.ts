import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { isPublicId } from "../lib/public-id.js";
import { parseMoney, parseQuantity, milliToString, centsToString, decimalToCents } from "../lib/money.js";
import { takeBranchStockOrFail } from "../branches/branch-stock.js";

type Ctx = { businessId: bigint; branchId: bigint; userId: bigint };
export const REASONS = ["damaged", "expired", "wrong_item", "other"] as const;
type Body = { supplierId?: unknown; reason?: unknown; note?: unknown; credit?: unknown; items?: unknown };
type ItemIn = { productId?: unknown; quantity?: unknown; unitCost?: unknown };
type Head = { id: bigint; public_id: string; supplier_id: string; supplier_name: string; reason: string; note: string | null; total_value: string; credited: boolean; credit_applied: string; created_at: Date; created_by_name: string | null; item_count: string };

const HEAD = `select r.id, r.public_id::text, s.public_id::text as supplier_id, s.name as supplier_name, r.reason, r.note, r.total_value::text, r.credited, r.credit_applied::text, r.created_at, u.name as created_by_name,
    (select count(*) from supplier_return_items i where i.return_id = r.id)::text as item_count
  from supplier_returns r join suppliers s on s.id = r.supplier_id left join users u on u.id = r.created_by`;
const shape = (h: Head) => ({ id: h.public_id, supplierId: h.supplier_id, supplierName: h.supplier_name, reason: h.reason, note: h.note, totalValue: h.total_value, credited: h.credited, creditApplied: h.credit_applied, creditLeft: h.credited ? centsToString(decimalToCents(h.total_value) - decimalToCents(h.credit_applied)) : "0.00", createdAt: h.created_at, createdBy: h.created_by_name, itemCount: Number(h.item_count) });

export async function listReturns(c: Ctx) {
  const rows = await prisma.$queryRawUnsafe<Head[]>(`${HEAD} where r.business_id = $1 and r.branch_id = $2 order by r.created_at desc limit 100`, c.businessId, c.branchId);
  return rows.map(shape);
}

export async function getReturn(c: Ctx, id: string) {
  if (!isPublicId(id)) throw new AppError(404, "Return not found");
  const [h] = await prisma.$queryRawUnsafe<Head[]>(`${HEAD} where r.business_id = $1 and r.branch_id = $2 and r.public_id = $3::uuid`, c.businessId, c.branchId, id.toLowerCase());
  if (!h) throw new AppError(404, "Return not found");
  const items = await prisma.$queryRaw<{ product_id: string; name: string; unit: string; qty: string; cost: string }[]>`
    select p.public_id::text as product_id, p.name, p.unit_of_measure as unit, i.returned_quantity::text as qty, i.unit_cost::text as cost
      from supplier_return_items i join products p on p.id = i.product_id where i.return_id = ${h.id} order by i.id`;
  return { ...shape(h), items: items.map((i) => ({ productId: i.product_id, productName: i.name, unit: i.unit, quantity: i.qty, unitCost: i.cost })) };
}

/**
 * Send goods back to a supplier. The stock leaves this branch at once and, unless `credit` is "none", what the shop owes the supplier
 * goes down by the value, but never below zero: any value above the balance is reported as `creditLeft`, a credit the supplier still
 * owes the shop. Everything happens in one transaction.
 */
export async function createReturn(c: Ctx, body: Body) {
  if (typeof body.supplierId !== "string" || !isPublicId(body.supplierId)) throw new AppError(400, "Choose a supplier");
  const reason = typeof body.reason === "string" ? body.reason : "";
  if (!(REASONS as readonly string[]).includes(reason)) throw new AppError(400, "Choose a reason: damaged, expired, wrong item or other");
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 500) : null;
  const credited = body.credit !== "none";
  if (!Array.isArray(body.items) || body.items.length === 0) throw new AppError(400, "Add at least one product to return");
  if (body.items.length > 100) throw new AppError(400, "A return can hold up to 100 products");

  const supplier = await prisma.supplier.findFirst({ where: { publicId: body.supplierId.toLowerCase(), businessId: c.businessId, isActive: true }, select: { id: true } });
  if (!supplier) throw new AppError(404, "Supplier not found");

  // Same product twice is added up. Cost defaults to the product's current buying price.
  const lines = new Map<string, { qty: bigint; cost: bigint | null }>();
  for (const raw of body.items as ItemIn[]) {
    if (typeof raw?.productId !== "string" || !isPublicId(raw.productId)) throw new AppError(400, "Choose a product for every line");
    const qty = parseQuantity(raw.quantity, "Quantity");
    if (qty <= 0n) throw new AppError(400, "Quantity must be more than zero");
    const cost = raw.unitCost === undefined || raw.unitCost === null || raw.unitCost === "" ? null : parseMoney(raw.unitCost, "Cost");
    if (cost !== null && cost < 0n) throw new AppError(400, "Cost cannot be negative");
    const key = raw.productId.toLowerCase(), prev = lines.get(key);
    lines.set(key, { qty: (prev?.qty ?? 0n) + qty, cost: cost ?? prev?.cost ?? null });
  }
  const products = await prisma.product.findMany({ where: { publicId: { in: [...lines.keys()] }, businessId: c.businessId, isActive: true }, select: { id: true, publicId: true, name: true, costPrice: true, tracksStock: true } });
  if (products.length !== lines.size) throw new AppError(404, "One of the products was not found");

  const id = await prisma.$transaction(async (tx) => {
    let total = 0n;
    const prepared = products.map((p) => {
      const l = lines.get(p.publicId)!;
      if (!p.tracksStock) throw new AppError(400, `${p.name} does not track stock, so it cannot be returned from stock.`);
      const cost = l.cost ?? parseMoney(p.costPrice.toString(), "Cost");
      total += (l.qty * cost) / 1000n;
      return { p, qty: l.qty, cost };
    });
    let applied = 0n;
    if (credited && total > 0n) {
      const [sup] = await tx.$queryRaw<{ balance: string }[]>`select balance::text from suppliers where id = ${supplier.id} for update`;
      const owed = decimalToCents(sup!.balance);
      applied = total < owed ? total : owed;
    }
    const [row] = await tx.$queryRaw<{ id: bigint; public_id: string }[]>`
      insert into supplier_returns (business_id, branch_id, supplier_id, reason, note, total_value, credited, credit_applied, created_by)
      values (${c.businessId}, ${c.branchId}, ${supplier.id}, ${reason}, ${note}, ${centsToString(total)}::numeric, ${credited}, ${centsToString(applied)}::numeric, ${c.userId}) returning id, public_id::text`;
    for (const l of prepared) {
      await takeBranchStockOrFail(tx, c.businessId, c.branchId, l.p.id, milliToString(l.qty), l.p.name);
      await tx.$executeRaw`insert into supplier_return_items (return_id, product_id, returned_quantity, unit_cost) values (${row!.id}, ${l.p.id}, ${milliToString(l.qty)}::numeric, ${centsToString(l.cost)}::numeric)`;
      await tx.inventoryMovement.create({
        data: { businessId: c.businessId, branchId: c.branchId, productId: l.p.id, type: "OUT", quantity: milliToString(l.qty), reference: `SUPPLIER RETURN ${row!.public_id.slice(0, 8)}`, notes: `Returned to supplier (${reason.replace("_", " ")})${note ? `: ${note}` : ""}` },
      });
    }
    if (applied > 0n) await tx.$executeRaw`update suppliers set balance = balance - ${centsToString(applied)}::numeric, updated_at = now() where id = ${supplier.id}`;
    return row!.public_id;
  });
  return getReturn(c, id);
}
