import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { isPublicId, requirePublicId } from "../lib/public-id.js";
import { priceSale } from "../sales/sale-calc.js";
import { enforceMarginFloor } from "./margin.js";
import { centsToString, decimalToCents, parseMoney } from "../lib/money.js";

type Ctx = { businessId: bigint };

type LevelRow = { id: bigint; public_id: string; name: string; discount_percent: string; customers: string; overrides: string };

const LEVELS = `select l.id, l.public_id::text as public_id, l.name, l.discount_percent::text as discount_percent,
    (select count(*) from customers c where c.price_level_id = l.id)::text as customers,
    (select count(*) from product_level_prices p where p.level_id = l.id)::text as overrides
  from price_levels l`;

const shape = (r: LevelRow) => ({ id: r.public_id, name: r.name, discountPercent: r.discount_percent, customers: Number(r.customers), overrides: Number(r.overrides) });

function cleanName(v: unknown): string {
  const n = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!n) throw new AppError(400, "Give the price level a name");
  if (n.length > 60) throw new AppError(400, "The name must not exceed 60 characters");
  return n;
}
function cleanPercent(v: unknown): string {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new AppError(400, "The discount must be between 0 and 100 percent");
  return n.toFixed(2);
}

async function levelOf(ctx: Ctx, idText: string) {
  const publicId = requirePublicId(idText, "Invalid price level id");
  const [l] = await prisma.$queryRawUnsafe<{ id: bigint; public_id: string; name: string; discount_percent: string }[]>(
    `select id, public_id::text as public_id, name, discount_percent::text as discount_percent from price_levels where public_id = $1::uuid and business_id = $2`, publicId, ctx.businessId);
  if (!l) throw new AppError(404, "Price level not found");
  return l;
}

export async function listLevels(ctx: Ctx) {
  const rows = await prisma.$queryRawUnsafe<LevelRow[]>(`${LEVELS} where l.business_id = $1 order by l.name asc`, ctx.businessId);
  const [s] = await prisma.$queryRaw<{ m: string | null }[]>`select min_margin_percent::text as m from businesses where id = ${ctx.businessId}`;
  return { levels: rows.map(shape), minMarginPercent: s?.m ?? null };
}

export async function createLevel(ctx: Ctx, body: { name?: unknown; discountPercent?: unknown }) {
  const name = cleanName(body.name);
  const pct = cleanPercent(body.discountPercent);
  try {
    const [r] = await prisma.$queryRaw<{ public_id: string }[]>`insert into price_levels (business_id, name, discount_percent) values (${ctx.businessId}, ${name}, ${pct}::numeric) returning public_id::text as public_id`;
    return (await listLevels(ctx)).levels.find((l) => l.id === r!.public_id)!;
  } catch (e) {
    if (String((e as Error).message).includes("price_levels_business_id_name_key")) throw new AppError(409, "A price level with that name already exists");
    throw e;
  }
}

export async function updateLevel(ctx: Ctx, idText: string, body: { name?: unknown; discountPercent?: unknown }) {
  const l = await levelOf(ctx, idText);
  const name = body.name === undefined ? l.name : cleanName(body.name);
  const pct = body.discountPercent === undefined ? l.discount_percent : cleanPercent(body.discountPercent);
  try {
    await prisma.$executeRaw`update price_levels set name = ${name}, discount_percent = ${pct}::numeric where id = ${l.id}`;
  } catch (e) {
    if (String((e as Error).message).includes("price_levels_business_id_name_key")) throw new AppError(409, "A price level with that name already exists");
    throw e;
  }
  return (await listLevels(ctx)).levels.find((x) => x.id === l.public_id)!;
}

export async function deleteLevel(ctx: Ctx, idText: string) {
  const l = await levelOf(ctx, idText);
  await prisma.$executeRaw`delete from price_levels where id = ${l.id}`; // customers fall back to the normal price
  return { deleted: true };
}

/** A level's own prices, one per product that has one (the rest follow the level's percent off). */
export async function levelPrices(ctx: Ctx, idText: string) {
  const l = await levelOf(ctx, idText);
  const rows = await prisma.$queryRaw<{ product_id: string; name: string; selling_price: string; price: string }[]>`
    select pr.public_id::text as product_id, pr.name, pr.selling_price::text, p.price::text from product_level_prices p join products pr on pr.id = p.product_id
     where p.level_id = ${l.id} and pr.business_id = ${ctx.businessId} order by pr.name asc`;
  return { level: { id: l.public_id, name: l.name, discountPercent: l.discount_percent }, prices: rows.map((r) => ({ productId: r.product_id, name: r.name, sellingPrice: r.selling_price, price: r.price })) };
}

/** Sets or clears the price one product has on a level. A null or empty price removes it. */
export async function setLevelPrices(ctx: Ctx, idText: string, body: { prices?: unknown }) {
  const l = await levelOf(ctx, idText);
  if (!Array.isArray(body.prices) || body.prices.length === 0) throw new AppError(400, "Send at least one price");
  if (body.prices.length > 500) throw new AppError(400, "Send at most 500 prices at a time");
  await prisma.$transaction(async (tx) => {
    for (const raw of body.prices as { productId?: unknown; price?: unknown }[]) {
      const pid = typeof raw?.productId === "string" ? raw.productId : "";
      if (!isPublicId(pid)) throw new AppError(400, "A product id is not valid");
      const [p] = await tx.$queryRaw<{ id: bigint }[]>`select id from products where public_id = ${pid}::uuid and business_id = ${ctx.businessId}`;
      if (!p) throw new AppError(404, "A product was not found");
      if (raw.price === null || raw.price === "" || raw.price === undefined) {
        await tx.$executeRaw`delete from product_level_prices where level_id = ${l.id} and product_id = ${p.id}`;
        continue;
      }
      const cents = parseMoney(raw.price, "Price");
      if (cents < 0n) throw new AppError(400, "A price cannot be negative");
      await tx.$executeRaw`insert into product_level_prices (level_id, product_id, price) values (${l.id}, ${p.id}, ${centsToString(cents)}::numeric)
        on conflict (level_id, product_id) do update set price = excluded.price`;
    }
  });
  return levelPrices(ctx, idText);
}

/** The level a customer is on (or none). */
export async function assignCustomer(ctx: Ctx, customerIdText: string, body: { levelId?: unknown }) {
  const customerId = requirePublicId(customerIdText, "Invalid customer id");
  const [c] = await prisma.$queryRaw<{ id: bigint; name: string }[]>`select id, name from customers where public_id = ${customerId}::uuid and business_id = ${ctx.businessId}`;
  if (!c) throw new AppError(404, "Customer not found");
  if (body.levelId === null || body.levelId === "" || body.levelId === undefined) {
    await prisma.$executeRaw`update customers set price_level_id = null, updated_at = now() where id = ${c.id}`;
    return { customerId, levelId: null };
  }
  const l = await levelOf(ctx, String(body.levelId));
  await prisma.$executeRaw`update customers set price_level_id = ${l.id}, updated_at = now() where id = ${c.id}`;
  return { customerId, levelId: l.public_id, levelName: l.name };
}

/** What a customer pays on their level: only products whose price differs from the normal one. The till turns each saving into a discount. */
export async function pricesForCustomer(ctx: Ctx, customerIdText: string) {
  const customerId = requirePublicId(customerIdText, "Invalid customer id");
  const [row] = await prisma.$queryRaw<{ level_id: bigint | null; public_id: string | null; name: string | null; pct: string | null }[]>`
    select l.id as level_id, l.public_id::text as public_id, l.name, l.discount_percent::text as pct from customers c left join price_levels l on l.id = c.price_level_id
     where c.public_id = ${customerId}::uuid and c.business_id = ${ctx.businessId}`;
  if (!row) throw new AppError(404, "Customer not found");
  if (!row.level_id) return { level: null, prices: {} as Record<string, string> };
  const bp = BigInt(Math.round(Number(row.pct) * 100)); // percent -> basis points
  const products = await prisma.$queryRaw<{ public_id: string; selling_price: string; override: string | null }[]>`
    select p.public_id::text as public_id, p.selling_price::text, o.price::text as override from products p
      left join product_level_prices o on o.product_id = p.id and o.level_id = ${row.level_id}
     where p.business_id = ${ctx.businessId} and p.is_active = true`;
  const prices: Record<string, string> = {};
  for (const p of products) {
    const retail = decimalToCents(p.selling_price);
    const levelCents = p.override !== null ? decimalToCents(p.override) : (retail * (10000n - bp) + 5000n) / 10000n;
    if (levelCents < retail) prices[p.public_id] = centsToString(levelCents);
  }
  return { level: { id: row.public_id, name: row.name, discountPercent: row.pct }, prices };
}

export async function setMinMargin(ctx: Ctx, body: { minMarginPercent?: unknown }) {
  const v = body.minMarginPercent;
  if (v === null || v === "" || v === undefined) {
    await prisma.$executeRaw`update businesses set min_margin_percent = null where id = ${ctx.businessId}`;
    return { minMarginPercent: null };
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1000) throw new AppError(400, "The minimum margin must be between 0 and 1000 percent");
  await prisma.$executeRaw`update businesses set min_margin_percent = ${n.toFixed(2)}::numeric where id = ${ctx.businessId}`;
  return { minMarginPercent: n.toFixed(2) };
}

/** Every active customer with the level they are on, for assigning levels in bulk. */
export async function customersWithLevels(ctx: Ctx) {
  const rows = await prisma.$queryRaw<{ id: string; name: string; phone: string | null; level_id: string | null }[]>`
    select c.public_id::text as id, c.name, c.phone, l.public_id::text as level_id from customers c left join price_levels l on l.id = c.price_level_id
     where c.business_id = ${ctx.businessId} and c.is_active = true order by c.name asc limit 1000`;
  return rows.map((r) => ({ id: r.id, name: r.name, phone: r.phone, levelId: r.level_id }));
}

/** Asks the minimum-margin floor about a basket before it is saved, so the till can tell the cashier at once. Nothing is stored. */
export async function checkMargin(ctx: Ctx, body: { items?: unknown; discount?: unknown }) {
  if (!Array.isArray(body.items) || body.items.length === 0) throw new AppError(400, "At least one item is required");
  await prisma.$transaction(async (tx) => {
    const { lines } = await priceSale(tx, ctx.businessId, body.items as never, body.discount ?? 0, 0);
    await enforceMarginFloor(tx, ctx.businessId, lines, parseMoney(body.discount ?? 0, "Discount"));
  });
  return { ok: true };
}
