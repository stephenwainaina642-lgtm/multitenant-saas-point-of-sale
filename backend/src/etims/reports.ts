import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";

type Fig = { total: number; tax: number; taxable: Record<string, number>; taxAmt: Record<string, number>; rates: Record<string, number>; discount: number; qty: number; payment: string; items: { code: string; name: string; price: number; qty: number; total: number; label: string }[] };
const LABELS = ["A", "B", "C", "D", "E"];
const zero = () => ({ count: 0, total: 0, discount: 0, qty: 0, taxable: Object.fromEntries(LABELS.map((l) => [l, 0])) as Record<string, number>, tax: Object.fromEntries(LABELS.map((l) => [l, 0])) as Record<string, number>, byPayment: {} as Record<string, number> });
const money = (c: number) => c / 100;

async function header(businessId: bigint) {
  const [r] = await prisma.$queryRaw<{ name: string; tin: string | null; taxpayer_name: string | null; device_serial: string | null }[]>`
    select b.name, e.tin, e.taxpayer_name, e.device_serial from businesses b left join etims_settings e on e.business_id = b.id where b.id = ${businessId}`;
  return { tradeName: r?.taxpayer_name || r?.name || "", pin: r?.tin ?? "", tisDesignation: `nexaPOS${r?.device_serial ? ` · device ${r.device_serial}` : ""}` };
}

/** Totals of everything KRA has signed between two moments, split into sales (NS) and credit notes (NC). Money in KES. */
export async function summarise(businessId: bigint, from: Date, to: Date) {
  const rows = await prisma.$queryRaw<{ kind: "NS" | "NC"; figures: Fig | null }[]>`
    select kind, figures from etims_receipts where business_id = ${businessId} and status = 'signed' and signed_at >= ${from} and signed_at < ${to} and figures is not null`;
  const [pend] = await prisma.$queryRaw<{ n: bigint }[]>`select count(*) as n from etims_receipts where business_id = ${businessId} and status = 'pending' and created_at >= ${from} and created_at < ${to}`;
  const ns = zero(), nc = zero();
  for (const r of rows) {
    const f = r.figures!, g = r.kind === "NS" ? ns : nc;
    g.count++; g.total += f.total; g.discount += f.discount; g.qty += f.qty;
    for (const l of LABELS) { g.taxable[l]! += f.taxable[l] ?? 0; g.tax[l]! += f.taxAmt[l] ?? 0; }
    g.byPayment[f.payment] = (g.byPayment[f.payment] ?? 0) + f.total;
  }
  const out = (g: ReturnType<typeof zero>) => ({ count: g.count, total: money(g.total), discount: money(g.discount), itemsQty: g.qty, taxable: Object.fromEntries(LABELS.map((l) => [l, money(g.taxable[l]!)])), tax: Object.fromEntries(LABELS.map((l) => [l, money(g.tax[l]!)])), byPayment: Object.fromEntries(Object.entries(g.byPayment).map(([k, v]) => [k, money(v)])) });
  return {
    sales: out(ns), creditNotes: out(nc), netTotal: money(ns.total - nc.total),
    openingDeposit: 0, // no cash drawer deposit is tracked per KRA period
    copies: { count: 0, total: 0 }, training: { count: 0, total: 0 }, proforma: { count: 0, total: 0 }, // not issued by nexaPOS
    otherReductions: 0, incompleteSales: Number(pend?.n ?? 0),
  };
}

async function lastZ(businessId: bigint) {
  const [z] = await prisma.$queryRaw<{ z_no: number; period_end: Date }[]>`select z_no, period_end from etims_z_reports where business_id = ${businessId} order by z_no desc limit 1`;
  return z ?? null;
}

/** Everything since the last Z report, up to now. Changes nothing. */
export async function xReport(businessId: bigint) {
  const z = await lastZ(businessId);
  const from = z?.period_end ?? new Date(0), to = new Date();
  const [cfg] = await prisma.$queryRaw<{ enabled: boolean }[]>`select enabled from etims_settings where business_id = ${businessId}`;
  return { type: "X", etimsEnabled: cfg?.enabled ?? false, ...(await header(businessId)), generatedAt: to, periodStart: z?.period_end ?? null, periodEnd: to, sinceZ: z?.z_no ?? null, ...(await summarise(businessId, from, to)) };
}

/** Closes the period: the report is numbered and kept, and the next X report starts from here. */
export async function zReport(businessId: bigint, userId: bigint) {
  const z = await lastZ(businessId);
  const to = new Date();
  let from = z?.period_end ?? null;
  if (!from) {
    const [f] = await prisma.$queryRaw<{ t: Date | null }[]>`select min(signed_at) as t from etims_receipts where business_id = ${businessId} and status = 'signed'`;
    from = f?.t ?? null;
  }
  if (!from) throw new AppError(400, "Nothing to close: KRA has not signed any sales yet.");
  const sum = await summarise(businessId, from, to);
  if (sum.sales.count + sum.creditNotes.count === 0) throw new AppError(400, "Nothing to close: no signed sales or credit notes since the last Z report.");
  const zNo = (z?.z_no ?? 0) + 1;
  const data = { type: "Z", zNo, ...(await header(businessId)), generatedAt: to, periodStart: from, periodEnd: to, ...sum };
  try {
    await prisma.$executeRaw`insert into etims_z_reports (business_id, z_no, period_start, period_end, data, created_by) values (${businessId}, ${zNo}, ${from}, ${to}, ${JSON.stringify(data)}::jsonb, ${userId})`;
  } catch (e) {
    if ((e as { code?: string }).code === "P2002" || /etims_z_reports_no_key|unique/i.test(String((e as Error).message))) throw new AppError(409, "Another Z report was just made. Refresh and look at it.");
    throw e;
  }
  return data;
}

export async function listZ(businessId: bigint) {
  const rows = await prisma.$queryRaw<{ z_no: number; period_start: Date; period_end: Date; data: { sales: { total: number; count: number }; creditNotes: { total: number; count: number } } }[]>`
    select z_no, period_start, period_end, data from etims_z_reports where business_id = ${businessId} order by z_no desc limit 100`;
  return rows.map((r) => ({ zNo: r.z_no, periodStart: r.period_start, periodEnd: r.period_end, salesTotal: r.data.sales.total, salesCount: r.data.sales.count, creditNotesTotal: r.data.creditNotes.total, creditNotesCount: r.data.creditNotes.count }));
}

export async function getZ(businessId: bigint, zNo: number) {
  const [r] = await prisma.$queryRaw<{ data: unknown }[]>`select data from etims_z_reports where business_id = ${businessId} and z_no = ${zNo}`;
  if (!r) throw new AppError(404, "Z report not found");
  return r.data;
}

/** Per-item sales for a chosen range of days (Nairobi dates), net of credit notes, with what is left in stock. */
export async function pluReport(businessId: bigint, fromDay: string, toDay: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDay) || !/^\d{4}-\d{2}-\d{2}$/.test(toDay)) throw new AppError(400, "Dates must look like 2026-12-04");
  const from = new Date(`${fromDay}T00:00:00+03:00`);
  const to = new Date(new Date(`${toDay}T00:00:00+03:00`).getTime() + 86_400_000);
  if (!(from < to)) throw new AppError(400, "The end date must not be before the start date");
  if (to.getTime() - from.getTime() > 366 * 86_400_000) throw new AppError(400, "Choose a range of at most one year");
  const rows = await prisma.$queryRaw<{ kind: "NS" | "NC"; figures: Fig | null }[]>`
    select kind, figures from etims_receipts where business_id = ${businessId} and status = 'signed' and signed_at >= ${from} and signed_at < ${to} and figures is not null`;
  const items = new Map<string, { code: string; name: string; price: number; label: string; qty: number; total: number }>();
  for (const r of rows) for (const i of r.figures!.items) {
    const e = items.get(i.code) ?? { code: i.code, name: i.name, price: i.price, label: i.label, qty: 0, total: 0 };
    const sign = r.kind === "NS" ? 1 : -1;
    e.qty += sign * i.qty; e.total += sign * i.total; e.price = i.price;
    items.set(i.code, e);
  }
  const stock = await prisma.$queryRaw<{ kra_item_code: string; stock_quantity: string; tracks_stock: boolean }[]>`select kra_item_code, stock_quantity::text, tracks_stock from products where business_id = ${businessId} and kra_item_code is not null`;
  const left = new Map(stock.map((s) => [s.kra_item_code, s.tracks_stock ? Number(s.stock_quantity) : null]));
  const lastRate = (label: string) => ({ A: 0, B: 16, C: 0, D: 0, E: 8 } as Record<string, number>)[label] ?? 0;
  return {
    type: "PLU", ...(await header(businessId)), generatedAt: new Date(), periodStart: from, periodEnd: new Date(to.getTime() - 1000),
    items: [...items.values()].sort((a, b) => a.name.localeCompare(b.name)).map((i) => ({ itemCode: i.code, name: i.name, unitPrice: money(i.price), taxLabel: i.label, taxRate: lastRate(i.label), quantitySold: i.qty, amount: money(i.total), remainingStock: left.get(i.code) ?? null })),
  };
}
