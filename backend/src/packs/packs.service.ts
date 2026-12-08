import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { isPublicId } from "../lib/public-id.js";
import { parseMoney, parseQuantity, centsToString, milliToString } from "../lib/money.js";

type Row = { public_id: string; name: string; unit_quantity: string; price: string; barcode: string | null; is_active: boolean; product_id: string; product_name: string; selling_price: string };

const shape = (r: Row) => ({
  id: r.public_id, name: r.name, units: r.unit_quantity, price: r.price, barcode: r.barcode, isActive: r.is_active,
  productId: r.product_id, productName: r.product_name, sellingPrice: r.selling_price,
  singlesCost: String(Math.round(Number(r.unit_quantity) * Number(r.selling_price) * 100) / 100),
});

const SELECT = `select k.public_id::text, k.name, k.unit_quantity::text, k.price::text, k.barcode, k.is_active, p.public_id::text as product_id, p.name as product_name, p.selling_price::text
  from product_packs k join products p on p.id = k.product_id`;

export async function listPacks(businessId: bigint, activeOnly = false) {
  const rows = await prisma.$queryRawUnsafe<Row[]>(`${SELECT} where k.business_id = $1 ${activeOnly ? "and k.is_active and p.is_active" : ""} order by p.name, k.unit_quantity limit 1000`, businessId);
  return rows.map(shape);
}

type Body = { productId?: unknown; name?: unknown; units?: unknown; price?: unknown; barcode?: unknown; isActive?: unknown };

async function one(businessId: bigint, id: string) {
  const [r] = await prisma.$queryRawUnsafe<Row[]>(`${SELECT} where k.business_id = $1 and k.public_id = $2::uuid`, businessId, id.toLowerCase());
  return r ? shape(r) : null;
}

async function clean(businessId: bigint, body: Body, selfId?: string) {
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
  if (!name) throw new AppError(400, "Give the pack a name, like Carton of 24");
  const units = parseQuantity(body.units, "Units in the pack");
  if (units < 2_000n) throw new AppError(400, "A pack holds at least 2 units");
  const price = parseMoney(body.price, "Pack price");
  if (price < 0n) throw new AppError(400, "The pack price cannot be negative");
  const barcode = typeof body.barcode === "string" && body.barcode.trim() ? body.barcode.trim().slice(0, 100) : null;
  if (barcode) {
    const clash = await prisma.$queryRaw<{ n: string }[]>`
      select (select count(*) from products where business_id = ${businessId} and (barcode = ${barcode} or sku = ${barcode}))
           + (select count(*) from product_packs where business_id = ${businessId} and barcode = ${barcode} and (${selfId ?? null}::uuid is null or public_id <> ${selfId ?? null}::uuid)) as n`;
    if (Number(clash[0]!.n) > 0) throw new AppError(409, "That barcode is already used by a product or another pack");
  }
  return { name, units: milliToString(units), price: centsToString(price), barcode };
}

export async function createPack(businessId: bigint, body: Body) {
  if (typeof body.productId !== "string" || !isPublicId(body.productId)) throw new AppError(400, "Choose a product");
  const product = await prisma.product.findFirst({ where: { publicId: body.productId.toLowerCase(), businessId, isActive: true }, select: { id: true } });
  if (!product) throw new AppError(404, "Product not found");
  const c = await clean(businessId, body);
  try {
    const [row] = await prisma.$queryRaw<{ public_id: string }[]>`
      insert into product_packs (business_id, product_id, name, unit_quantity, price, barcode) values (${businessId}, ${product.id}, ${c.name}, ${c.units}::numeric, ${c.price}::numeric, ${c.barcode}) returning public_id::text`;
    return (await one(businessId, row!.public_id))!;
  } catch (e) {
    if ((e as { code?: string; meta?: { code?: string } }).meta?.code === "23505" || /product_packs_product_name_key|duplicate key/.test(String(e))) throw new AppError(409, "This product already has a pack with that name");
    throw e;
  }
}

export async function updatePack(businessId: bigint, id: string, body: Body) {
  if (!isPublicId(id)) throw new AppError(404, "Pack not found");
  const existing = await one(businessId, id);
  if (!existing) throw new AppError(404, "Pack not found");
  if (typeof body.isActive === "boolean" && Object.keys(body).length === 1) {
    await prisma.$executeRaw`update product_packs set is_active = ${body.isActive} where business_id = ${businessId} and public_id = ${id.toLowerCase()}::uuid`;
    return (await one(businessId, id))!;
  }
  const c = await clean(businessId, { name: existing.name, units: existing.units, price: existing.price, barcode: existing.barcode, ...body }, id.toLowerCase());
  try {
    await prisma.$executeRaw`update product_packs set name = ${c.name}, unit_quantity = ${c.units}::numeric, price = ${c.price}::numeric, barcode = ${c.barcode} where business_id = ${businessId} and public_id = ${id.toLowerCase()}::uuid`;
  } catch (e) {
    if (/product_packs_product_name_key|duplicate key/.test(String(e))) throw new AppError(409, "This product already has a pack with that name");
    throw e;
  }
  return (await one(businessId, id))!;
}

export async function deletePack(businessId: bigint, id: string) {
  if (!isPublicId(id)) throw new AppError(404, "Pack not found");
  const n = await prisma.$executeRaw`delete from product_packs where business_id = ${businessId} and public_id = ${id.toLowerCase()}::uuid`;
  if (n === 0) throw new AppError(404, "Pack not found");
}
