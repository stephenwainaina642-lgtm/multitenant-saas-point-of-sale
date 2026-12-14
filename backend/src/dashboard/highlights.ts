import prisma from "../lib/prisma.js";
import { ageing } from "../credit/credit.service.js";
import { expiringSoon } from "../expiry/expiry.service.js";
import { summary as membershipSummary } from "../memberships/memberships.service.js";

/** One card on the dashboard. `page` is the menu screen it opens. */
export type Tile = {
  id: string;
  module: string;
  label: string;
  value: number | string;
  format: "number" | "money" | "text";
  note?: string;
  tone: "ok" | "warn" | "bad" | "info";
  page: string;
};

type Scope = { businessId: bigint; branchId: bigint | null; userId: bigint };
type Builder = { module: string; anyOf: string[]; build: (s: Scope) => Promise<Tile[]> };

const TODAY = `(now() at time zone 'Africa/Nairobi')::date`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const num = (v: unknown) => Number(v ?? 0);
const one = async <T,>(q: Promise<T[]>) => (await q)[0]!;

const BUILDERS: Builder[] = [
  {
    module: "supermarket", anyOf: ["inventory.view"],
    async build(s) {
      const e = await expiringSoon({ businessId: s.businessId, branchId: s.branchId ?? 0n, userId: s.userId }, 14);
      return [
        { id: "sm-expired", module: "supermarket", label: "Expired stock", value: e.totals.expired, format: "number", tone: e.totals.expired > 0 ? "bad" : "ok", page: "Expiry", note: e.totals.expired > 0 ? `${plural(e.totals.expired, "delivery", "deliveries")} to write off` : "Nothing expired on the shelf" },
        { id: "sm-soon", module: "supermarket", label: "Expiring in 14 days", value: e.totals.soon, format: "number", tone: e.totals.soon > 0 ? "warn" : "ok", page: "Expiry", note: e.totals.soon > 0 ? "Sell or discount these first" : "Nothing close to its date" },
      ];
    },
  },
  {
    module: "supermarket", anyOf: ["products.view"],
    async build(s) {
      const r = await one(prisma.$queryRawUnsafe<{ n: number }[]>(`select count(*)::int as n from promotions where business_id = $1 and is_active and (starts_on is null or starts_on <= ${TODAY}) and (ends_on is null or ends_on >= ${TODAY})`, s.businessId));
      return [{ id: "sm-offers", module: "supermarket", label: "Offers running now", value: r.n, format: "number", tone: "info", page: "Offers", note: r.n ? "Applied at the till automatically" : "No offers on today" }];
    },
  },
  {
    module: "credit", anyOf: ["customers.view"],
    async build(s) {
      const a = await ageing({ businessId: s.businessId });
      const late = a.customers.filter((c) => Number(c.overdue) > 0).length;
      return [{ id: "cr-overdue", module: "credit", label: "Overdue customer debt", value: Number(a.totals.overdue), format: "money", tone: Number(a.totals.overdue) > 0 ? "bad" : "ok", page: "Credit control", note: late ? `${plural(late, "customer")} past their terms` : "Nobody is past their terms" }];
    },
  },
  {
    module: "layby", anyOf: ["sales.create"],
    async build(s) {
      const r = await one(prisma.$queryRawUnsafe<{ n: number; due: string; late: number }[]>(
        `select count(*)::int as n, coalesce(sum(balance_due), 0)::text as due, count(*) filter (where layby_due_date < ${TODAY})::int as late from sales where business_id = $1 and layby_status = 'open'`, s.businessId));
      return [{ id: "lb-open", module: "layby", label: "Open lay-bys", value: r.n, format: "number", tone: r.late > 0 ? "warn" : "info", page: "Lay-by", note: r.n ? `${new Intl.NumberFormat("en-KE").format(Math.round(num(r.due)))} still to collect${r.late ? `, ${r.late} overdue` : ""}` : "None waiting" }];
    },
  },
  {
    module: "tables", anyOf: ["sales.create"],
    async build(s) {
      const r = await one(prisma.$queryRaw<{ n: number }[]>`select count(*)::int as n from table_orders where business_id = ${s.businessId} and status = 'open'`);
      // A table whose name says takeaway (Takeaway, Takeaway 2, Take away) marks its bills as packed to go.
      const t = await one(prisma.$queryRawUnsafe<{ n: number; total: number }[]>(`select count(*)::int as n, coalesce(sum(total), 0)::float as total from sales where business_id = $1 and status = 'completed' and (sale_date at time zone 'Africa/Nairobi')::date = ${TODAY} and notes ~* 'take[- ]?away'`, s.businessId));
      return [
        { id: "tb-open", module: "tables", label: "Open orders", value: r.n, format: "number", tone: "info", page: "Tables & Orders", note: r.n ? "Tables still to be billed" : "No open tables" },
        { id: "tb-takeaway", module: "tables", label: "Takeaway today", value: t.total, format: "money", tone: "info", page: "Sales", note: t.n === 0 ? "No takeaway orders yet" : `${plural(t.n, "order")} packed to go` },
      ];
    },
  },
  {
    module: "rooms", anyOf: ["hotel.stays"],
    async build(s) {
      const r = await one(prisma.$queryRaw<{ n: number }[]>`select count(*)::int as n from hotel_stays where business_id = ${s.businessId} and status = 'in_house'`);
      return [{ id: "rm-inhouse", module: "rooms", label: "Guests in house", value: r.n, format: "number", tone: "info", page: "Rooms", note: r.n ? "Check-out settles the room bill" : "No guests checked in" }];
    },
  },
  {
    module: "liquor", anyOf: ["products.view"],
    async build(s) {
      const [lic] = await prisma.$queryRawUnsafe<{ d: number | null }[]>(`select (licence_expiry - ${TODAY})::int as d from liquor_settings where business_id = $1`, s.businessId);
      const d = lic?.d ?? null;
      const tiles: Tile[] = [{
        id: "lq-licence", module: "liquor", label: "Liquor licence", page: "Wines & spirits", format: "text",
        value: d === null ? "Not set" : d < 0 ? "Expired" : plural(d, "day") + " left",
        tone: d === null ? "info" : d < 0 ? "bad" : d <= 30 ? "warn" : "ok",
        note: d === null ? "Add the number and expiry date" : d < 0 ? "Renew before selling" : d <= 30 ? "Renew soon" : "In date",
      }];
      const e = await one(prisma.$queryRaw<{ n: number; stock: number; held: string }[]>`select count(*)::int as n, coalesce(sum(stock_on_hand), 0)::int as stock, coalesce(sum(stock_on_hand * deposit_amount), 0)::text as held from empty_types where business_id = ${s.businessId} and is_active`);
      if (e.n > 0) tiles.push({ id: "lq-empties", module: "liquor", label: "Empties in stock", value: e.stock, format: "number", tone: "info", page: "Wines & spirits", note: `Worth KSh ${new Intl.NumberFormat("en-KE").format(Math.round(num(e.held)))} in deposits` });
      return tiles;
    },
  },
  {
    module: "hardware", anyOf: ["customers.view"],
    async build(s) {
      const d = await one(prisma.$queryRaw<{ n: number }[]>`select count(*)::int as n from delivery_notes where business_id = ${s.businessId} and status = 'pending'`);
      const o = await one(prisma.$queryRaw<{ owed: string }[]>`select coalesce(sum(s.balance_due), 0)::text as owed from sale_sites ss join sales s on s.id = ss.sale_id where ss.business_id = ${s.businessId} and s.status = 'completed' and s.balance_due > 0`);
      return [
        { id: "hw-deliveries", module: "hardware", label: "Deliveries to make", value: d.n, format: "number", tone: d.n > 0 ? "warn" : "ok", page: "Hardware", note: d.n ? "Delivery notes not yet marked delivered" : "All delivered" },
        { id: "hw-sites", module: "hardware", label: "Owed on building sites", value: num(o.owed), format: "money", tone: num(o.owed) > 0 ? "info" : "ok", page: "Hardware", note: "Unpaid balances on site sales" },
      ];
    },
  },
  {
    module: "beauty", anyOf: ["customers.view"],
    async build(s) {
      const r = await one(prisma.$queryRawUnsafe<{ open: number; done: number }[]>(
        `select count(*) filter (where status in ('booked', 'arrived'))::int as open, count(*) filter (where status = 'done')::int as done from appointments where business_id = $1 and (starts_at at time zone 'Africa/Nairobi')::date = ${TODAY}`, s.businessId));
      return [{ id: "bt-today", module: "beauty", label: "Appointments today", value: r.open, format: "number", tone: "info", page: "Beauty", note: r.open || r.done ? `${r.done} done so far` : "None booked today" }];
    },
  },
  {
    module: "memberships", anyOf: ["customers.view"],
    async build(s) {
      const m = await membershipSummary({ businessId: s.businessId });
      return [
        { id: "mb-active", module: "memberships", label: "Active members", value: m.active + m.expiring, format: "number", tone: "ok", page: "Memberships", note: m.frozen ? `${m.frozen} frozen` : "Paid up and in date" },
        { id: "mb-expiring", module: "memberships", label: "Ending in 7 days", value: m.expiring, format: "number", tone: m.expiring > 0 ? "warn" : "ok", page: "Memberships", note: m.expiring ? "Send a WhatsApp renewal" : "Nobody due to renew" },
        { id: "mb-checkins", module: "memberships", label: "Checked in today", value: m.checkInsToday, format: "number", tone: "info", page: "Memberships", note: `${m.checkInsWeek} in the last 7 days` },
      ];
    },
  },
  {
    module: "shifts", anyOf: ["shifts.use", "shifts.view_all"],
    async build(s) {
      const r = await one(prisma.$queryRaw<{ n: number }[]>`select count(*)::int as n from register_shifts where business_id = ${s.businessId} and status = 'open'`);
      return [{ id: "sh-open", module: "shifts", label: "Tills open now", value: r.n, format: "number", tone: "info", page: "Shifts", note: r.n ? "Cash up when the shift ends" : "No shift is open" }];
    },
  },
  {
    module: "mpesa", anyOf: ["payments.view"],
    async build(s) {
      const r = await one(prisma.$queryRawUnsafe<{ cents: string; n: number }[]>(`select coalesce(sum(amount_cents), 0)::text as cents, count(*)::int as n from mpesa_c2b_payments where business_id = $1 and (trans_time at time zone 'Africa/Nairobi')::date = ${TODAY}`, s.businessId));
      return [{ id: "mp-today", module: "mpesa", label: "M-PESA received today", value: num(r.cents) / 100, format: "money", tone: "info", page: "M-PESA Statement", note: plural(r.n, "payment") }];
    },
  },
  {
    module: "expenses", anyOf: ["expenses.view"],
    async build(s) {
      const r = await one(prisma.$queryRawUnsafe<{ total: string }[]>(`select coalesce(sum(amount), 0)::text as total from expenses where business_id = $1 and (expense_date at time zone 'Africa/Nairobi') >= date_trunc('month', now() at time zone 'Africa/Nairobi')`, s.businessId));
      return [{ id: "ex-month", module: "expenses", label: "Expenses this month", value: num(r.total), format: "money", tone: "info", page: "Expenses", note: "Money paid out so far" }];
    },
  },
  {
    module: "pharmacy", anyOf: ["inventory.view"],
    async build(s) {
      const r = await one(prisma.$queryRaw<{ n: number; amt: string }[]>`select count(*)::int as n, coalesce(sum(amount), 0)::text as amt from pharmacy_claims where business_id = ${s.businessId} and status in ('pending', 'submitted')`);
      return [{ id: "ph-claims", module: "pharmacy", label: "SHA claims waiting", value: r.n, format: "number", tone: r.n > 0 ? "warn" : "ok", page: "Pharmacy", note: r.n ? `KSh ${new Intl.NumberFormat("en-KE").format(Math.round(num(r.amt)))} not yet paid` : "All claims settled" }];
    },
  },
];

/**
 * The cards that suit this business: one set per module the client has, shown only where the caller's role may open that screen.
 * A card that fails to load is left out, so one slow table can never break the dashboard.
 */
export async function getHighlights(scope: Scope, modules: string[], has: (permission: string) => boolean): Promise<Tile[]> {
  const mine = new Set(modules);
  const todo = BUILDERS.filter((b) => mine.has(b.module) && b.anyOf.some(has));
  const done = await Promise.allSettled(todo.map((b) => b.build(scope)));
  return done.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
}
