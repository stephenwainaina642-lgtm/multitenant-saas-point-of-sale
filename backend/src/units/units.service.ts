import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { requirePublicId } from "../lib/public-id.js";
import { centsToString, decimalToCents, decimalToMilli, milliToString, parseMoney } from "../lib/money.js";

type Ctx = { businessId: bigint };

/**
 * Selling units. A stock item (a 50 kg bag of cement) can also be sold as a half bag or by the kilo. Each unit is its own
 * product with its own price and barcode, linked to the parent by a one-line recipe, so selling it takes the right
 * amount off the parent's stock, costs it from the parent's cost price and appears in every report as usual.
 */

type UnitRow = { id: string; name: string; selling_price: string; barcode: string | null; sku: string | null; unit: string; factor: string; parent_stock: string; cost: string };

const SELECT_UNITS = `select p.public_id::text as id, p.name, p.selling_price::text, p.barcode, p.sku, p.unit_of_measure as unit,
    r.quantity::text as factor, i.stock_quantity::text as parent_stock, i.cost_price::text as cost
  from recipe_items r join products p on p.id = r.product_id join products i on i.id = r.ingredient_id`;

const MILLI = 1000n;
/** How many whole units the parent's stock covers (down to a thousandth for weighed units). */
const available = (parentStock: string, factor: string) => {
  const f = decimalToMilli(factor);
  return f > 0n ? milliToString((decimalToMilli(parentStock) * MILLI) / f) : "0.000";
};

const shape = (r: UnitRow) => ({
  id: r.id, name: r.name, price: r.selling_price, barcode: r.barcode, unit: r.unit, factor: r.factor,
  available: available(r.parent_stock, r.factor),
  costPerUnit: centsToString((decimalToCents(r.cost) * decimalToMilli(r.factor) + 500n) / MILLI),
});

async function parentOf(ctx: Ctx, idText: string) {
  const publicId = requirePublicId(idText, "Invalid product id");
  const [p] = await prisma.$queryRaw<{ id: bigint; public_id: string; name: string; selling_price: string; cost_price: string; unit: string; tax_class: string; category_id: bigint | null; tracks: boolean }[]>`
    select id, public_id::text as public_id, name, selling_price::text, cost_price::text, unit_of_measure as unit, tax_class, category_id, tracks_stock as tracks
      from products where public_id = ${publicId}::uuid and business_id = ${ctx.businessId} and is_active = true`;
  if (!p) throw new AppError(404, "Product not found");
  return p;
}

async function isUnit(ctx: Ctx, productId: bigint) {
  const [r] = await prisma.$queryRaw<{ n: string }[]>`select count(*)::text as n from recipe_items where business_id = ${ctx.businessId} and product_id = ${productId} and strict = true`;
  return Number(r!.n) > 0;
}

export async function listUnits(ctx: Ctx, parentId: string) {
  const parent = await parentOf(ctx, parentId);
  const rows = await prisma.$queryRawUnsafe<UnitRow[]>(`${SELECT_UNITS} where r.business_id = $1 and r.ingredient_id = $2 and r.strict = true and p.is_active = true order by r.quantity desc, p.name asc`, ctx.businessId, parent.id);
  return { product: { id: parent.public_id, name: parent.name, price: parent.selling_price, unit: parent.unit }, units: rows.map(shape) };
}

function cleanFactor(v: unknown): string {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > 100000) throw new AppError(400, "How much of the product one unit uses must be more than 0");
  if (Math.round(n * 1000) / 1000 !== n) throw new AppError(400, "Use at most three decimal places for the amount");
  return n.toFixed(3);
}
function cleanName(v: unknown): string {
  const n = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!n) throw new AppError(400, "Give the unit a name, for example \"Cement 50kg - half bag\"");
  if (n.length > 255) throw new AppError(400, "The name is too long");
  return n;
}
const dup = (e: unknown) => String((e as Error).message).includes("products_business_id_barcode_key") || String((e as Error).message).includes("Unique constraint");

export async function createUnit(ctx: Ctx, parentId: string, body: { name?: unknown; factor?: unknown; price?: unknown; unit?: unknown; barcode?: unknown }) {
  const parent = await parentOf(ctx, parentId);
  if (!parent.tracks) throw new AppError(400, "Units can only be added to a product that keeps stock");
  if (await isUnit(ctx, parent.id)) throw new AppError(400, "That product is itself a unit. Add units to the main product instead.");
  const name = cleanName(body.name);
  const factor = cleanFactor(body.factor);
  const price = parseMoney(body.price, "Price");
  if (price < 0n) throw new AppError(400, "The price cannot be negative");
  const unit = typeof body.unit === "string" && body.unit.trim() ? body.unit.trim().slice(0, 30) : "piece";
  const barcode = typeof body.barcode === "string" && body.barcode.trim() ? body.barcode.trim().slice(0, 100) : null;
  const cost = (decimalToCents(parent.cost_price) * decimalToMilli(factor) + 500n) / MILLI;
  try {
    return await prisma.$transaction(async (tx) => {
      const p = await tx.product.create({
        data: {
          businessId: ctx.businessId, name, barcode, costPrice: centsToString(cost), sellingPrice: centsToString(price), stockQuantity: 0, minimumStock: 0,
          unitOfMeasure: unit, taxClass: parent.tax_class, categoryId: parent.category_id, isActive: true, tracksStock: false,
        },
        select: { id: true, publicId: true },
      });
      await tx.$executeRaw`insert into recipe_items (business_id, product_id, ingredient_id, quantity, strict) values (${ctx.businessId}, ${p.id}, ${parent.id}, ${factor}::numeric, true)`;
      return p.publicId;
    }).then(async () => (await listUnits(ctx, parentId)));
  } catch (e) {
    if (dup(e)) throw new AppError(409, "Another product already uses that barcode");
    throw e;
  }
}

async function unitOf(ctx: Ctx, idText: string) {
  const publicId = requirePublicId(idText, "Invalid unit id");
  const [u] = await prisma.$queryRaw<{ id: bigint; parent_public_id: string }[]>`
    select p.id, i.public_id::text as parent_public_id from products p join recipe_items r on r.product_id = p.id and r.strict = true join products i on i.id = r.ingredient_id
     where p.public_id = ${publicId}::uuid and p.business_id = ${ctx.businessId}`;
  if (!u) throw new AppError(404, "Unit not found");
  return u;
}

export async function updateUnit(ctx: Ctx, unitId: string, body: { name?: unknown; factor?: unknown; price?: unknown; unit?: unknown; barcode?: unknown }) {
  const u = await unitOf(ctx, unitId);
  try {
    await prisma.$transaction(async (tx) => {
      if (body.name !== undefined) await tx.$executeRaw`update products set name = ${cleanName(body.name)}, updated_at = now() where id = ${u.id}`;
      if (body.price !== undefined) {
        const price = parseMoney(body.price, "Price");
        if (price < 0n) throw new AppError(400, "The price cannot be negative");
        await tx.$executeRaw`update products set selling_price = ${centsToString(price)}::numeric, updated_at = now() where id = ${u.id}`;
      }
      if (body.unit !== undefined) await tx.$executeRaw`update products set unit_of_measure = ${String(body.unit).trim().slice(0, 30) || "piece"}, updated_at = now() where id = ${u.id}`;
      if (body.barcode !== undefined) await tx.$executeRaw`update products set barcode = ${String(body.barcode ?? "").trim().slice(0, 100) || null}, updated_at = now() where id = ${u.id}`;
      if (body.factor !== undefined) await tx.$executeRaw`update recipe_items set quantity = ${cleanFactor(body.factor)}::numeric where product_id = ${u.id} and strict = true`;
    });
  } catch (e) {
    if (dup(e)) throw new AppError(409, "Another product already uses that barcode");
    throw e;
  }
  return listUnits(ctx, u.parent_public_id);
}

/** A unit is archived, not erased: past sales keep pointing at it. */
export async function deleteUnit(ctx: Ctx, unitId: string) {
  const u = await unitOf(ctx, unitId);
  await prisma.$executeRaw`update products set is_active = false, barcode = null, updated_at = now() where id = ${u.id}`;
  return listUnits(ctx, u.parent_public_id);
}

/** What the till and product lists show for unit products: the parent's stock expressed in units. Empty when the business has no units. */
export async function unitStockFor(businessId: bigint): Promise<Map<bigint, { available: string; parentId: string; factor: string }>> {
  const rows = await prisma.$queryRaw<{ id: bigint; factor: string; parent_stock: string; parent_public_id: string }[]>`
    select r.product_id as id, r.quantity::text as factor, i.stock_quantity::text as parent_stock, i.public_id::text as parent_public_id
      from recipe_items r join products i on i.id = r.ingredient_id where r.business_id = ${businessId} and r.strict = true`;
  return new Map(rows.map((r) => [r.id, { available: available(r.parent_stock, r.factor), parentId: r.parent_public_id, factor: r.factor }]));
}
