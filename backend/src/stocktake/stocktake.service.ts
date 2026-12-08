import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { isPublicId } from "../lib/public-id.js";
import { parseQuantity, milliToString, decimalToCents, decimalToMilli } from "../lib/money.js";
import { addBranchStock, takeBranchStockClamped } from "../branches/branch-stock.js";

type Ctx = { businessId: bigint; branchId: bigint; userId: bigint };

type Head = { id: bigint; public_id: string; name: string; status: string; created_at: Date; approved_at: Date | null; lines: string; created_by_name: string | null };

const shapeHead = (h: Head) => ({ id: h.public_id, name: h.name, status: h.status, createdAt: h.created_at, approvedAt: h.approved_at, linesCounted: Number(h.lines), createdBy: h.created_by_name });

const HEAD = `select s.id, s.public_id::text, s.name, s.status, s.created_at, s.approved_at, u.name as created_by_name,
    (select count(*) from stocktake_lines l where l.stocktake_id = s.id)::text as lines
  from stocktakes s left join users u on u.id = s.created_by`;

export async function listStocktakes(c: Ctx) {
  const rows = await prisma.$queryRawUnsafe<Head[]>(`${HEAD} where s.business_id = $1 and s.branch_id = $2 order by s.created_at desc limit 100`, c.businessId, c.branchId);
  return rows.map(shapeHead);
}

export async function startStocktake(c: Ctx, body: { name?: unknown }) {
  const name = (typeof body.name === "string" ? body.name.trim() : "").slice(0, 120) || `Stock-take ${new Date().toLocaleDateString("en-KE", { timeZone: "Africa/Nairobi", day: "numeric", month: "short", year: "numeric" })}`;
  const [open] = await prisma.$queryRaw<{ n: string }[]>`select count(*)::text as n from stocktakes where business_id = ${c.businessId} and branch_id = ${c.branchId} and status = 'open'`;
  if (Number(open!.n) >= 5) throw new AppError(409, "Finish or cancel an open stock-take before starting another.");
  const [row] = await prisma.$queryRaw<{ public_id: string }[]>`
    insert into stocktakes (business_id, branch_id, name, created_by) values (${c.businessId}, ${c.branchId}, ${name}, ${c.userId}) returning public_id::text`;
  return getStocktake(c, row!.public_id);
}

async function headFor(c: Ctx, id: string) {
  if (!isPublicId(id)) throw new AppError(404, "Stock-take not found");
  const [h] = await prisma.$queryRawUnsafe<(Head & { raw_id: bigint })[]>(`${HEAD} where s.business_id = $1 and s.branch_id = $2 and s.public_id = $3::uuid`, c.businessId, c.branchId, id.toLowerCase());
  if (!h) throw new AppError(404, "Stock-take not found");
  return h;
}

type Line = { product_id: string; name: string; sku: string | null; unit: string; expected: string; counted: string; cost: string; counted_at: Date };

export async function getStocktake(c: Ctx, id: string) {
  const h = await headFor(c, id);
  const lines = await prisma.$queryRaw<Line[]>`
    select p.public_id::text as product_id, p.name, p.sku, p.unit_of_measure as unit, l.expected_quantity::text as expected, l.counted_quantity::text as counted,
           p.cost_price::text as cost, l.counted_at
      from stocktake_lines l join products p on p.id = l.product_id where l.stocktake_id = ${h.id} order by l.counted_at desc`;
  let gain = 0n, loss = 0n;
  const out = lines.map((l) => {
    const variance = decimalToMilli(l.counted) - decimalToMilli(l.expected);
    const value = (variance * decimalToCents(l.cost)) / 1000n; // cents, sign follows the variance
    if (value > 0n) gain += value; else loss += -value;
    return { productId: l.product_id, name: l.name, sku: l.sku, unit: l.unit, expected: l.expected, counted: l.counted, variance: milliToString(variance), varianceValue: Number(value) / 100, countedAt: l.counted_at };
  });
  return { ...shapeHead(h), lines: out, totals: { gain: Number(gain) / 100, loss: Number(loss) / 100, net: Number(gain - loss) / 100, withDifference: out.filter((l) => Number(l.variance) !== 0).length } };
}

async function openOnly(c: Ctx, id: string) {
  const h = await headFor(c, id);
  if (h.status !== "open") throw new AppError(409, `This stock-take is already ${h.status}.`);
  return h;
}

/** Record what was counted for one product (by id, barcode or SKU). Counting again replaces the earlier figure. */
export async function countProduct(c: Ctx, id: string, body: { productId?: unknown; code?: unknown; counted?: unknown }) {
  const h = await openOnly(c, id);
  const counted = parseQuantity(body.counted, "Counted quantity");
  if (counted < 0n) throw new AppError(400, "Counted quantity cannot be negative");
  let product;
  if (typeof body.productId === "string" && isPublicId(body.productId)) {
    product = await prisma.product.findFirst({ where: { publicId: body.productId.toLowerCase(), businessId: c.businessId, isActive: true } });
  } else if (typeof body.code === "string" && body.code.trim()) {
    const code = body.code.trim();
    product = await prisma.product.findFirst({ where: { businessId: c.businessId, isActive: true, OR: [{ barcode: code }, { sku: code }] } });
  }
  if (!product) throw new AppError(404, "Product not found");
  if (!product.tracksStock) throw new AppError(400, `${product.name} does not track stock.`);
  await prisma.$transaction(async (tx) => {
    const [held] = await tx.$queryRaw<{ q: string }[]>`select coalesce((select quantity from branch_stock where branch_id = ${c.branchId} and product_id = ${product.id}), 0)::text as q`;
    await tx.$executeRaw`
      insert into stocktake_lines (stocktake_id, product_id, expected_quantity, counted_quantity) values (${h.id}, ${product.id}, ${held!.q}::numeric, ${milliToString(counted)}::numeric)
      on conflict (stocktake_id, product_id) do update set expected_quantity = excluded.expected_quantity, counted_quantity = excluded.counted_quantity, counted_at = now()`;
  });
  return { productId: product.publicId, name: product.name, counted: milliToString(counted) };
}

export async function removeLine(c: Ctx, id: string, productPublicId: string) {
  const h = await openOnly(c, id);
  if (!isPublicId(productPublicId)) throw new AppError(404, "Line not found");
  const n = await prisma.$executeRaw`delete from stocktake_lines where stocktake_id = ${h.id} and product_id = (select id from products where public_id = ${productPublicId.toLowerCase()}::uuid and business_id = ${c.businessId})`;
  if (n === 0) throw new AppError(404, "Line not found");
}

export async function cancelStocktake(c: Ctx, id: string) {
  const h = await openOnly(c, id);
  await prisma.$executeRaw`update stocktakes set status = 'cancelled' where id = ${h.id}`;
}

/** Apply every counted difference to this branch's stock in one transaction, with a stock movement for each. */
export async function approveStocktake(c: Ctx, id: string) {
  const h = await openOnly(c, id);
  const result = await prisma.$transaction(async (tx) => {
    // Lock the stock-take so two people cannot approve it twice.
    const [locked] = await tx.$queryRaw<{ status: string }[]>`select status from stocktakes where id = ${h.id} for update`;
    if (locked?.status !== "open") throw new AppError(409, "This stock-take is already finished.");
    const lines = await tx.$queryRaw<{ product_id: bigint; expected: string; counted: string }[]>`
      select product_id, expected_quantity::text as expected, counted_quantity::text as counted from stocktake_lines where stocktake_id = ${h.id}`;
    let adjusted = 0;
    for (const l of lines) {
      const diff = decimalToMilli(l.counted) - decimalToMilli(l.expected);
      if (diff === 0n) continue;
      let applied = diff;
      if (diff > 0n) {
        await addBranchStock(tx, c.businessId, c.branchId, l.product_id, milliToString(diff));
      } else {
        const r = await takeBranchStockClamped(tx, c.businessId, c.branchId, l.product_id, milliToString(-diff));
        if (!r) continue; // product archived since counting: leave it alone
        applied = -decimalToMilli(r.taken);
        if (applied === 0n) continue;
      }
      await tx.inventoryMovement.create({
        data: { businessId: c.businessId, branchId: c.branchId, productId: l.product_id, type: "ADJUSTMENT", quantity: milliToString(applied), reference: `STOCKTAKE ${h.public_id.slice(0, 8)}`, notes: `Stock-take "${h.name}": counted ${l.counted}, system had ${l.expected}` },
      });
      adjusted += 1;
    }
    await tx.$executeRaw`update stocktakes set status = 'approved', approved_by = ${c.userId}, approved_at = now() where id = ${h.id}`;
    return { adjusted };
  });
  return { ...(await getStocktake(c, id)), adjusted: result.adjusted };
}
