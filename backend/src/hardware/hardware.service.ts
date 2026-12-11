import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { requirePublicId } from "../lib/public-id.js";
import { centsToString, parseMoney } from "../lib/money.js";

type Ctx = { businessId: bigint; userId: bigint };
type Q = { $queryRaw: <T>(q: TemplateStringsArray, ...v: unknown[]) => Promise<T> };

const clean = (v: unknown, max: number, what: string, required = false): string | null => {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) { if (required) throw new AppError(400, `${what} is required`); return null; }
  if (s.length > max) throw new AppError(400, `${what} must be at most ${max} characters`);
  return s;
};

async function customerIdOf(businessId: bigint, publicId: unknown): Promise<bigint> {
  const id = requirePublicId(String(publicId ?? ""), "Choose a customer");
  const [c] = await prisma.$queryRaw<{ id: bigint }[]>`select id from customers where public_id = ${id}::uuid and business_id = ${businessId}`;
  if (!c) throw new AppError(404, "Customer not found");
  return c.id;
}

// ---------------------------------------------------------------- sites
type SiteRow = { public_id: string; name: string; address: string | null; contact_name: string | null; contact_phone: string | null; credit_limit: string; is_active: boolean; customer_id: string; customer_name: string; owed: string; sales_count: number };

function siteOut(r: SiteRow) {
  const limit = Number(r.credit_limit);
  const owed = Number(r.owed);
  return {
    id: r.public_id, name: r.name, address: r.address, contactName: r.contact_name, contactPhone: r.contact_phone,
    creditLimit: r.credit_limit, isActive: r.is_active, customerId: r.customer_id, customerName: r.customer_name,
    owed: r.owed, salesCount: r.sales_count, overLimit: limit > 0 && owed > limit,
  };
}

export async function listSites(ctx: Pick<Ctx, "businessId">, customerPublicId?: string) {
  const cust = customerPublicId ? requirePublicId(customerPublicId, "Invalid customer id") : null;
  const rows = await prisma.$queryRaw<SiteRow[]>`
    select s.public_id::text, s.name, s.address, s.contact_name, s.contact_phone, s.credit_limit::text, s.is_active,
           c.public_id::text as customer_id, c.name as customer_name,
           coalesce(sum(sa.balance_due) filter (where sa.status = 'completed'), 0)::numeric(12,2)::text as owed,
           count(sa.id) filter (where sa.status = 'completed')::int as sales_count
      from customer_sites s
      join customers c on c.id = s.customer_id
      left join sale_sites ss on ss.site_id = s.id
      left join sales sa on sa.id = ss.sale_id
     where s.business_id = ${ctx.businessId} and s.is_active
       and (${cust}::uuid is null or c.public_id = ${cust}::uuid)
     group by s.id, c.id
     order by lower(c.name), lower(s.name)`;
  return rows.map(siteOut);
}

export async function createSite(ctx: Ctx, body: Record<string, unknown>) {
  const customerId = await customerIdOf(ctx.businessId, body.customerId);
  const name = clean(body.name, 150, "Site name", true)!;
  const limit = body.creditLimit === undefined || body.creditLimit === "" ? 0n : parseMoney(body.creditLimit as string | number, "Credit limit");
  if (limit < 0n) throw new AppError(400, "Credit limit cannot be negative");
  try {
    const [r] = await prisma.$queryRaw<{ public_id: string }[]>`
      insert into customer_sites (business_id, customer_id, name, address, contact_name, contact_phone, credit_limit)
      values (${ctx.businessId}, ${customerId}, ${name}, ${clean(body.address, 300, "Address")}, ${clean(body.contactName, 150, "Contact name")}, ${clean(body.contactPhone, 40, "Contact phone")}, ${centsToString(limit)}::numeric)
      returning public_id::text`;
    return (await listSites(ctx)).find((s) => s.id === r!.public_id)!;
  } catch (e) {
    if (String((e as Error).message).includes("customer_sites_name_unique")) throw new AppError(409, "This customer already has a site with that name");
    throw e;
  }
}

export async function updateSite(ctx: Ctx, idText: string, body: Record<string, unknown>) {
  const id = requirePublicId(idText, "Invalid site id");
  const name = clean(body.name, 150, "Site name", true)!;
  const limit = body.creditLimit === undefined || body.creditLimit === "" ? 0n : parseMoney(body.creditLimit as string | number, "Credit limit");
  if (limit < 0n) throw new AppError(400, "Credit limit cannot be negative");
  const n = await prisma.$executeRaw`
    update customer_sites set name = ${name}, address = ${clean(body.address, 300, "Address")}, contact_name = ${clean(body.contactName, 150, "Contact name")},
           contact_phone = ${clean(body.contactPhone, 40, "Contact phone")}, credit_limit = ${centsToString(limit)}::numeric
     where public_id = ${id}::uuid and business_id = ${ctx.businessId}`;
  if (!n) throw new AppError(404, "Site not found");
  return (await listSites(ctx)).find((s) => s.id === id)!;
}

export async function archiveSite(ctx: Pick<Ctx, "businessId">, idText: string) {
  const id = requirePublicId(idText, "Invalid site id");
  const n = await prisma.$executeRaw`update customer_sites set is_active = false where public_id = ${id}::uuid and business_id = ${ctx.businessId}`;
  if (!n) throw new AppError(404, "Site not found");
  return { archived: true };
}

/** Called inside the sale transaction: the site must be the customer's, and its credit limit must hold. Returns the site's internal id. */
export async function checkSiteForSale(tx: Q, businessId: bigint, sitePublicId: string, customerId: bigint | null, newBalanceCents: bigint): Promise<bigint> {
  const id = requirePublicId(sitePublicId, "Invalid site");
  const [s] = await tx.$queryRaw<{ id: bigint; customer_id: bigint; name: string; credit_limit: string; owed: string }[]>`
    select s.id, s.customer_id, s.name, s.credit_limit::text,
           coalesce((select sum(sa.balance_due) from sale_sites ss join sales sa on sa.id = ss.sale_id where ss.site_id = s.id and sa.status = 'completed'), 0)::numeric(12,2)::text as owed
      from customer_sites s where s.public_id = ${id}::uuid and s.business_id = ${businessId} and s.is_active for update`;
  if (!s) throw new AppError(404, "Site not found");
  if (customerId === null || s.customer_id !== customerId) throw new AppError(400, "That site belongs to a different customer");
  const limit = parseMoney(s.credit_limit, "limit");
  if (limit > 0n && newBalanceCents > 0n && parseMoney(s.owed, "owed") + newBalanceCents > limit) {
    throw new AppError(400, `${s.name} is over its credit limit of KSh ${s.credit_limit}. It already owes KSh ${s.owed}.`);
  }
  return s.id;
}

export async function siteStatement(ctx: Pick<Ctx, "businessId">, idText: string) {
  const id = requirePublicId(idText, "Invalid site id");
  const site = (await listSites(ctx)).find((s) => s.id === id);
  if (!site) throw new AppError(404, "Site not found");
  const rows = await prisma.$queryRaw<{ receipt: string; sale_date: Date; total: string; paid: string; balance: string; status: string }[]>`
    select sa.receipt_number as receipt, sa.sale_date, sa.total::text, sa.amount_paid::text as paid, sa.balance_due::text as balance, sa.status
      from sale_sites ss join sales sa on sa.id = ss.sale_id join customer_sites s on s.id = ss.site_id
     where s.public_id = ${id}::uuid and s.business_id = ${ctx.businessId}
     order by sa.sale_date desc limit 200`;
  return { site, sales: rows.map((r) => ({ receipt: r.receipt, date: r.sale_date, total: r.total, paid: r.paid, balance: r.balance, status: r.status })) };
}

// ---------------------------------------------------------------- delivery notes
async function nextNoteNumber(tx: Q, businessId: bigint): Promise<string> {
  await tx.$queryRaw`select (pg_advisory_xact_lock(${businessId}) is null)::int as locked`;
  const [r] = await tx.$queryRaw<{ n: number }[]>`select coalesce(max(substring(note_number from 4)::int), 0) + 1 as n from delivery_notes where business_id = ${businessId} and note_number ~ '^DN-[0-9]+$'`;
  return `DN-${String(r!.n).padStart(5, "0")}`;
}

type NoteRow = { public_id: string; note_number: string; deliver_to: string | null; driver: string | null; vehicle: string | null; delivery_charge: string; status: string; delivered_at: Date | null; received_by: string | null; created_at: Date; sale_public_id: string; receipt: string; sale_total: string; sale_paid: string; sale_balance: string; customer_name: string | null; customer_phone: string | null; site_name: string | null };

const noteSelect = (businessId: bigint, filter: string | null) => prisma.$queryRaw<NoteRow[]>`
  select d.public_id::text, d.note_number, d.deliver_to, d.driver, d.vehicle, d.delivery_charge::text, d.status, d.delivered_at, d.received_by, d.created_at,
         sa.public_id::text as sale_public_id, sa.receipt_number as receipt, sa.total::text as sale_total, sa.amount_paid::text as sale_paid, sa.balance_due::text as sale_balance,
         c.name as customer_name, c.phone as customer_phone, st.name as site_name
    from delivery_notes d join sales sa on sa.id = d.sale_id
    left join customers c on c.id = sa.customer_id
    left join sale_sites ss on ss.sale_id = sa.id left join customer_sites st on st.id = ss.site_id
   where d.business_id = ${businessId} and (${filter}::uuid is null or d.public_id = ${filter}::uuid)
   order by d.created_at desc limit 100`;

async function noteOut(r: NoteRow) {
  const items = await prisma.$queryRaw<{ name: string; sku: string | null; quantity: string; unit: string | null; location: string | null }[]>`
    select p.name, p.sku, si.quantity::text, p.unit_of_measure as unit, pl.location
      from sale_items si join sales sa on sa.id = si.sale_id join products p on p.id = si.product_id left join product_locations pl on pl.product_id = p.id
     where sa.public_id = ${r.sale_public_id}::uuid order by si.id`;
  const charge = parseMoney(r.delivery_charge, "charge");
  const balance = parseMoney(r.sale_balance, "balance");
  return {
    id: r.public_id, number: r.note_number, deliverTo: r.deliver_to, driver: r.driver, vehicle: r.vehicle, deliveryCharge: r.delivery_charge,
    status: r.status, deliveredAt: r.delivered_at, receivedBy: r.received_by, createdAt: r.created_at,
    receipt: r.receipt, saleTotal: r.sale_total, salePaid: r.sale_paid, customerName: r.customer_name, customerPhone: r.customer_phone, siteName: r.site_name,
    balanceOnDelivery: centsToString(balance + (r.status === "pending" ? charge : 0n)),
    items: items.map((i) => ({ name: i.name, sku: i.sku, quantity: i.quantity, unit: i.unit, location: i.location })),
  };
}

export async function listNotes(ctx: Pick<Ctx, "businessId">) {
  return Promise.all((await noteSelect(ctx.businessId, null)).map(noteOut));
}

export async function createNote(ctx: Ctx, body: Record<string, unknown>) {
  const salePublic = requirePublicId(String(body.saleId ?? ""), "Choose a sale");
  const charge = body.deliveryCharge === undefined || body.deliveryCharge === "" ? 0n : parseMoney(body.deliveryCharge as string | number, "Delivery charge");
  if (charge < 0n) throw new AppError(400, "Delivery charge cannot be negative");
  const pid = await prisma.$transaction(async (tx) => {
    const [sa] = await tx.$queryRaw<{ id: bigint; status: string }[]>`select id, status from sales where public_id = ${salePublic}::uuid and business_id = ${ctx.businessId}`;
    if (!sa) throw new AppError(404, "Sale not found");
    if (sa.status !== "completed") throw new AppError(400, "Only a completed sale can be delivered");
    const number = await nextNoteNumber(tx, ctx.businessId);
    const [r] = await tx.$queryRaw<{ public_id: string }[]>`
      insert into delivery_notes (business_id, sale_id, note_number, deliver_to, driver, vehicle, delivery_charge, created_by)
      values (${ctx.businessId}, ${sa.id}, ${number}, ${clean(body.deliverTo, 300, "Deliver to")}, ${clean(body.driver, 150, "Driver")}, ${clean(body.vehicle, 60, "Vehicle")}, ${centsToString(charge)}::numeric, ${ctx.userId})
      returning public_id::text`;
    return r!.public_id;
  });
  return noteOut((await noteSelect(ctx.businessId, pid))[0]!);
}

export async function markDelivered(ctx: Pick<Ctx, "businessId">, idText: string, body: Record<string, unknown>) {
  const id = requirePublicId(idText, "Invalid delivery note id");
  const receivedBy = clean(body.receivedBy, 150, "Received by", true);
  const n = await prisma.$executeRaw`update delivery_notes set status = 'delivered', delivered_at = now(), received_by = ${receivedBy} where public_id = ${id}::uuid and business_id = ${ctx.businessId} and status = 'pending'`;
  if (!n) throw new AppError(404, "Delivery note not found, or already delivered");
  return noteOut((await noteSelect(ctx.businessId, id))[0]!);
}

export async function recentSales(ctx: Pick<Ctx, "businessId">, q: string) {
  const term = `%${q.trim().replace(/[%_]/g, "")}%`;
  const rows = await prisma.$queryRaw<{ public_id: string; receipt: string; sale_date: Date; total: string; customer: string | null }[]>`
    select sa.public_id::text, sa.receipt_number as receipt, sa.sale_date, sa.total::text, c.name as customer
      from sales sa left join customers c on c.id = sa.customer_id
     where sa.business_id = ${ctx.businessId} and sa.status = 'completed' and (sa.receipt_number ilike ${term} or c.name ilike ${term})
     order by sa.sale_date desc limit 20`;
  return rows.map((r) => ({ id: r.public_id, receipt: r.receipt, date: r.sale_date, total: r.total, customer: r.customer }));
}

// ---------------------------------------------------------------- margins and locations
export async function marginReport(ctx: Pick<Ctx, "businessId">, from?: string, to?: string) {
  const f = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : "1970-01-01";
  const t = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : "2999-12-31";
  const rows = await prisma.$queryRaw<{ family: string; revenue: string; cost: string; qty: string }[]>`
    select coalesce(c.name, 'No category') as family, sum(si.total)::text as revenue, sum(si.quantity * si.cost_price)::text as cost, sum(si.quantity)::text as qty
      from sale_items si join sales sa on sa.id = si.sale_id join products p on p.id = si.product_id left join categories c on c.id = p.category_id
     where sa.business_id = ${ctx.businessId} and sa.status = 'completed'
       and (sa.sale_date at time zone 'Africa/Nairobi')::date between ${f}::date and ${t}::date
     group by c.name order by sum(si.total) desc`;
  return rows.map((r) => {
    const rev = Number(r.revenue), cost = Number(r.cost);
    return { family: r.family, revenue: rev.toFixed(2), cost: cost.toFixed(2), profit: (rev - cost).toFixed(2), marginPercent: rev > 0 ? Number((((rev - cost) / rev) * 100).toFixed(1)) : 0, quantity: r.qty };
  });
}

export async function listLocations(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRaw<{ public_id: string; name: string; sku: string | null; location: string | null }[]>`
    select p.public_id::text, p.name, p.sku, pl.location from products p left join product_locations pl on pl.product_id = p.id
     where p.business_id = ${ctx.businessId} and p.is_active order by lower(p.name) limit 2000`;
  return rows.map((r) => ({ id: r.public_id, name: r.name, sku: r.sku, location: r.location }));
}

export async function setLocations(ctx: Pick<Ctx, "businessId">, body: { productIds?: unknown; location?: unknown }) {
  const ids = Array.isArray(body.productIds) ? body.productIds.map((x) => requirePublicId(String(x), "Invalid product id")) : [];
  if (!ids.length || ids.length > 500) throw new AppError(400, "Choose between 1 and 500 products");
  const loc = typeof body.location === "string" ? body.location.trim() : "";
  if (loc.length > 60) throw new AppError(400, "A location must be at most 60 characters");
  if (!loc) {
    await prisma.$executeRaw`delete from product_locations where business_id = ${ctx.businessId} and product_id in (select id from products where business_id = ${ctx.businessId} and public_id = any(${ids}::uuid[]))`;
  } else {
    await prisma.$executeRaw`insert into product_locations (product_id, business_id, location) select id, business_id, ${loc} from products where business_id = ${ctx.businessId} and public_id = any(${ids}::uuid[]) on conflict (product_id) do update set location = excluded.location`;
  }
  return { updated: ids.length };
}
