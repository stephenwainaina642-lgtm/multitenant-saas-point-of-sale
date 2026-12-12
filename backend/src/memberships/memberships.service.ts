import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { isPublicId, requirePublicId } from "../lib/public-id.js";
import { centsToString, parseMoney } from "../lib/money.js";

type Ctx = { businessId: bigint; userId: bigint };
type Tx = { $queryRaw: <T>(q: TemplateStringsArray, ...v: unknown[]) => Promise<T>; $executeRaw: (q: TemplateStringsArray, ...v: unknown[]) => Promise<number> };

const EXPIRING_DAYS = 7;

// ---------------- Plans ----------------
type PlanRow = { id: string; name: string; price: string; duration_days: number | null; visits: number | null; product_id: string };
const shapePlan = (r: PlanRow) => ({ id: r.id, name: r.name, price: r.price, durationDays: r.duration_days, visits: r.visits, productId: r.product_id });

export async function listPlans(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRaw<PlanRow[]>`
    select pl.public_id::text as id, p.name, p.selling_price::numeric(12,2)::text as price, pl.duration_days, pl.visits, p.public_id::text as product_id
      from membership_plans pl join products p on p.id = pl.product_id where pl.business_id = ${ctx.businessId} and pl.is_active order by p.name asc`;
  return rows.map(shapePlan);
}

const limits = (body: Record<string, unknown>) => {
  const days = body.durationDays === undefined || body.durationDays === null || body.durationDays === "" ? null : Number(body.durationDays);
  const visits = body.visits === undefined || body.visits === null || body.visits === "" ? null : Number(body.visits);
  if (days === null && visits === null) throw new AppError(400, "Set how long the plan lasts in days, how many visits it gives, or both");
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) throw new AppError(400, "Days must be a whole number from 1 to 3650");
  if (visits !== null && (!Number.isInteger(visits) || visits < 1 || visits > 1000)) throw new AppError(400, "Visits must be a whole number from 1 to 1000");
  return { days, visits };
};
const planName = (v: unknown) => {
  const n = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!n) throw new AppError(400, "Give the plan a name, for example \"Monthly gym\" or \"5 massage pack\"");
  if (n.length > 200) throw new AppError(400, "That name is too long");
  return n;
};

export async function createPlan(ctx: Pick<Ctx, "businessId">, body: Record<string, unknown>) {
  const name = planName(body.name);
  const price = parseMoney(body.price as string | number, "Price");
  if (price < 0n) throw new AppError(400, "The price cannot be negative");
  const { days, visits } = limits(body);
  const [taken] = await prisma.$queryRaw<{ n: number }[]>`select count(*)::int as n from products where business_id = ${ctx.businessId} and is_active and lower(name) = lower(${name})`;
  if (taken!.n > 0) throw new AppError(409, "A product or plan with that name already exists");
  const publicId = await prisma.$transaction(async (tx) => {
    const p = await tx.product.create({
      data: { businessId: ctx.businessId, name, costPrice: "0.00", sellingPrice: centsToString(price), stockQuantity: 0, minimumStock: 0, unitOfMeasure: "membership", taxClass: "standard", isActive: true, tracksStock: false },
      select: { id: true },
    });
    const [pl] = await tx.$queryRaw<{ public_id: string }[]>`insert into membership_plans (business_id, product_id, duration_days, visits) values (${ctx.businessId}, ${p.id}, ${days}, ${visits}) returning public_id::text as public_id`;
    return pl!.public_id;
  });
  return (await listPlans(ctx)).find((p) => p.id === publicId)!;
}

/** Changes the price and limits for memberships sold from now on. Memberships already sold keep their own dates. */
export async function updatePlan(ctx: Pick<Ctx, "businessId">, idText: string, body: Record<string, unknown>) {
  const id = requirePublicId(idText, "Invalid plan id");
  const name = planName(body.name);
  const price = parseMoney(body.price as string | number, "Price");
  if (price < 0n) throw new AppError(400, "The price cannot be negative");
  const { days, visits } = limits(body);
  const [pl] = await prisma.$queryRaw<{ id: bigint; product_id: bigint }[]>`select id, product_id from membership_plans where public_id = ${id}::uuid and business_id = ${ctx.businessId} and is_active`;
  if (!pl) throw new AppError(404, "Plan not found");
  const [clash] = await prisma.$queryRaw<{ n: number }[]>`select count(*)::int as n from products where business_id = ${ctx.businessId} and is_active and lower(name) = lower(${name}) and id <> ${pl.product_id}`;
  if (clash!.n > 0) throw new AppError(409, "A product or plan with that name already exists");
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`update products set name = ${name}, selling_price = ${centsToString(price)}::numeric where id = ${pl.product_id}`;
    await tx.$executeRaw`update membership_plans set duration_days = ${days}, visits = ${visits} where id = ${pl.id}`;
  });
  return (await listPlans(ctx)).find((p) => p.id === id)!;
}

export async function archivePlan(ctx: Pick<Ctx, "businessId">, idText: string) {
  const id = requirePublicId(idText, "Invalid plan id");
  const [pl] = await prisma.$queryRaw<{ id: bigint; product_id: bigint }[]>`select id, product_id from membership_plans where public_id = ${id}::uuid and business_id = ${ctx.businessId} and is_active`;
  if (!pl) throw new AppError(404, "Plan not found");
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`update membership_plans set is_active = false where id = ${pl.id}`;
    await tx.$executeRaw`update products set is_active = false where id = ${pl.product_id}`;
  });
  return { deleted: true };
}

// ---------------- Selling a membership at the till ----------------
/** Called inside the sale transaction. Each plan sold to a customer starts a membership; renewing an unexpired plan continues from its end date. */
export async function startMembershipsForSale(tx: Tx, businessId: bigint, saleId: bigint, customerId: bigint | null, lines: { productId: bigint; quantity: bigint }[]) {
  if (lines.length === 0) return;
  const ids = lines.map((l) => l.productId);
  const plans = await tx.$queryRaw<{ id: bigint; product_id: bigint; duration_days: number | null; visits: number | null; name: string }[]>`
    select pl.id, pl.product_id, pl.duration_days, pl.visits, p.name from membership_plans pl join products p on p.id = pl.product_id
     where pl.business_id = ${businessId} and pl.product_id = any(${ids}::bigint[])`;
  if (plans.length === 0) return;
  if (customerId === null) throw new AppError(400, `Choose the customer before selling ${plans[0]!.name}, so the membership is recorded for them`);
  for (const plan of plans) {
    const qtyMilli = lines.filter((l) => l.productId === plan.product_id).reduce((n, l) => n + l.quantity, 0n);
    if (qtyMilli % 1000n !== 0n || qtyMilli < 1000n || qtyMilli > 24_000n) throw new AppError(400, `Sell ${plan.name} in whole numbers, from 1 to 24 at a time`);
    for (let i = 0; i < Number(qtyMilli / 1000n); i++) {
      if (plan.duration_days !== null) {
        // Continue from the end of the latest unexpired membership of the same plan, otherwise start today.
        const [latest] = await tx.$queryRaw<{ start: string }[]>`
          select greatest((now() at time zone 'Africa/Nairobi')::date, coalesce(max(expires_on) + 1, (now() at time zone 'Africa/Nairobi')::date))::text as start from memberships
           where business_id = ${businessId} and customer_id = ${customerId} and plan_id = ${plan.id} and status <> 'cancelled' and expires_on is not null`;
        const start = latest!.start;
        await tx.$executeRaw`insert into memberships (business_id, customer_id, plan_id, sale_id, starts_on, expires_on, visits_left)
          values (${businessId}, ${customerId}, ${plan.id}, ${saleId}, ${start}::date, ${start}::date + ${plan.duration_days - 1}::int, ${plan.visits})`;
      } else {
        await tx.$executeRaw`insert into memberships (business_id, customer_id, plan_id, sale_id, starts_on, expires_on, visits_left)
          values (${businessId}, ${customerId}, ${plan.id}, ${saleId}, (now() at time zone 'Africa/Nairobi')::date, null, ${plan.visits})`;
      }
    }
  }
}

// ---------------- Members ----------------
type MemberRow = {
  id: string; customer_id: string; name: string; phone: string | null; plan: string; starts_on: string; expires_on: string | null; visits_left: number | null; status: string;
  days_left: number | null; last_visit: Date | null; visits_made: number; today: string;
};
function stateOf(r: MemberRow) {
  if (r.status === "cancelled") return "cancelled";
  if (r.status === "frozen") return "frozen";
  if (r.expires_on !== null && r.days_left !== null && r.days_left < 0) return "expired";
  if (r.visits_left !== null && r.visits_left <= 0) return "used_up";
  if (r.days_left !== null && r.days_left <= EXPIRING_DAYS) return "expiring";
  return "active";
}
const shapeMember = (r: MemberRow) => ({
  id: r.id, customerId: r.customer_id, name: r.name, phone: r.phone, plan: r.plan, startsOn: r.starts_on, expiresOn: r.expires_on, visitsLeft: r.visits_left,
  daysLeft: r.days_left, state: stateOf(r), lastVisit: r.last_visit ? r.last_visit.toISOString() : null, visitsMade: r.visits_made,
});
const MEMBERS = `
  select m.public_id::text as id, c.public_id::text as customer_id, c.name, c.phone, p.name as plan, m.starts_on::text, m.expires_on::text, m.visits_left, m.status,
         (m.expires_on - (now() at time zone 'Africa/Nairobi')::date)::int as days_left,
         (select max(k.created_at) from membership_checkins k where k.membership_id = m.id) as last_visit,
         (select count(*)::int from membership_checkins k where k.membership_id = m.id) as visits_made, '' as today
    from memberships m join customers c on c.id = m.customer_id join membership_plans pl on pl.id = m.plan_id join products p on p.id = pl.product_id`;

/** Every membership, newest first, with its state worked out: active, expiring, expired, used up, frozen or cancelled. */
export async function listMembers(ctx: Pick<Ctx, "businessId">, filter: { state?: unknown; q?: unknown }) {
  const rows = await prisma.$queryRawUnsafe<MemberRow[]>(`${MEMBERS} where m.business_id = $1 order by m.created_at desc, m.id desc limit 1500`, ctx.businessId);
  const q = typeof filter.q === "string" ? filter.q.trim().toLowerCase() : "";
  const state = typeof filter.state === "string" ? filter.state : "";
  return rows.map(shapeMember).filter((m) => (!q || m.name.toLowerCase().includes(q) || (m.phone ?? "").replace(/\s/g, "").includes(q.replace(/\s/g, ""))) && (!state || m.state === state)).slice(0, 300);
}

export async function summary(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRawUnsafe<MemberRow[]>(`${MEMBERS} where m.business_id = $1 and m.status <> 'cancelled'`, ctx.businessId);
  const counts = { active: 0, expiring: 0, expired: 0, usedUp: 0, frozen: 0 };
  // A customer with a current membership is not counted as lapsed because an older one expired.
  const current = new Set<string>();
  for (const r of rows) { const s = stateOf(r); if (s === "active" || s === "expiring") current.add(r.customer_id); }
  const seenExpired = new Set<string>();
  for (const r of rows) {
    const s = stateOf(r);
    if (s === "active") counts.active++;
    else if (s === "expiring") counts.expiring++;
    else if (s === "frozen") counts.frozen++;
    else if (s === "used_up" && !current.has(r.customer_id)) counts.usedUp++;
    else if (s === "expired" && !current.has(r.customer_id) && !seenExpired.has(r.customer_id)) { seenExpired.add(r.customer_id); counts.expired++; }
  }
  const [k] = await prisma.$queryRaw<{ today: number; week: number }[]>`
    select count(*) filter (where (created_at at time zone 'Africa/Nairobi')::date = (now() at time zone 'Africa/Nairobi')::date)::int as today,
           count(*) filter (where created_at > now() - interval '7 days')::int as week from membership_checkins where business_id = ${ctx.businessId}`;
  return { ...counts, checkInsToday: k!.today, checkInsWeek: k!.week };
}

// ---------------- Check-in ----------------
const hhmm = (d: Date) => d.toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Nairobi" });

/** Front-desk check-in. Finds the customer's best usable membership, takes a visit off a visit pack, and refuses with the reason when there is none. */
export async function checkIn(ctx: Ctx, body: { customerId?: unknown; membershipId?: unknown }) {
  let rows: MemberRow[];
  if (isPublicId(body.membershipId)) {
    rows = await prisma.$queryRawUnsafe<MemberRow[]>(`${MEMBERS} where m.business_id = $1 and m.public_id = $2::uuid`, ctx.businessId, String(body.membershipId).toLowerCase());
  } else if (isPublicId(body.customerId)) {
    rows = await prisma.$queryRawUnsafe<MemberRow[]>(`${MEMBERS} where m.business_id = $1 and c.public_id = $2::uuid order by m.expires_on asc nulls last, m.id asc`, ctx.businessId, String(body.customerId).toLowerCase());
  } else throw new AppError(400, "Choose the member to check in");
  if (rows.length === 0) throw new AppError(404, "This customer has no membership. Sell them a plan at the till first.");
  const usable = rows.filter((r) => ["active", "expiring"].includes(stateOf(r)));
  const name = rows[0]!.name;
  if (usable.length === 0) {
    const s = stateOf(rows[0]!);
    const why = rows.some((r) => stateOf(r) === "frozen") ? "is frozen" : rows.every((r) => stateOf(r) === "cancelled") ? "was cancelled" : rows.some((r) => stateOf(r) === "used_up") && !rows.some((r) => stateOf(r) === "expired") ? "has no visits left" : s === "expired" || rows.some((r) => stateOf(r) === "expired") ? "has expired" : "is not active";
    throw new AppError(409, `${name}'s membership ${why}. They need to renew.`);
  }
  const m = usable[0]!;
  const [recent] = await prisma.$queryRaw<{ at: Date }[]>`select max(k.created_at) as at from membership_checkins k join memberships x on x.id = k.membership_id where x.public_id = ${m.id}::uuid and k.created_at > now() - interval '10 minutes'`;
  if (recent?.at) throw new AppError(409, `${name} already checked in at ${hhmm(recent.at)}`);
  const left = await prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ id: bigint; customer_id: bigint; visits_left: number | null }[]>`select id, customer_id, visits_left from memberships where public_id = ${m.id}::uuid and business_id = ${ctx.businessId}`;
    if (!row) throw new AppError(404, "Membership not found");
    if (row.visits_left !== null) {
      const n = await tx.$executeRaw`update memberships set visits_left = visits_left - 1 where id = ${row.id} and visits_left > 0`;
      if (!n) throw new AppError(409, `${name} has no visits left. They need to renew.`);
    }
    await tx.$executeRaw`insert into membership_checkins (business_id, membership_id, customer_id, created_by) values (${ctx.businessId}, ${row.id}, ${row.customer_id}, ${ctx.userId})`;
    return row.visits_left === null ? null : row.visits_left - 1;
  });
  return { name, plan: m.plan, expiresOn: m.expires_on, daysLeft: m.days_left, visitsLeft: left, state: stateOf(m) };
}

export async function todaysCheckIns(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRaw<{ name: string; plan: string; at: Date }[]>`
    select c.name, p.name as plan, k.created_at as at from membership_checkins k join customers c on c.id = k.customer_id join memberships m on m.id = k.membership_id
      join membership_plans pl on pl.id = m.plan_id join products p on p.id = pl.product_id
     where k.business_id = ${ctx.businessId} and (k.created_at at time zone 'Africa/Nairobi')::date = (now() at time zone 'Africa/Nairobi')::date order by k.created_at desc limit 200`;
  return rows.map((r) => ({ name: r.name, plan: r.plan, at: r.at.toISOString() }));
}

// ---------------- Managing a membership ----------------
async function load(ctx: Pick<Ctx, "businessId">, idText: string) {
  const id = requirePublicId(idText, "Invalid membership id");
  const [m] = await prisma.$queryRaw<{ id: bigint; status: string; expires_on: string | null; frozen_on: string | null; visits_left: number | null }[]>`
    select id, status, expires_on::text, frozen_on::text, visits_left from memberships where public_id = ${id}::uuid and business_id = ${ctx.businessId}`;
  if (!m) throw new AppError(404, "Membership not found");
  return { id, row: m };
}
const one = async (ctx: Pick<Ctx, "businessId">, id: string) => shapeMember((await prisma.$queryRawUnsafe<MemberRow[]>(`${MEMBERS} where m.business_id = $1 and m.public_id = $2::uuid`, ctx.businessId, id))[0]!);

export async function freeze(ctx: Pick<Ctx, "businessId">, idText: string) {
  const { id, row } = await load(ctx, idText);
  if (row.status !== "active") throw new AppError(409, "Only an active membership can be frozen");
  if (row.expires_on === null) throw new AppError(409, "A visit pack has no end date, so it does not need freezing");
  await prisma.$executeRaw`update memberships set status = 'frozen', frozen_on = (now() at time zone 'Africa/Nairobi')::date where id = ${row.id}`;
  return one(ctx, id);
}

/** Unfreezing pushes the end date out by the days it was frozen. */
export async function unfreeze(ctx: Pick<Ctx, "businessId">, idText: string) {
  const { id, row } = await load(ctx, idText);
  if (row.status !== "frozen") throw new AppError(409, "This membership is not frozen");
  await prisma.$executeRaw`update memberships set status = 'active', expires_on = expires_on + greatest(0, (now() at time zone 'Africa/Nairobi')::date - frozen_on), frozen_on = null where id = ${row.id}`;
  return one(ctx, id);
}

export async function cancel(ctx: Pick<Ctx, "businessId">, idText: string) {
  const { id, row } = await load(ctx, idText);
  if (row.status === "cancelled") throw new AppError(409, "Already cancelled");
  await prisma.$executeRaw`update memberships set status = 'cancelled', frozen_on = null where id = ${row.id}`;
  return one(ctx, id);
}

/** Adds days or visits, for a goodwill extension or a correction. */
export async function adjust(ctx: Pick<Ctx, "businessId">, idText: string, body: { addDays?: unknown; addVisits?: unknown }) {
  const { id, row } = await load(ctx, idText);
  const days = Number(body.addDays ?? 0), visits = Number(body.addVisits ?? 0);
  if (!Number.isInteger(days) || !Number.isInteger(visits) || (days === 0 && visits === 0)) throw new AppError(400, "Enter the days or visits to add");
  if (Math.abs(days) > 3650 || Math.abs(visits) > 1000) throw new AppError(400, "That is too many");
  if (row.status === "cancelled") throw new AppError(409, "A cancelled membership cannot be changed");
  if (days !== 0 && row.expires_on === null) throw new AppError(409, "This visit pack has no end date to move");
  if (visits !== 0 && row.visits_left === null) throw new AppError(409, "This plan is not counted in visits");
  const n = await prisma.$executeRaw`update memberships set expires_on = case when ${days}::int <> 0 then expires_on + ${days}::int else expires_on end,
      visits_left = case when ${visits}::int <> 0 then visits_left + ${visits}::int else visits_left end where id = ${row.id} and (visits_left is null or visits_left + ${visits}::int >= 0)`;
  if (!n) throw new AppError(409, "That would take the visits below zero");
  return one(ctx, id);
}

/** Voiding a sale cancels the memberships that sale created. */
export async function cancelForSale(tx: Tx, businessId: bigint, saleId: bigint) {
  await tx.$executeRaw`update memberships set status = 'cancelled', frozen_on = null where sale_id = ${saleId} and business_id = ${businessId} and status <> 'cancelled'`;
}
