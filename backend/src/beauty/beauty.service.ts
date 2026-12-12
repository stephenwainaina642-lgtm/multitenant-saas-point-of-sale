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
const percent = (v: unknown, what: string, fallback: number): string => {
  if (v === undefined || v === null || v === "") return fallback.toFixed(2);
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new AppError(400, `${what} must be between 0 and 100`);
  return n.toFixed(2);
};
const minutes = (v: unknown, fallback = 30): number => {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 5 || n > 600) throw new AppError(400, "Duration must be a whole number of minutes between 5 and 600");
  return n;
};
const dayOk = (v: unknown, fallback: string) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback);

// ---------------------------------------------------------------- stylists
type StylistRow = { public_id: string; name: string; phone: string | null; service_commission_percent: string; product_commission_percent: string };
const stylistOut = (r: StylistRow) => ({ id: r.public_id, name: r.name, phone: r.phone, serviceCommissionPercent: Number(r.service_commission_percent), productCommissionPercent: Number(r.product_commission_percent) });

export async function listStylists(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRaw<StylistRow[]>`select public_id::text, name, phone, service_commission_percent::text, product_commission_percent::text from stylists where business_id = ${ctx.businessId} and is_active order by lower(name)`;
  return rows.map(stylistOut);
}

export async function saveStylist(ctx: Pick<Ctx, "businessId">, body: Record<string, unknown>, idText?: string) {
  const name = clean(body.name, 120, "Name", true)!;
  const svc = percent(body.serviceCommissionPercent, "Service commission", 40);
  const prod = percent(body.productCommissionPercent, "Product commission", 10);
  const phone = clean(body.phone, 40, "Phone");
  try {
    if (idText) {
      const id = requirePublicId(idText, "Invalid stylist id");
      const n = await prisma.$executeRaw`update stylists set name = ${name}, phone = ${phone}, service_commission_percent = ${svc}::numeric, product_commission_percent = ${prod}::numeric where public_id = ${id}::uuid and business_id = ${ctx.businessId} and is_active`;
      if (!n) throw new AppError(404, "Stylist not found");
      return (await listStylists(ctx)).find((s) => s.id === id)!;
    }
    const [r] = await prisma.$queryRaw<{ public_id: string }[]>`insert into stylists (business_id, name, phone, service_commission_percent, product_commission_percent) values (${ctx.businessId}, ${name}, ${phone}, ${svc}::numeric, ${prod}::numeric) returning public_id::text`;
    return (await listStylists(ctx)).find((s) => s.id === r!.public_id)!;
  } catch (e) {
    if (String((e as Error).message).includes("stylists_name_unique")) throw new AppError(409, "A stylist with that name already exists");
    throw e;
  }
}

export async function archiveStylist(ctx: Pick<Ctx, "businessId">, idText: string) {
  const id = requirePublicId(idText, "Invalid stylist id");
  const n = await prisma.$executeRaw`update stylists set is_active = false where public_id = ${id}::uuid and business_id = ${ctx.businessId} and is_active`;
  if (!n) throw new AppError(404, "Stylist not found");
  return { archived: true };
}

/** Inside the sale transaction: the stylist must belong to this business and still be active. Returns the internal id and the tip in cents. */
export async function checkStylistForSale(tx: Q, businessId: bigint, stylistPublicId: string, tip: unknown): Promise<{ id: bigint; tip: string }> {
  const id = requirePublicId(stylistPublicId, "Invalid stylist");
  const [s] = await tx.$queryRaw<{ id: bigint }[]>`select id from stylists where public_id = ${id}::uuid and business_id = ${businessId} and is_active`;
  if (!s) throw new AppError(404, "Stylist not found");
  let tipCents = 0n;
  if (tip !== undefined && tip !== null && tip !== "") {
    tipCents = parseMoney(tip as string | number, "Tip");
    if (tipCents < 0n) throw new AppError(400, "A tip cannot be negative");
  }
  return { id: s.id, tip: centsToString(tipCents) };
}

// ---------------------------------------------------------------- services
type ServiceRow = { public_id: string; name: string; selling_price: string; duration_minutes: number; category: string | null };
const serviceOut = (r: ServiceRow) => ({ id: r.public_id, name: r.name, price: r.selling_price, durationMinutes: r.duration_minutes, category: r.category });

export async function serviceIds(businessId: bigint): Promise<Set<bigint>> {
  const rows = await prisma.$queryRaw<{ product_id: bigint }[]>`select product_id from beauty_services where business_id = ${businessId}`;
  return new Set(rows.map((r) => r.product_id));
}

export async function listServices(ctx: Pick<Ctx, "businessId">) {
  const rows = await prisma.$queryRaw<ServiceRow[]>`
    select p.public_id::text, p.name, p.selling_price::text, b.duration_minutes, c.name as category
      from beauty_services b join products p on p.id = b.product_id left join categories c on c.id = p.category_id
     where b.business_id = ${ctx.businessId} and p.is_active order by lower(c.name) nulls last, lower(p.name)`;
  return rows.map(serviceOut);
}

export async function createService(ctx: Pick<Ctx, "businessId">, body: Record<string, unknown>) {
  const name = clean(body.name, 200, "Service name", true)!;
  const price = parseMoney(body.price as string | number, "Price");
  if (price < 0n) throw new AppError(400, "The price cannot be negative");
  const duration = minutes(body.durationMinutes);
  const category = clean(body.category, 100, "Category");
  const [taken] = await prisma.$queryRaw<{ n: number }[]>`select count(*)::int as n from products where business_id = ${ctx.businessId} and is_active and lower(name) = lower(${name})`;
  if (taken!.n > 0) throw new AppError(409, "A product or service with that name already exists");
  try {
    const publicId = await prisma.$transaction(async (tx) => {
      let categoryId: bigint | null = null;
      if (category) {
        const found = await tx.category.findFirst({ where: { businessId: ctx.businessId, name: { equals: category, mode: "insensitive" } }, select: { id: true } });
        categoryId = found ? found.id : (await tx.category.create({ data: { businessId: ctx.businessId, name: category } })).id;
      }
      const p = await tx.product.create({
        data: { businessId: ctx.businessId, name, costPrice: "0.00", sellingPrice: centsToString(price), stockQuantity: 0, minimumStock: 0, unitOfMeasure: "service", taxClass: "standard", categoryId, isActive: true, tracksStock: false },
        select: { id: true, publicId: true },
      });
      await tx.$executeRaw`insert into beauty_services (product_id, business_id, duration_minutes) values (${p.id}, ${ctx.businessId}, ${duration})`;
      return p.publicId;
    });
    return (await listServices(ctx)).find((s) => s.id === publicId)!;
  } catch (e) {
    if (String((e as Error).message).includes("Unique constraint") || (e as { code?: string }).code === "P2002") throw new AppError(409, "A product or service with that name already exists");
    throw e;
  }
}

export async function updateService(ctx: Pick<Ctx, "businessId">, idText: string, body: Record<string, unknown>) {
  const id = requirePublicId(idText, "Invalid service id");
  const name = clean(body.name, 200, "Service name", true)!;
  const price = parseMoney(body.price as string | number, "Price");
  if (price < 0n) throw new AppError(400, "The price cannot be negative");
  const duration = minutes(body.durationMinutes);
  const n = await prisma.$executeRaw`
    with p as (update products set name = ${name}, selling_price = ${centsToString(price)}::numeric where public_id = ${id}::uuid and business_id = ${ctx.businessId} and id in (select product_id from beauty_services) returning id)
    update beauty_services set duration_minutes = ${duration} where product_id in (select id from p)`;
  if (!n) throw new AppError(404, "Service not found");
  return (await listServices(ctx)).find((s) => s.id === id)!;
}

/** Turns existing products (for example imported ones) into services. They stop counting stock. */
export async function markServices(ctx: Pick<Ctx, "businessId">, body: { productIds?: unknown; durationMinutes?: unknown }) {
  const ids = Array.isArray(body.productIds) ? body.productIds.map((x) => requirePublicId(String(x), "Invalid product id")) : [];
  if (!ids.length || ids.length > 200) throw new AppError(400, "Choose between 1 and 200 products");
  const duration = minutes(body.durationMinutes);
  const n = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`update products set tracks_stock = false where business_id = ${ctx.businessId} and public_id = any(${ids}::uuid[])`;
    return tx.$executeRaw`insert into beauty_services (product_id, business_id, duration_minutes) select id, business_id, ${duration} from products where business_id = ${ctx.businessId} and public_id = any(${ids}::uuid[]) on conflict (product_id) do nothing`;
  });
  return { marked: n };
}

export async function removeService(ctx: Pick<Ctx, "businessId">, idText: string) {
  const id = requirePublicId(idText, "Invalid service id");
  const n = await prisma.$executeRaw`update products set is_active = false where public_id = ${id}::uuid and business_id = ${ctx.businessId} and id in (select product_id from beauty_services)`;
  if (!n) throw new AppError(404, "Service not found");
  return { removed: true };
}

// ---------------------------------------------------------------- commission
export async function commissionReport(ctx: Pick<Ctx, "businessId">, from?: string, to?: string) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });
  const f = dayOk(from, today), t = dayOk(to, today);
  const rows = await prisma.$queryRaw<{ public_id: string; name: string; service_pct: string; product_pct: string; clients: number; services: string; products: string; tips: string }[]>`
    with lines as (
      select ss.stylist_id, sa.id as sale_id, ss.tip,
             sum(si.total) filter (where bs.product_id is not null) as svc,
             sum(si.total) filter (where bs.product_id is null) as prod
        from sale_stylists ss join sales sa on sa.id = ss.sale_id
        join sale_items si on si.sale_id = sa.id
        left join beauty_services bs on bs.product_id = si.product_id
       where ss.business_id = ${ctx.businessId} and sa.status = 'completed'
         and (sa.sale_date at time zone 'Africa/Nairobi')::date between ${f}::date and ${t}::date
       group by ss.stylist_id, sa.id, ss.tip)
    select st.public_id::text, st.name, st.service_commission_percent::text as service_pct, st.product_commission_percent::text as product_pct,
           count(l.sale_id)::int as clients, coalesce(sum(l.svc), 0)::numeric(14,2)::text as services, coalesce(sum(l.prod), 0)::numeric(14,2)::text as products, coalesce(sum(l.tip), 0)::numeric(14,2)::text as tips
      from stylists st left join lines l on l.stylist_id = st.id
     where st.business_id = ${ctx.businessId} and (st.is_active or l.sale_id is not null)
     group by st.id order by lower(st.name)`;
  const out = rows.map((r) => {
    const svc = Number(r.services), prod = Number(r.products);
    const commission = svc * (Number(r.service_pct) / 100) + prod * (Number(r.product_pct) / 100);
    return { id: r.public_id, name: r.name, serviceCommissionPercent: Number(r.service_pct), productCommissionPercent: Number(r.product_pct), clients: r.clients, services: r.services, products: r.products, commission: commission.toFixed(2), tips: r.tips, payable: (commission + Number(r.tips)).toFixed(2) };
  });
  return { from: f, to: t, stylists: out };
}

// ---------------------------------------------------------------- appointments
type ApptRow = { public_id: string; client_name: string; client_phone: string | null; starts_at: Date; duration_minutes: number; status: string; notes: string | null; stylist_id: string | null; stylist_name: string | null; service_id: string | null; service_name: string | null; customer_id: string | null };
const apptOut = (r: ApptRow) => ({ id: r.public_id, clientName: r.client_name, clientPhone: r.client_phone, startsAt: r.starts_at, durationMinutes: r.duration_minutes, status: r.status, notes: r.notes, stylistId: r.stylist_id, stylistName: r.stylist_name, serviceId: r.service_id, serviceName: r.service_name, customerId: r.customer_id });

const apptSelect = (businessId: bigint, day: string | null, one: string | null) => prisma.$queryRaw<ApptRow[]>`
  select a.public_id::text, a.client_name, a.client_phone, a.starts_at, a.duration_minutes, a.status, a.notes,
         st.public_id::text as stylist_id, st.name as stylist_name, sv.public_id::text as service_id, sv.name as service_name, cu.public_id::text as customer_id
    from appointments a left join stylists st on st.id = a.stylist_id left join products sv on sv.id = a.service_id left join customers cu on cu.id = a.customer_id
   where a.business_id = ${businessId}
     and (${one}::uuid is null or a.public_id = ${one}::uuid)
     and (${day}::date is null or (a.starts_at at time zone 'Africa/Nairobi')::date = ${day}::date)
   order by a.starts_at, a.id limit 300`;

export async function listAppointments(ctx: Pick<Ctx, "businessId">, day?: string) {
  const d = dayOk(day, new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" }));
  return (await apptSelect(ctx.businessId, d, null)).map(apptOut);
}

async function resolve(ctx: Pick<Ctx, "businessId">, body: Record<string, unknown>) {
  let stylistId: bigint | null = null, serviceId: bigint | null = null, customerId: bigint | null = null;
  if (body.stylistId) {
    const [s] = await prisma.$queryRaw<{ id: bigint }[]>`select id from stylists where public_id = ${requirePublicId(String(body.stylistId), "Invalid stylist")}::uuid and business_id = ${ctx.businessId} and is_active`;
    if (!s) throw new AppError(404, "Stylist not found");
    stylistId = s.id;
  }
  let duration = body.durationMinutes;
  if (body.serviceId) {
    const [s] = await prisma.$queryRaw<{ id: bigint; duration_minutes: number }[]>`select p.id, b.duration_minutes from products p join beauty_services b on b.product_id = p.id where p.public_id = ${requirePublicId(String(body.serviceId), "Invalid service")}::uuid and p.business_id = ${ctx.businessId}`;
    if (!s) throw new AppError(404, "Service not found");
    serviceId = s.id;
    if (duration === undefined || duration === "") duration = s.duration_minutes;
  }
  if (body.customerId) {
    const [c] = await prisma.$queryRaw<{ id: bigint }[]>`select id from customers where public_id = ${requirePublicId(String(body.customerId), "Invalid customer")}::uuid and business_id = ${ctx.businessId}`;
    if (!c) throw new AppError(404, "Customer not found");
    customerId = c.id;
  }
  return { stylistId, serviceId, customerId, duration: minutes(duration) };
}

function startOf(v: unknown): Date {
  const d = typeof v === "string" ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) throw new AppError(400, "Choose a valid date and time");
  return d;
}

async function assertFree(businessId: bigint, stylistId: bigint | null, start: Date, duration: number, ignoreId: string | null) {
  if (stylistId === null) return;
  const end = new Date(start.getTime() + duration * 60_000);
  const [clash] = await prisma.$queryRaw<{ client_name: string; starts_at: Date }[]>`
    select client_name, starts_at from appointments
     where business_id = ${businessId} and stylist_id = ${stylistId} and status in ('booked', 'arrived')
       and starts_at < ${end} and starts_at + (duration_minutes * interval '1 minute') > ${start}
       and (${ignoreId}::uuid is null or public_id <> ${ignoreId}::uuid) limit 1`;
  if (clash) {
    const when = clash.starts_at.toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Nairobi" });
    throw new AppError(409, `That stylist already has ${clash.client_name} at ${when}`);
  }
}

export async function createAppointment(ctx: Ctx, body: Record<string, unknown>) {
  const start = startOf(body.startsAt);
  const r = await resolve(ctx, body);
  await assertFree(ctx.businessId, r.stylistId, start, r.duration, null);
  const [row] = await prisma.$queryRaw<{ public_id: string }[]>`
    insert into appointments (business_id, customer_id, client_name, client_phone, stylist_id, service_id, starts_at, duration_minutes, notes, created_by)
    values (${ctx.businessId}, ${r.customerId}, ${clean(body.clientName, 120, "Client name", true)}, ${clean(body.clientPhone, 40, "Phone")}, ${r.stylistId}, ${r.serviceId}, ${start}, ${r.duration}, ${clean(body.notes, 300, "Notes")}, ${ctx.userId})
    returning public_id::text`;
  return apptOut((await apptSelect(ctx.businessId, null, row!.public_id))[0]!);
}

export async function updateAppointment(ctx: Pick<Ctx, "businessId">, idText: string, body: Record<string, unknown>) {
  const id = requirePublicId(idText, "Invalid appointment id");
  const [cur] = await prisma.$queryRaw<{ stylist_id: bigint | null; starts_at: Date; duration_minutes: number; status: string }[]>`select stylist_id, starts_at, duration_minutes, status from appointments where public_id = ${id}::uuid and business_id = ${ctx.businessId}`;
  if (!cur) throw new AppError(404, "Appointment not found");
  if (body.status !== undefined) {
    const status = String(body.status);
    if (!["booked", "arrived", "done", "no_show", "cancelled"].includes(status)) throw new AppError(400, "Unknown status");
    if (["done", "no_show", "cancelled"].includes(cur.status) && status === "booked") throw new AppError(400, "Make a new booking instead");
    await prisma.$executeRaw`update appointments set status = ${status} where public_id = ${id}::uuid and business_id = ${ctx.businessId}`;
  }
  if (body.startsAt !== undefined || body.stylistId !== undefined || body.durationMinutes !== undefined) {
    const start = body.startsAt !== undefined ? startOf(body.startsAt) : cur.starts_at;
    const r = await resolve(ctx, { stylistId: body.stylistId, durationMinutes: body.durationMinutes ?? cur.duration_minutes });
    const stylistId = body.stylistId !== undefined ? r.stylistId : cur.stylist_id;
    await assertFree(ctx.businessId, stylistId, start, r.duration, id);
    await prisma.$executeRaw`update appointments set starts_at = ${start}, stylist_id = ${stylistId}, duration_minutes = ${r.duration} where public_id = ${id}::uuid and business_id = ${ctx.businessId}`;
  }
  if (body.notes !== undefined) await prisma.$executeRaw`update appointments set notes = ${clean(body.notes, 300, "Notes")} where public_id = ${id}::uuid and business_id = ${ctx.businessId}`;
  return apptOut((await apptSelect(ctx.businessId, null, id))[0]!);
}

// ---------------------------------------------------------------- clients
async function customerOf(businessId: bigint, idText: string) {
  const id = requirePublicId(idText, "Invalid customer id");
  const [c] = await prisma.$queryRaw<{ id: bigint; name: string; phone: string | null }[]>`select id, name, phone from customers where public_id = ${id}::uuid and business_id = ${businessId}`;
  if (!c) throw new AppError(404, "Customer not found");
  return c;
}

export async function getProfile(ctx: Pick<Ctx, "businessId">, idText: string) {
  const c = await customerOf(ctx.businessId, idText);
  const [p] = await prisma.$queryRaw<{ allergy_note: string | null; preferences: string | null; birthday: string | null }[]>`select allergy_note, preferences, to_char(birthday, 'YYYY-MM-DD') as birthday from client_profiles where customer_id = ${c.id}`;
  const [v] = await prisma.$queryRaw<{ visits: number; spent: string; last: Date | null }[]>`select count(*)::int as visits, coalesce(sum(total), 0)::numeric(14,2)::text as spent, max(sale_date) as last from sales where business_id = ${ctx.businessId} and customer_id = ${c.id} and status = 'completed'`;
  return { name: c.name, phone: c.phone, allergyNote: p?.allergy_note ?? null, preferences: p?.preferences ?? null, birthday: p?.birthday ?? null, visits: v!.visits, spent: v!.spent, lastVisit: v!.last };
}

export async function saveProfile(ctx: Pick<Ctx, "businessId">, idText: string, body: Record<string, unknown>) {
  const c = await customerOf(ctx.businessId, idText);
  const birthday = typeof body.birthday === "string" && body.birthday ? body.birthday : null;
  if (birthday && !/^\d{4}-\d{2}-\d{2}$/.test(birthday)) throw new AppError(400, "Birthday must be a date");
  await prisma.$executeRaw`
    insert into client_profiles (customer_id, business_id, allergy_note, preferences, birthday)
    values (${c.id}, ${ctx.businessId}, ${clean(body.allergyNote, 300, "Allergy note")}, ${clean(body.preferences, 500, "Preferences")}, ${birthday}::date)
    on conflict (customer_id) do update set allergy_note = excluded.allergy_note, preferences = excluded.preferences, birthday = excluded.birthday`;
  return getProfile(ctx, idText);
}

export async function clientsOverview(ctx: Pick<Ctx, "businessId">, daysText?: string) {
  const days = Math.min(365, Math.max(7, Number.parseInt(daysText ?? "60", 10) || 60));
  const lapsed = await prisma.$queryRaw<{ public_id: string; name: string; phone: string | null; last: Date; visits: number }[]>`
    select c.public_id::text, c.name, c.phone, max(sa.sale_date) as last, count(*)::int as visits
      from customers c join sales sa on sa.customer_id = c.id and sa.status = 'completed'
     where c.business_id = ${ctx.businessId}
     group by c.id having max(sa.sale_date) < now() - (${days} * interval '1 day')
     order by max(sa.sale_date) desc limit 100`;
  const birthdays = await prisma.$queryRaw<{ public_id: string; name: string; phone: string | null; birthday: string; in_days: number }[]>`
    select c.public_id::text, c.name, c.phone, to_char(p.birthday, 'DD Mon') as birthday,
           (case when make_date(extract(year from now())::int, extract(month from p.birthday)::int, least(extract(day from p.birthday)::int, 28)) >= (now() at time zone 'Africa/Nairobi')::date
                 then make_date(extract(year from now())::int, extract(month from p.birthday)::int, least(extract(day from p.birthday)::int, 28))
                 else make_date(extract(year from now())::int + 1, extract(month from p.birthday)::int, least(extract(day from p.birthday)::int, 28)) end - (now() at time zone 'Africa/Nairobi')::date)::int as in_days
      from client_profiles p join customers c on c.id = p.customer_id
     where p.business_id = ${ctx.businessId} and p.birthday is not null
     order by in_days limit 20`;
  return {
    days,
    lapsed: lapsed.map((r) => ({ id: r.public_id, name: r.name, phone: r.phone, lastVisit: r.last, visits: r.visits })),
    birthdays: birthdays.filter((b) => b.in_days <= 30).map((b) => ({ id: b.public_id, name: b.name, phone: b.phone, birthday: b.birthday, inDays: b.in_days })),
  };
}
