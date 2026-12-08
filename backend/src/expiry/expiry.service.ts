import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { isPublicId } from "../lib/public-id.js";
import { parseQuantity, milliToString } from "../lib/money.js";
import { createInventoryMovement } from "../inventory/inventory.service.js";

type Ctx = { businessId: bigint; branchId: bigint; userId: bigint };

type Row = { id: string; product_id: string; product_name: string; unit: string; batch_no: string | null; expiry_date: Date; received: string; remaining: string; value: string; days_left: number };

/**
 * What is left of each recorded delivery, for this branch. The shelf holds the newest deliveries (the oldest sold first), so the
 * branch's current stock is handed out from the newest delivery backwards; whatever is left over for a delivery is what it still has.
 */
const LEFT = `
  with b as (
    select sb.id, sb.public_id, sb.product_id, sb.batch_no, sb.expiry_date, sb.received_quantity,
           coalesce(sum(sb.received_quantity) over (partition by sb.product_id order by sb.expiry_date desc, sb.id desc rows between unbounded preceding and 1 preceding), 0) as newer
      from stock_batches sb where sb.business_id = $1 and sb.branch_id = $2 __PRODUCT__
  )
  select b.public_id::text as id, p.public_id::text as product_id, p.name as product_name, p.unit_of_measure as unit, b.batch_no, b.expiry_date,
         b.received_quantity::text as received,
         greatest(0, least(b.received_quantity, coalesce(bs.quantity, 0) - b.newer))::numeric(12,3)::text as remaining,
         (greatest(0, least(b.received_quantity, coalesce(bs.quantity, 0) - b.newer)) * p.cost_price)::numeric(14,2)::text as value,
         (b.expiry_date - (now() at time zone 'Africa/Nairobi')::date)::int as days_left
    from b join products p on p.id = b.product_id
    left join branch_stock bs on bs.branch_id = $2 and bs.product_id = b.product_id`;

const shape = (r: Row) => ({
  id: r.id, productId: r.product_id, productName: r.product_name, unit: r.unit, batchNo: r.batch_no,
  expiryDate: r.expiry_date.toISOString().slice(0, 10), received: r.received, remaining: r.remaining, value: Number(r.value), daysLeft: r.days_left,
  status: r.days_left < 0 ? "expired" : r.days_left <= 30 ? "soon" : "ok",
});

/** Deliveries with stock still on the shelf that have expired or expire within `days`, soonest first. */
export async function expiringSoon(c: Ctx, days: number) {
  const window = Number.isFinite(days) ? Math.min(Math.max(Math.floor(days), 1), 365) : 30;
  const rows = await prisma.$queryRawUnsafe<Row[]>(`select * from (${LEFT.replace("__PRODUCT__", "")}) x where x.remaining::numeric > 0 and x.days_left <= ${window} order by x.expiry_date, x.product_name`, c.businessId, c.branchId);
  const items = rows.map(shape);
  return {
    days: window, items,
    totals: { expired: items.filter((i) => i.status === "expired").length, expiredValue: items.filter((i) => i.status === "expired").reduce((s, i) => s + i.value, 0), soon: items.filter((i) => i.status !== "expired").length },
  };
}

export async function batchesFor(c: Ctx, productPublicId: string) {
  if (!isPublicId(productPublicId)) throw new AppError(400, "Invalid product");
  const rows = await prisma.$queryRawUnsafe<Row[]>(`select * from (${LEFT.replace("__PRODUCT__", "and sb.product_id = (select id from products where public_id = $3::uuid and business_id = $1)")}) x order by x.expiry_date`, c.businessId, c.branchId, productPublicId.toLowerCase());
  return rows.map(shape);
}

type Body = { productId?: unknown; batchNo?: unknown; expiryDate?: unknown; quantity?: unknown; addToStock?: unknown };

export async function recordBatch(c: Ctx, body: Body) {
  if (typeof body.productId !== "string" || !isPublicId(body.productId)) throw new AppError(400, "Choose a product");
  const product = await prisma.product.findFirst({ where: { publicId: body.productId.toLowerCase(), businessId: c.businessId, isActive: true } });
  if (!product) throw new AppError(404, "Product not found");
  if (!product.tracksStock) throw new AppError(400, `${product.name} does not track stock.`);
  if (typeof body.expiryDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.expiryDate) || Number.isNaN(Date.parse(body.expiryDate))) throw new AppError(400, "Enter the expiry date as 2027-03-31");
  const quantity = parseQuantity(body.quantity, "Quantity");
  if (quantity <= 0n) throw new AppError(400, "Quantity must be more than zero");
  const batchNo = typeof body.batchNo === "string" && body.batchNo.trim() ? body.batchNo.trim().slice(0, 100) : null;
  const [row] = await prisma.$queryRaw<{ public_id: string }[]>`
    insert into stock_batches (business_id, branch_id, product_id, batch_no, expiry_date, received_quantity, created_by)
    values (${c.businessId}, ${c.branchId}, ${product.id}, ${batchNo}, ${body.expiryDate}::date, ${milliToString(quantity)}::numeric, ${c.userId}) returning public_id::text`;
  // Optionally the same delivery is booked into stock now, so staff receive the goods in one step.
  if (body.addToStock === true) {
    await createInventoryMovement(c.businessId.toString(), c.branchId, { productId: body.productId, type: "IN", quantity: Number(milliToString(quantity)), reference: "EXPIRY BATCH", notes: batchNo ? `Batch ${batchNo}, expires ${body.expiryDate}` : `Expires ${body.expiryDate}` });
  }
  return (await batchesFor(c, body.productId)).find((b) => b.id === row!.public_id)!;
}

export async function deleteBatch(c: Ctx, id: string) {
  if (!isPublicId(id)) throw new AppError(404, "Batch not found");
  const n = await prisma.$executeRaw`delete from stock_batches where business_id = ${c.businessId} and branch_id = ${c.branchId} and public_id = ${id.toLowerCase()}::uuid`;
  if (n === 0) throw new AppError(404, "Batch not found");
}
