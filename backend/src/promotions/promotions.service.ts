import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { isPublicId } from "../lib/public-id.js";
import { parseMoney, parseQuantity, centsToString, milliToString } from "../lib/money.js";

/** What the till and the Offers screen see. Money and quantities are strings so nothing is rounded on the way. */
type Row = { public_id: string; name: string; kind: string; min_quantity: string; value: string; starts_on: Date | null; ends_on: Date | null; is_active: boolean; product_id: string; product_name: string; selling_price: string };

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const shape = (r: Row) => ({
  id: r.public_id, name: r.name, kind: r.kind, minQty: r.min_quantity, value: r.value, startsOn: day(r.starts_on), endsOn: day(r.ends_on),
  isActive: r.is_active, productId: r.product_id, productName: r.product_name, sellingPrice: r.selling_price,
});

const SELECT = `select o.public_id::text, o.name, o.kind, o.min_quantity::text, o.value::text, o.starts_on, o.ends_on, o.is_active, p.public_id::text as product_id, p.name as product_name, p.selling_price::text
  from promotions o join products p on p.id = o.product_id`;

const today = "(now() at time zone 'Africa/Nairobi')::date";

export async function listPromotions(businessId: bigint) {
  const rows = await prisma.$queryRawUnsafe<Row[]>(`${SELECT} where o.business_id = $1 order by o.is_active desc, o.created_at desc limit 500`, businessId);
  return rows.map(shape);
}

/** The offers running right now (active and inside their dates), for the till. */
export async function activePromotions(businessId: bigint) {
  const rows = await prisma.$queryRawUnsafe<Row[]>(
    `${SELECT} where o.business_id = $1 and o.is_active and p.is_active and (o.starts_on is null or o.starts_on <= ${today}) and (o.ends_on is null or o.ends_on >= ${today})`, businessId);
  return rows.map(shape);
}

type Body = { productId?: unknown; name?: unknown; kind?: unknown; minQty?: unknown; value?: unknown; startsOn?: unknown; endsOn?: unknown };

function parseDate(v: unknown, label: string): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new AppError(400, `${label} must be a date like 2026-12-24`);
  return v;
}

async function clean(body: Body) {
  const kind = typeof body.kind === "string" ? body.kind : "";
  if (!["multibuy", "break", "percent"].includes(kind)) throw new AppError(400, "Choose an offer type: multi-buy, price break or percent off");
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
  const minQty = parseQuantity(body.minQty ?? 1, "Minimum quantity");
  if (minQty <= 0n) throw new AppError(400, "Minimum quantity must be more than zero");
  if (kind === "multibuy" && minQty < 2_000n) throw new AppError(400, "A multi-buy needs at least 2 items (for example 3 for KES 100)");
  const value = parseMoney(body.value, kind === "percent" ? "Percent" : "Offer price");
  if (value < 0n) throw new AppError(400, "The offer value cannot be negative");
  if (kind === "percent" && (value <= 0n || value > 10_000n)) throw new AppError(400, "Percent off must be between 0 and 100");
  const startsOn = parseDate(body.startsOn, "Start date");
  const endsOn = parseDate(body.endsOn, "End date");
  if (startsOn && endsOn && endsOn < startsOn) throw new AppError(400, "The end date is before the start date");
  return { kind, name, minQty: milliToString(minQty), value: centsToString(value), startsOn, endsOn };
}

async function productFor(businessId: bigint, publicId: unknown) {
  if (typeof publicId !== "string" || !isPublicId(publicId)) throw new AppError(400, "Choose a product for the offer");
  const p = await prisma.product.findFirst({ where: { publicId: publicId.toLowerCase(), businessId }, select: { id: true, name: true, sellingPrice: true } });
  if (!p) throw new AppError(404, "Product not found");
  return p;
}

export async function createPromotion(businessId: bigint, body: Body) {
  const product = await productFor(businessId, body.productId);
  const c = await clean(body);
  const name = c.name || defaultName(c.kind, c.minQty, c.value, product.name);
  const [row] = await prisma.$queryRaw<{ public_id: string }[]>`
    insert into promotions (business_id, product_id, name, kind, min_quantity, value, starts_on, ends_on)
    values (${businessId}, ${product.id}, ${name}, ${c.kind}, ${c.minQty}::numeric, ${c.value}::numeric, ${c.startsOn}::date, ${c.endsOn}::date) returning public_id::text`;
  return (await fetchOne(businessId, row!.public_id))!;
}

export async function updatePromotion(businessId: bigint, id: string, body: Body & { isActive?: unknown }) {
  if (!isPublicId(id)) throw new AppError(404, "Offer not found");
  const existing = await fetchOne(businessId, id);
  if (!existing) throw new AppError(404, "Offer not found");
  // Switching an offer on or off is its own small change.
  if (typeof body.isActive === "boolean" && Object.keys(body).length === 1) {
    await prisma.$executeRaw`update promotions set is_active = ${body.isActive} where business_id = ${businessId} and public_id = ${id.toLowerCase()}::uuid`;
    return (await fetchOne(businessId, id))!;
  }
  const product = await productFor(businessId, body.productId ?? existing.productId);
  const c = await clean({ ...existing, ...body, productId: existing.productId });
  const name = c.name || defaultName(c.kind, c.minQty, c.value, product.name);
  await prisma.$executeRaw`
    update promotions set product_id = ${product.id}, name = ${name}, kind = ${c.kind}, min_quantity = ${c.minQty}::numeric, value = ${c.value}::numeric,
      starts_on = ${c.startsOn}::date, ends_on = ${c.endsOn}::date
    where business_id = ${businessId} and public_id = ${id.toLowerCase()}::uuid`;
  return (await fetchOne(businessId, id))!;
}

export async function deletePromotion(businessId: bigint, id: string) {
  if (!isPublicId(id)) throw new AppError(404, "Offer not found");
  const n = await prisma.$executeRaw`delete from promotions where business_id = ${businessId} and public_id = ${id.toLowerCase()}::uuid`;
  if (n === 0) throw new AppError(404, "Offer not found");
}

async function fetchOne(businessId: bigint, id: string) {
  const rows = await prisma.$queryRawUnsafe<Row[]>(`${SELECT} where o.business_id = $1 and o.public_id = $2::uuid`, businessId, id.toLowerCase());
  return rows[0] ? shape(rows[0]) : null;
}

function defaultName(kind: string, minQty: string, value: string, product: string) {
  const q = Number(minQty);
  if (kind === "multibuy") return `${q} for KES ${Number(value)} (${product})`;
  if (kind === "percent") return `${Number(value)}% off ${product}`;
  return `${product} at KES ${Number(value)} from ${q}`;
}
