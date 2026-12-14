import prisma from "../lib/prisma.js";

/** Smart reorder and profit insights, worked out from completed sales only. Read-only. */

type Row = { id: string; name: string; sku: string | null; unit: string; stock: number; minimum: number; cost_price: number; selling_price: number; units: number; revenue: number; cost: number; last_sold: Date | null };

const round = (n: number, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;
const COVER_DAYS = 14; // suggested buy covers two weeks of selling
const WARN_DAYS = 7; // "running out" means less than a week of stock left at the recent pace

export async function getInsights(businessId: string, days: number, deadDays: number) {
  const biz = BigInt(businessId);
  const rows = await prisma.$queryRaw<Row[]>`
    with sold as (
      select si.product_id,
             coalesce(sum(si.quantity) filter (where s.sale_date >= now() - make_interval(days => ${days}::int)), 0)::float8 as units,
             coalesce(sum(si.total - si.tax) filter (where s.sale_date >= now() - make_interval(days => ${days}::int)), 0)::float8 as revenue,
             coalesce(sum(si.quantity * si.cost_price) filter (where s.sale_date >= now() - make_interval(days => ${days}::int)), 0)::float8 as cost,
             max(s.sale_date) as last_sold
        from sale_items si join sales s on s.id = si.sale_id
       where s.business_id = ${biz} and s.status = 'completed'
       group by si.product_id)
    select p.public_id::text as id, p.name, p.sku, p.unit_of_measure as unit, p.stock_quantity::float8 as stock, p.minimum_stock::float8 as minimum,
           p.cost_price::float8 as cost_price, p.selling_price::float8 as selling_price,
           coalesce(sold.units, 0)::float8 as units, coalesce(sold.revenue, 0)::float8 as revenue, coalesce(sold.cost, 0)::float8 as cost, sold.last_sold
      from products p left join sold on sold.product_id = p.id
     where p.business_id = ${biz} and p.is_active and p.tracks_stock`;

  const deadCutoff = Date.now() - deadDays * 86_400_000;
  const items = rows.map((r) => {
    const perDay = r.units / days;
    return { ...r, perDay, daysLeft: perDay > 0 ? r.stock / perDay : null as number | null, margin: r.revenue > 0 ? ((r.revenue - r.cost) / r.revenue) * 100 : null as number | null, profit: r.revenue - r.cost };
  });

  const reorder = items
    .filter((r) => (r.perDay > 0 && (r.daysLeft ?? Infinity) <= WARN_DAYS) || (r.minimum > 0 && r.stock <= r.minimum && r.perDay > 0))
    .map((r) => ({ id: r.id, name: r.name, sku: r.sku, unit: r.unit, stock: round(r.stock, 3), soldPerDay: round(r.perDay, 2), daysLeft: round(Math.max(r.daysLeft ?? 0, 0), 1), suggestedBuy: Math.max(1, Math.ceil(r.perDay * COVER_DAYS - r.stock)), outOfStock: r.stock <= 0 }))
    .sort((a, b) => a.daysLeft - b.daysLeft || b.soldPerDay - a.soldPerDay)
    .slice(0, 50);

  const fast = items.filter((r) => r.units > 0).sort((a, b) => b.units - a.units).slice(0, 10)
    .map((r) => ({ id: r.id, name: r.name, unit: r.unit, unitsSold: round(r.units, 3), soldPerDay: round(r.perDay, 2), stock: round(r.stock, 3), daysLeft: r.daysLeft === null ? null : round(r.daysLeft, 1) }));

  const stale = items.filter((r) => r.stock > 0 && (!r.last_sold || r.last_sold.getTime() < deadCutoff));
  const dead = {
    capitalTied: round(stale.reduce((a, r) => a + r.stock * r.cost_price, 0)),
    count: stale.length,
    items: stale.map((r) => ({ id: r.id, name: r.name, unit: r.unit, stock: round(r.stock, 3), capitalTied: round(r.stock * r.cost_price), lastSoldAt: r.last_sold }))
      .sort((a, b) => b.capitalTied - a.capitalTied).slice(0, 25),
  };

  const sellers = items.filter((r) => r.revenue > 0);
  const topProfit = [...sellers].sort((a, b) => b.profit - a.profit).slice(0, 10)
    .map((r) => ({ id: r.id, name: r.name, revenue: round(r.revenue), profit: round(r.profit), marginPct: round(r.margin ?? 0, 1) }));
  const lowMargin = sellers.filter((r) => (r.margin ?? 100) < 15).sort((a, b) => (a.margin ?? 0) - (b.margin ?? 0)).slice(0, 10)
    .map((r) => ({ id: r.id, name: r.name, revenue: round(r.revenue), profit: round(r.profit), marginPct: round(r.margin ?? 0, 1) }));

  return { days, deadDays, coverDays: COVER_DAYS, warnDays: WARN_DAYS, productsAnalysed: items.length, reorder, fast, dead, topProfit, lowMargin };
}

/** Sales per hour of the day (business-local time) over a date range: when the shop is busiest. Completed sales only. Read-only. */
export async function getBusyHours(businessId: string, start: Date, endExclusive: Date, timeZone: string) {
  const rows = await prisma.$queryRaw<{ hour: number; sales: number; total: number }[]>`
    select extract(hour from s.sale_date at time zone ${timeZone})::int as hour,
           count(*)::int as sales,
           coalesce(sum(s.total), 0)::float8 as total
      from sales s
     where s.business_id = ${BigInt(businessId)} and s.status = 'completed'
       and s.sale_date >= ${start} and s.sale_date < ${endExclusive}
     group by 1 order by 1`;
  const byHour = new Map(rows.map((r) => [r.hour, r]));
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, sales: byHour.get(h)?.sales ?? 0, total: round(byHour.get(h)?.total ?? 0) }));
  const days = Math.max(1, Math.round((endExclusive.getTime() - start.getTime()) / 86_400_000));
  const busiest = hours.reduce((a, b) => (b.total > a.total ? b : a), hours[0]!);
  return { hours, days, busiest: busiest.total > 0 ? busiest.hour : null, totalSales: hours.reduce((n, h) => n + h.sales, 0) };
}
