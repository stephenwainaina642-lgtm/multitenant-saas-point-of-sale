import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";

/**
 * "Ask nexaPOS": plain-language questions about the shop's own numbers, answered from its data.
 * This is keyword matching, not a language model: it understands the common questions an owner asks and says so when it does not.
 * It costs nothing to run and the data never leaves the database. Read-only.
 */
export type Answer = { intent: string; title: string; answer: string; rows?: { label: string; value: string }[]; suggestions?: string[] };

const kes = (n: number) => `KSh ${Number(n).toLocaleString("en-KE", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const num = (n: number) => Number(n).toLocaleString("en-KE", { maximumFractionDigits: 3 });

const SUGGESTIONS = ["How much did I sell today?", "Top 5 products this week", "What is running low?", "Who owes me money?", "What was my profit this month?", "Expenses this month", "How many Unga do I have?"];

type Period = { from: string; to: string; label: string; explicit: boolean };

const dayStr = (d: Date) => d.toISOString().slice(0, 10);
function todayIn(tz: string) {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date()); } catch { return dayStr(new Date()); }
}
const addDays = (s: string, n: number) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return dayStr(d); };

function periodOf(q: string, tz: string, fallback: "today" | "week" | "month"): Period {
  const today = todayIn(tz);
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const monday = addDays(today, -dow);
  const first = `${today.slice(0, 8)}01`;
  if (/\byesterday\b/.test(q)) { const y = addDays(today, -1); return { from: y, to: y, label: "yesterday", explicit: true }; }
  if (/\blast week\b/.test(q)) return { from: addDays(monday, -7), to: addDays(monday, -1), label: "last week", explicit: true };
  if (/\b(this week|week)\b/.test(q)) return { from: monday, to: today, label: "this week", explicit: true };
  if (/\blast month\b/.test(q)) {
    const end = addDays(first, -1);
    return { from: `${end.slice(0, 8)}01`, to: end, label: "last month", explicit: true };
  }
  if (/\b(this month|month)\b/.test(q)) return { from: first, to: today, label: "this month", explicit: true };
  if (/\b(this year|year)\b/.test(q)) return { from: `${today.slice(0, 4)}-01-01`, to: today, label: "this year", explicit: true };
  const m = q.match(/\b(?:last|past)\s+(\d{1,3})\s+days?\b/);
  if (m) { const n = Math.min(Number(m[1]), 365); return { from: addDays(today, -(n - 1)), to: today, label: `the last ${n} days`, explicit: true }; }
  if (/\btoday\b/.test(q)) return { from: today, to: today, label: "today", explicit: true };
  if (fallback === "today") return { from: today, to: today, label: "today", explicit: false };
  if (fallback === "week") return { from: monday, to: today, label: "this week", explicit: false };
  return { from: first, to: today, label: "this month", explicit: false };
}

const STOP = new Set(["how", "many", "much", "do", "i", "have", "of", "the", "a", "an", "is", "are", "in", "stock", "price", "for", "what", "whats", "s", "left", "got", "any", "my", "me", "show", "tell", "does", "cost", "quantity", "qty", "units", "remaining", "available", "there", "to", "on", "it", "many", "we"]);

export async function ask(businessId: bigint, questionRaw: unknown): Promise<Answer> {
  if (typeof questionRaw !== "string" || !questionRaw.trim()) throw new AppError(400, "Type or say a question first");
  if (questionRaw.length > 300) throw new AppError(400, "Keep the question under 300 characters");
  const q = questionRaw.toLowerCase().replace(/[^\p{L}\p{N}\s.]/gu, " ").replace(/\s+/g, " ").trim();
  const [biz] = await prisma.$queryRaw<{ timezone: string }[]>`select timezone from businesses where id = ${businessId}`;
  const tz = biz?.timezone || "Africa/Nairobi";
  const topN = Math.min(Math.max(Number(q.match(/\btop\s+(\d{1,2})\b/)?.[1] ?? 5), 1), 15);

  // 1. Who owes money
  if (/\b(owe|owes|owing|debt|debts|debtors|credit|unpaid|outstanding|balance due)\b/.test(q)) {
    const rows = await prisma.$queryRaw<{ name: string; balance: number }[]>`select name, balance::float as balance from customers where business_id = ${businessId} and is_active and balance > 0 order by balance desc limit 10`;
    const [t] = await prisma.$queryRaw<{ n: number; total: number }[]>`select count(*)::int as n, coalesce(sum(balance),0)::float as total from customers where business_id = ${businessId} and is_active and balance > 0`;
    return { intent: "debtors", title: "Customers who owe you", answer: t!.n === 0 ? "No customer owes you anything right now." : `${t!.n} customer${t!.n > 1 ? "s owe" : " owes"} you ${kes(t!.total)} in total.`, rows: rows.map((r) => ({ label: r.name, value: kes(r.balance) })) };
  }

  // 2. Low or finished stock
  if (/\b(low|running out|run out|ran out|out of stock|finished|reorder|restock|shortage|almost)\b/.test(q)) {
    const out = /\bout of stock|finished|ran out\b/.test(q);
    const rows = await prisma.$queryRaw<{ name: string; stock: number; minimum: number; unit: string }[]>`
      select name, stock_quantity::float as stock, minimum_stock::float as minimum, unit_of_measure as unit from products
      where business_id = ${businessId} and is_active and tracks_stock and ((${out}::boolean and stock_quantity <= 0) or (not ${out}::boolean and stock_quantity <= greatest(minimum_stock, 0)))
      order by stock_quantity - minimum_stock, name limit 15`;
    return { intent: "low_stock", title: out ? "Out of stock" : "Running low", answer: rows.length === 0 ? (out ? "Nothing is out of stock." : "Nothing is at or below its minimum stock.") : `${rows.length} item${rows.length > 1 ? "s" : ""} ${out ? "have run out" : "need restocking"}.`, rows: rows.map((r) => ({ label: r.name, value: `${num(r.stock)} ${r.unit} left (minimum ${num(r.minimum)})` })) };
  }

  // 3. Profit
  if (/\b(profit|margin|made|earn|earned|gain)\b/.test(q)) {
    const p = periodOf(q, tz, "today");
    const [r] = await prisma.$queryRaw<{ revenue: number; cost: number; sales: number }[]>`
      select coalesce(sum(si.total),0)::float as revenue, coalesce(sum(si.quantity * si.cost_price),0)::float as cost, count(distinct s.id)::int as sales
      from sales s join sale_items si on si.sale_id = s.id
      where s.business_id = ${businessId} and s.status = 'completed' and (s.sale_date at time zone ${tz})::date between ${p.from}::date and ${p.to}::date`;
    const profit = r!.revenue - r!.cost;
    return { intent: "profit", title: `Profit ${p.label}`, answer: r!.sales === 0 ? `No sales ${p.label}.` : `Estimated profit ${p.label}: ${kes(profit)} (${r!.revenue > 0 ? Math.round((profit / r!.revenue) * 100) : 0}% margin) from ${r!.sales} sale${r!.sales > 1 ? "s" : ""}.`, rows: r!.sales === 0 ? [] : [{ label: "Sales value", value: kes(r!.revenue) }, { label: "Cost of goods", value: kes(r!.cost) }, { label: "Estimated profit", value: kes(profit) }] };
  }

  // 4. Expenses
  if (/\b(expense|expenses|spent|spend|spending|costs)\b/.test(q)) {
    const p = periodOf(q, tz, "month");
    const rows = await prisma.$queryRaw<{ category: string; total: number }[]>`
      select category, sum(amount)::float as total from expenses where business_id = ${businessId} and (expense_date at time zone ${tz})::date between ${p.from}::date and ${p.to}::date group by category order by total desc limit 8`;
    const total = rows.reduce((n, r) => n + r.total, 0);
    return { intent: "expenses", title: `Expenses ${p.label}`, answer: rows.length === 0 ? `No expenses recorded ${p.label}.` : `You spent ${kes(total)} ${p.label}.`, rows: rows.map((r) => ({ label: r.category, value: kes(r.total) })) };
  }

  // 5. Best sellers
  if (/\b(top|best|most|bestsell\w*|best sell\w*|popular|selling)\b/.test(q) && /\b(product|products|item|items|sell|selling|sold|seller|sellers|bestsell\w*)\b/.test(q) && !/\bcustomer/.test(q)) {
    const p = periodOf(q, tz, "week");
    const rows = await prisma.$queryRaw<{ name: string; units: number; revenue: number; unit: string }[]>`
      select p.name, sum(si.quantity)::float as units, sum(si.total)::float as revenue, p.unit_of_measure as unit
      from sale_items si join sales s on s.id = si.sale_id join products p on p.id = si.product_id
      where s.business_id = ${businessId} and s.status = 'completed' and (s.sale_date at time zone ${tz})::date between ${p.from}::date and ${p.to}::date
      group by p.id, p.name, p.unit_of_measure order by revenue desc limit ${topN}`;
    return { intent: "top_products", title: `Top ${topN} products ${p.label}`, answer: rows.length === 0 ? `No sales ${p.label}.` : `${rows[0]!.name} led ${p.label} with ${kes(rows[0]!.revenue)}.`, rows: rows.map((r, i) => ({ label: `${i + 1}. ${r.name}`, value: `${kes(r.revenue)} (${num(r.units)} ${r.unit})` })) };
  }

  // 6. Best customers
  if (/\b(best|top|biggest|loyal|regular)\b/.test(q) && /\bcustomers?\b/.test(q)) {
    const p = periodOf(q, tz, "month");
    const rows = await prisma.$queryRaw<{ name: string; total: number; n: number }[]>`
      select c.name, sum(s.total)::float as total, count(*)::int as n from sales s join customers c on c.id = s.customer_id
      where s.business_id = ${businessId} and s.status = 'completed' and (s.sale_date at time zone ${tz})::date between ${p.from}::date and ${p.to}::date
      group by c.id, c.name order by total desc limit ${topN}`;
    return { intent: "top_customers", title: `Best customers ${p.label}`, answer: rows.length === 0 ? `No sales to named customers ${p.label}.` : `${rows[0]!.name} spent the most ${p.label}: ${kes(rows[0]!.total)}.`, rows: rows.map((r, i) => ({ label: `${i + 1}. ${r.name}`, value: `${kes(r.total)} in ${r.n} sale${r.n > 1 ? "s" : ""}` })) };
  }

  // 7. Sales totals
  if (/\b(sale|sales|sell|sold|revenue|takings|turnover|income|made|business)\b/.test(q) || /\bhow much\b/.test(q) && !/\bhave\b/.test(q)) {
    const p = periodOf(q, tz, "today");
    const [r] = await prisma.$queryRaw<{ total: number; n: number; voided: number }[]>`
      select coalesce(sum(total) filter (where status = 'completed'),0)::float as total, count(*) filter (where status = 'completed')::int as n, count(*) filter (where status = 'voided')::int as voided
      from sales where business_id = ${businessId} and (sale_date at time zone ${tz})::date between ${p.from}::date and ${p.to}::date`;
    const methods = await prisma.$queryRaw<{ method: string; total: number }[]>`
      select pay.method, sum(pay.amount)::float as total from payments pay join sales s on s.id = pay.sale_id
      where s.business_id = ${businessId} and s.status = 'completed' and (s.sale_date at time zone ${tz})::date between ${p.from}::date and ${p.to}::date group by pay.method order by total desc`;
    return {
      intent: "sales", title: `Sales ${p.label}`,
      answer: r!.n === 0 ? `No sales ${p.label}.` : `You sold ${kes(r!.total)} ${p.label} in ${r!.n} sale${r!.n > 1 ? "s" : ""}, about ${kes(r!.total / r!.n)} each.`,
      rows: [...methods.map((m) => ({ label: m.method.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()), value: kes(m.total) })), ...(r!.voided > 0 ? [{ label: "Voided sales (not counted)", value: String(r!.voided) }] : [])],
    };
  }

  // 8. Stock or price of a named product
  const words = q.split(" ").filter((w) => w.length > 1 && !STOP.has(w));
  if (words.length > 0 && /\b(stock|have|left|price|cost|how many|quantity|remaining|available|much is)\b/.test(q)) {
    const rows = await prisma.$queryRaw<{ name: string; stock: number; price: number; unit: string; tracks: boolean }[]>`
      select p.name, p.stock_quantity::float as stock, p.selling_price::float as price, p.unit_of_measure as unit, p.tracks_stock as tracks
      from products p where p.business_id = ${businessId} and p.is_active and not exists (select 1 from unnest(${words}::text[]) w where position(w in lower(p.name || ' ' || coalesce(p.sku, ''))) = 0)
      order by p.name limit 8`;
    if (rows.length > 0) {
      const wantsPrice = /\b(price|cost|much is)\b/.test(q);
      return { intent: "product", title: wantsPrice ? "Price" : "Stock", answer: rows.length === 1 ? (wantsPrice ? `${rows[0]!.name} sells for ${kes(rows[0]!.price)}.` : rows[0]!.tracks ? `You have ${num(rows[0]!.stock)} ${rows[0]!.unit} of ${rows[0]!.name}.` : `${rows[0]!.name} does not track stock.`) : `${rows.length} products match.`, rows: rows.map((r) => ({ label: r.name, value: wantsPrice ? kes(r.price) : r.tracks ? `${num(r.stock)} ${r.unit}` : "not tracked" })) };
    }
  }

  return { intent: "unknown", title: "I did not understand that", answer: "I can answer questions about sales, profit, expenses, best sellers, best customers, who owes you, low stock, and the stock or price of an item. Try one of these:", suggestions: SUGGESTIONS };
}
