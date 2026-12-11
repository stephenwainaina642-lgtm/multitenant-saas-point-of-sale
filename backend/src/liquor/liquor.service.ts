import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { isPublicId, requirePublicId } from "../lib/public-id.js";
import { centsToString, decimalToCents, decimalToMilli, milliToString } from "../lib/money.js";
import { addBranchStock, takeBranchStockOrFail } from "../branches/branch-stock.js";

type Ctx = { businessId: bigint; branchId: bigint; userId: bigint };
type Q = { $queryRaw: <T>(q: TemplateStringsArray, ...v: unknown[]) => Promise<T> };

const TZ = "Africa/Nairobi";
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = 86_400_000;

type SettingsRow = { age_check: boolean; min_age: number; licence_number: string | null; licence_expiry: string | null; hours_mode: string; open_time: string; close_time: string };
const DEFAULTS: SettingsRow = { age_check: true, min_age: 18, licence_number: null, licence_expiry: null, hours_mode: "off", open_time: "08:00", close_time: "23:00" };

async function loadSettings(db: Q, businessId: bigint): Promise<SettingsRow> {
  const [r] = await db.$queryRaw<SettingsRow[]>`select age_check, min_age, licence_number, licence_expiry::text as licence_expiry, hours_mode, to_char(open_time, 'HH24:MI') as open_time, to_char(close_time, 'HH24:MI') as close_time from liquor_settings where business_id = ${businessId}`;
  return r ?? DEFAULTS;
}

/** Minutes since midnight and today's date in Nairobi, the shop's clock. */
export function nairobiNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")!.value), m = Number(parts.find((p) => p.type === "minute")!.value);
  return { minutes: h * 60 + m, date: now.toLocaleDateString("en-CA", { timeZone: TZ }) };
}
const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** Inside the selling hours? A window that runs past midnight (17:00 to 02:00) is handled. */
export function insideHours(open: string, close: string, minutes: number): boolean {
  const o = mins(open), c = mins(close);
  if (o === c) return true;
  return o < c ? minutes >= o && minutes < c : minutes >= o || minutes < c;
}

function shapeSettings(s: SettingsRow, now = new Date()) {
  const n = nairobiNow(now);
  const daysLeft = s.licence_expiry ? Math.round((new Date(s.licence_expiry).getTime() - new Date(n.date).getTime()) / DAY) : null;
  return {
    ageCheck: s.age_check, minAge: s.min_age, licenceNumber: s.licence_number, licenceExpiry: s.licence_expiry, licenceDaysLeft: daysLeft,
    hoursMode: s.hours_mode, openTime: s.open_time, closeTime: s.close_time, insideHours: insideHours(s.open_time, s.close_time, n.minutes),
  };
}

export async function getSettings(ctx: Pick<Ctx, "businessId">) { return shapeSettings(await loadSettings(prisma, ctx.businessId)); }

export async function saveSettings(ctx: Pick<Ctx, "businessId">, body: Record<string, unknown>) {
  const cur = await loadSettings(prisma, ctx.businessId);
  const ageCheck = body.ageCheck === undefined ? cur.age_check : body.ageCheck === true;
  const minAge = body.minAge === undefined ? cur.min_age : Number(body.minAge);
  if (!Number.isInteger(minAge) || minAge < 16 || minAge > 30) throw new AppError(400, "The age limit must be a whole number from 16 to 30");
  const hoursMode = body.hoursMode === undefined ? cur.hours_mode : String(body.hoursMode);
  if (!["off", "warn", "block"].includes(hoursMode)) throw new AppError(400, "Selling hours must be off, warn or block");
  const openTime = body.openTime === undefined ? cur.open_time : String(body.openTime);
  const closeTime = body.closeTime === undefined ? cur.close_time : String(body.closeTime);
  if (!HHMM.test(openTime) || !HHMM.test(closeTime)) throw new AppError(400, "Times must look like 08:00");
  let number = cur.licence_number;
  if (body.licenceNumber !== undefined) number = String(body.licenceNumber ?? "").trim().slice(0, 60) || null;
  let expiry = cur.licence_expiry;
  if (body.licenceExpiry !== undefined) {
    const v = String(body.licenceExpiry ?? "").trim();
    if (v && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(v).getTime()))) throw new AppError(400, "The licence expiry must be a date like 2027-06-30");
    expiry = v || null;
  }
  await prisma.$executeRaw`
    insert into liquor_settings (business_id, age_check, min_age, licence_number, licence_expiry, hours_mode, open_time, close_time, updated_at)
    values (${ctx.businessId}, ${ageCheck}, ${minAge}, ${number}, ${expiry}::date, ${hoursMode}, ${openTime}::time, ${closeTime}::time, now())
    on conflict (business_id) do update set age_check = excluded.age_check, min_age = excluded.min_age, licence_number = excluded.licence_number,
      licence_expiry = excluded.licence_expiry, hours_mode = excluded.hours_mode, open_time = excluded.open_time, close_time = excluded.close_time, updated_at = now()`;
  return getSettings(ctx);
}

// ---------- alcohol items ----------

export async function listProducts(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRaw<{ id: string; name: string; sku: string | null; category: string | null; selling_price: string; is_alcohol: boolean }[]>`
    select p.public_id::text as id, p.name, p.sku, c.name as category, p.selling_price::text, p.is_alcohol
      from products p left join categories c on c.id = p.category_id where p.business_id = ${ctx.businessId} and p.is_active = true order by p.is_alcohol desc, p.name asc limit 2000`;
  return rows.map((r) => ({ id: r.id, name: r.name, sku: r.sku, category: r.category, price: r.selling_price, isAlcohol: r.is_alcohol }));
}

export async function setAlcohol(ctx: Pick<Ctx, "businessId">, body: { productIds?: unknown; isAlcohol?: unknown }) {
  if (!Array.isArray(body.productIds) || body.productIds.length === 0) throw new AppError(400, "Choose at least one product");
  if (body.productIds.length > 1000) throw new AppError(400, "Choose at most 1000 products at a time");
  const ids = body.productIds.map((v) => (isPublicId(v) ? v.toLowerCase() : null));
  if (ids.some((v) => v === null)) throw new AppError(400, "A product id is not valid");
  const flag = body.isAlcohol !== false;
  const n = await prisma.$executeRaw`update products set is_alcohol = ${flag}, updated_at = now() where business_id = ${ctx.businessId} and public_id = any(${ids as string[]}::uuid[])`;
  return { updated: n };
}

/** The product ids flagged as alcohol, for the till. */
export async function alcoholIds(businessId: bigint): Promise<Set<bigint>> {
  const rows = await prisma.$queryRaw<{ id: bigint }[]>`select id from products where business_id = ${businessId} and is_alcohol = true`;
  return new Set(rows.map((r) => r.id));
}

/**
 * The rules a sale with alcohol must meet (Wines & spirits module): the seller confirmed the customer's age, and the sale is
 * inside the selling hours when the business blocks outside them. Sales made offline have already happened, so only the
 * confirmation is asked for later, never refused. Returns the age that was confirmed, or null when no alcohol is on the sale.
 */
export async function enforceLiquorRules(tx: Q, businessId: bigint, productIds: bigint[], opts: { ageConfirmed: boolean; canOverrideHours: boolean; offline: boolean }): Promise<{ minAge: number } | null> {
  const [m] = await tx.$queryRaw<{ on: boolean }[]>`select ('liquor' = any(modules)) as on from businesses where id = ${businessId}`;
  if (!m?.on || productIds.length === 0) return null;
  const [hit] = await tx.$queryRaw<{ n: string }[]>`select count(*)::text as n from products where business_id = ${businessId} and is_alcohol = true and id = any(${productIds}::bigint[])`;
  if (Number(hit!.n) === 0) return null;
  const s = await loadSettings(tx, businessId);
  if (opts.offline) return s.age_check ? { minAge: s.min_age } : null;
  if (s.hours_mode === "block" && !opts.canOverrideHours && !insideHours(s.open_time, s.close_time, nairobiNow().minutes)) {
    throw new AppError(403, `Alcohol cannot be sold outside your selling hours (${s.open_time} to ${s.close_time}). A manager can override.`);
  }
  if (s.age_check) {
    if (!opts.ageConfirmed) throw new AppError(400, `Confirm the customer is ${s.min_age} or older before selling alcohol.`);
    return { minAge: s.min_age };
  }
  return null;
}

// ---------- tots from an open bottle ----------

type LinkRow = { id: string; bottle_id: string; bottle_name: string; bottle_stock: string; tot_id: string; tot_name: string; tot_price: string; tot_stock: string; per: number };
const LINKS = `select l.public_id::text as id, b.public_id::text as bottle_id, b.name as bottle_name, b.stock_quantity::text as bottle_stock,
    t.public_id::text as tot_id, t.name as tot_name, t.selling_price::text as tot_price, t.stock_quantity::text as tot_stock, l.tots_per_bottle as per
  from tot_links l join products b on b.id = l.bottle_product_id join products t on t.id = l.tot_product_id`;
const shapeLink = (r: LinkRow) => ({ id: r.id, bottleId: r.bottle_id, bottleName: r.bottle_name, bottleStock: r.bottle_stock, totId: r.tot_id, totName: r.tot_name, totPrice: r.tot_price, totStock: r.tot_stock, totsPerBottle: r.per });

export async function listTots(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRawUnsafe<LinkRow[]>(`${LINKS} where l.business_id = $1 order by b.name asc`, ctx.businessId);
  return rows.map(shapeLink);
}

async function productOf(ctx: Pick<Ctx, "businessId">, idText: unknown, what: string) {
  if (!isPublicId(idText)) throw new AppError(400, `Choose the ${what}`);
  const [p] = await prisma.$queryRaw<{ id: bigint; name: string; tracks: boolean }[]>`select id, name, tracks_stock as tracks from products where public_id = ${idText.toLowerCase()}::uuid and business_id = ${ctx.businessId} and is_active = true`;
  if (!p) throw new AppError(404, `The ${what} was not found`);
  if (!p.tracks) throw new AppError(400, `${p.name} does not keep stock, so it cannot be used here`);
  return p;
}

export async function linkTots(ctx: Pick<Ctx, "businessId">, body: { bottleProductId?: unknown; totProductId?: unknown; totsPerBottle?: unknown }) {
  const bottle = await productOf(ctx, body.bottleProductId, "bottle product");
  const tot = await productOf(ctx, body.totProductId, "tot product");
  if (bottle.id === tot.id) throw new AppError(400, "The bottle and the tot must be different products");
  const per = Number(body.totsPerBottle);
  if (!Number.isInteger(per) || per < 2 || per > 500) throw new AppError(400, "A bottle must hold a whole number of tots, from 2 to 500");
  try {
    const [r] = await prisma.$queryRaw<{ public_id: string }[]>`insert into tot_links (business_id, bottle_product_id, tot_product_id, tots_per_bottle) values (${ctx.businessId}, ${bottle.id}, ${tot.id}, ${per}) returning public_id::text as public_id`;
    return (await listTots(ctx)).find((l) => l.id === r!.public_id)!;
  } catch (e) {
    if (String((e as Error).message).includes("tot_links_")) throw new AppError(409, "That bottle or tot is already linked");
    throw e;
  }
}

export async function unlinkTots(ctx: Pick<Ctx, "businessId">, idText: string) {
  const id = requirePublicId(idText, "Invalid link id");
  const n = await prisma.$executeRaw`delete from tot_links where public_id = ${id}::uuid and business_id = ${ctx.businessId}`;
  if (!n) throw new AppError(404, "Link not found");
  return { deleted: true };
}

/** Opens whole bottles: they leave the bottle stock and the tots appear in the tot stock, in one step. */
export async function openBottles(ctx: Ctx, idText: string, body: { bottles?: unknown }) {
  const id = requirePublicId(idText, "Invalid link id");
  const bottles = Number(body.bottles ?? 1);
  if (!Number.isInteger(bottles) || bottles < 1 || bottles > 100) throw new AppError(400, "Open a whole number of bottles, from 1 to 100");
  const [l] = await prisma.$queryRaw<{ id: bigint; bottle: bigint; tot: bigint; per: number; bname: string }[]>`
    select l.id, l.bottle_product_id as bottle, l.tot_product_id as tot, l.tots_per_bottle as per, b.name as bname from tot_links l join products b on b.id = l.bottle_product_id
     where l.public_id = ${id}::uuid and l.business_id = ${ctx.businessId}`;
  if (!l) throw new AppError(404, "Link not found");
  const tots = bottles * l.per;
  await prisma.$transaction(async (tx) => {
    await takeBranchStockOrFail(tx, ctx.businessId, ctx.branchId, l.bottle, String(bottles), l.bname);
    await addBranchStock(tx, ctx.businessId, ctx.branchId, l.tot, String(tots));
    await tx.inventoryMovement.create({ data: { businessId: ctx.businessId, branchId: ctx.branchId, productId: l.bottle, type: "OUT", quantity: String(bottles), reference: "OPEN BOTTLE", notes: `Opened ${bottles} for tots` } });
    await tx.inventoryMovement.create({ data: { businessId: ctx.businessId, branchId: ctx.branchId, productId: l.tot, type: "IN", quantity: String(tots), reference: "OPEN BOTTLE", notes: `${tots} tots from ${bottles} bottle${bottles === 1 ? "" : "s"}` } });
    await tx.$executeRaw`insert into tot_openings (business_id, branch_id, link_id, bottles, tots, created_by) values (${ctx.businessId}, ${ctx.branchId}, ${l.id}, ${bottles}, ${tots}, ${ctx.userId})`;
  });
  return (await listTots(ctx)).find((x) => x.id === id)!;
}

/** Pour variance: tots that should exist from the bottles opened, against tots sold and tots still on the counter. */
export async function totReport(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRawUnsafe<(LinkRow & { opened_bottles: string; opened_tots: string; sold: string })[]>(
    `select x.*, coalesce((select sum(o.bottles) from tot_openings o where o.link_id = l.id), 0)::text as opened_bottles,
       coalesce((select sum(o.tots) from tot_openings o where o.link_id = l.id), 0)::text as opened_tots,
       coalesce((select sum(si.quantity) from sale_items si join sales s on s.id = si.sale_id where si.product_id = l.tot_product_id and s.business_id = l.business_id and s.status = 'completed'), 0)::text as sold
     from tot_links l join (${LINKS} where l.business_id = $1) x on x.id = l.public_id::text where l.business_id = $1 order by x.bottle_name asc`, ctx.businessId);
  return rows.map((r) => {
    const opened = decimalToMilli(r.opened_tots), sold = decimalToMilli(r.sold), left = decimalToMilli(r.tot_stock);
    const missing = opened - sold - left; // positive = tots poured or lost that were never sold
    return {
      ...shapeLink(r), openedBottles: Number(r.opened_bottles), openedTots: Number(r.opened_tots), sold: milliToString(sold), onCounter: milliToString(left),
      unaccounted: milliToString(missing), unaccountedValue: centsToString((missing * decimalToCents(r.tot_price)) / 1000n),
    };
  });
}
