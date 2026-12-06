import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import type { Ctx } from "./agent.js";
import { createBusinessExpense } from "../expenses/expense.service.js";
import { createBusinessCustomer } from "../customers/customer.service.js";
import { createBusinessProduct, updateBusinessProduct } from "../products/product.service.js";
import { createBusinessPayment } from "../payments/payment.service.js";
import { voidBusinessSale } from "../sales/sale-adjustments.service.js";
import { restoreBatches } from "../pharmacy/pharmacy.js";
import { signDocument } from "../etims/signing.js";
import { ask } from "./assistant.js";
import { createRun, listEmployees, payrollStatus } from "../payroll/payroll.service.js";

/** The wider set of things the owner's voice assistant can look up and (after a spoken yes) do. */
type Json = Record<string, unknown>;
export type Proposal = { kind: string; summary: string; run: () => Promise<string>; strict?: boolean };
export type ToolDef = { name: string; description: string; parameters: Json; act?: boolean; module?: string };

const obj = (properties: Json, required: string[] = []): Json => ({ type: "object", properties, required });
const str = (d: string) => ({ type: "string", description: d });
const num = (d: string) => ({ type: "number", description: d });
const date = str("A date as YYYY-MM-DD in the shop's time zone");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const kesL = (n: number, lang: "en" | "sw") => `${Number(n).toLocaleString("en-KE", { maximumFractionDigits: 2 })} ${lang === "sw" ? "shilingi" : "shillings"}`;
const L = (lang: "en" | "sw", en: string, sw: string) => (lang === "sw" ? sw : en);
const clean = (v: unknown, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const lim = (v: unknown, d = 10) => Math.min(Math.max(Number.isFinite(Number(v)) ? Math.floor(Number(v)) : d, 1), 25);
const money = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < 100_000_000 ? Math.round(n * 100) / 100 : NaN; };
const like = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&").toLowerCase()}%`;

export const EXTRA_TOOLS: ToolDef[] = [
  { name: "recent_sales", description: "List sales (receipts) for a day or date range, newest first: receipt number, time, total, customer, cashier, status, payment status.", parameters: obj({ from: date, to: date, limit: num("max rows, default 10") }) },
  { name: "sale_details", description: "Everything about one sale by receipt number: items, payments, customer, cashier.", parameters: obj({ receiptNumber: str("e.g. RCP-000123") }, ["receiptNumber"]) },
  { name: "customer_details", description: "A customer's contact details, balance owed, credit limit and last five purchases. Get the id from find_customers.", parameters: obj({ customerId: str("id from find_customers") }, ["customerId"]) },
  { name: "list_expenses", description: "Expenses between two dates, newest first, with category and amount.", parameters: obj({ from: date, to: date, limit: num("max rows, default 10") }) },
  { name: "sales_by_staff", description: "Sales total and count per cashier between two dates.", parameters: obj({ from: date, to: date }) },
  { name: "stock_by_branch", description: "How much of one product each branch holds.", parameters: obj({ productId: str("id from find_products") }, ["productId"]) },
  { name: "stock_history", description: "The latest stock movements (in, out, adjustments) for one product.", parameters: obj({ productId: str("id from find_products"), limit: num("default 10") }, ["productId"]) },
  { name: "list_employees", description: "Staff of the business with their roles and whether they are active.", parameters: obj({}) },
  { name: "audit_trail", description: "The most recent recorded actions in the system (who did what).", parameters: obj({ limit: num("default 10") }) },
  { name: "suppliers_owed", description: "Suppliers the shop owes money to, largest first.", module: "purchasing", parameters: obj({}) },
  { name: "recent_purchases", description: "Latest stock purchases from suppliers with totals and what is still unpaid.", module: "purchasing", parameters: obj({ limit: num("default 10") }) },
  { name: "unpaid_invoices", description: "Customer invoices that are not fully paid, oldest first.", module: "documents", parameters: obj({}) },

  { name: "business_summary", description: "A quick summary of how the business did: sales, profit, expenses, best sellers, low stock and money owed. Use for 'how is my day' or 'how did we do' requests.", parameters: obj({ period: { type: "string", enum: ["today", "yesterday", "this week", "this month"] } }) },
  { name: "propose_void_sale", description: "Prepare VOIDING a sale (cancel the receipt and refund what the customer paid, in cash) for confirmation. This cannot be undone, so the person must say 'confirm void'. Use sale_details first to check the receipt.", act: true, parameters: obj({ receiptNumber: str("e.g. RCP-000123"), reason: str("why it is being voided") }, ["receiptNumber", "reason"]) },
  { name: "payroll_status", description: "Payroll overview: how many employees are on payroll, the monthly salary bill before deductions, and the latest payroll runs with how much is paid and how many people are still unpaid. Use for salary questions.", module: "payroll", parameters: obj({}) },
  { name: "list_payroll_employees", description: "Employees on payroll with their monthly salary.", module: "payroll", parameters: obj({}) },
  { name: "propose_payroll_draft", description: "Prepare a DRAFT payroll for a month for confirmation (month as YYYY-MM). It only creates a draft with statutory deductions calculated. It cannot approve or pay anyone: salaries are paid on the Payroll screen with the owner's PIN.", act: true, module: "payroll", parameters: obj({ month: str("YYYY-MM") }, ["month"]) },
  { name: "propose_expense", description: "Prepare recording an expense for confirmation. Nothing is saved until the user says yes.", act: true, parameters: obj({ category: str("e.g. Rent, Transport, Electricity"), amount: num("shillings"), description: str("optional note"), paymentMethod: { type: "string", enum: ["cash", "mpesa", "bank"] } }, ["category", "amount"]) },
  { name: "propose_new_customer", description: "Prepare adding a new customer for confirmation.", act: true, parameters: obj({ name: str("customer name"), phone: str("optional phone") }, ["name"]) },
  { name: "propose_price_change", description: "Prepare changing a product's selling price (and optionally its cost price) for confirmation.", act: true, parameters: obj({ productId: str("id from find_products"), sellingPrice: num("new selling price"), costPrice: num("new cost price, optional") }, ["productId", "sellingPrice"]) },
  { name: "propose_new_product", description: "Prepare adding a new product for confirmation, optionally with opening stock.", act: true, parameters: obj({ name: str("product name"), sellingPrice: num("selling price"), costPrice: num("cost price"), openingStock: num("optional quantity in stock") }, ["name", "sellingPrice", "costPrice"]) },
  { name: "propose_customer_payment", description: "Prepare receiving cash from a customer towards what they owe. It settles their oldest unpaid sales first. Nothing is saved until the user says yes.", act: true, parameters: obj({ customerId: str("id from find_customers"), amount: num("shillings received") }, ["customerId", "amount"]) },
];

const need = (ctx: Ctx, perm: string, what: string) => {
  if (!ctx.canAct) throw new AppError(403, "This voice key can only answer questions. Turn on 'Allow actions' when you create the key.");
  if (!ctx.perms.has(perm)) throw new AppError(403, `Your role is not allowed to ${what}.`);
};
async function mainBranch(ctx: Ctx): Promise<bigint> {
  return ctx.branchId ?? (await prisma.$queryRaw<{ id: bigint }[]>`select id from branches where business_id = ${ctx.businessId} and is_main limit 1`)[0]!.id;
}
async function productOf(ctx: Ctx, id: unknown) {
  const s = String(id ?? "");
  if (!UUID.test(s)) throw new AppError(400, "Search for the product first.");
  const [p] = await prisma.$queryRaw<{ id: string; name: string; price: number; cost: number }[]>`select public_id::text as id, name, selling_price::float as price, cost_price::float as cost from products where business_id = ${ctx.businessId} and is_active and public_id = ${s}::uuid`;
  if (!p) throw new AppError(400, "That product was not found.");
  return p;
}
async function customerOf(ctx: Ctx, id: unknown) {
  const s = String(id ?? "");
  if (!UUID.test(s)) throw new AppError(400, "Search for the customer first.");
  const [c] = await prisma.$queryRaw<{ pid: string; id: bigint; name: string; balance: number; phone: string | null; credit_limit: number }[]>`select public_id::text as pid, id, name, balance::float as balance, phone, credit_limit::float as credit_limit from customers where business_id = ${ctx.businessId} and is_active and public_id = ${s}::uuid`;
  if (!c) throw new AppError(400, "That customer was not found.");
  return c;
}
const range = (a: Json, tz: string) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  const from = day(a.from) ?? today, to = day(a.to) ?? from;
  return { from, to };
};
async function tzOf(ctx: Ctx) { return (await prisma.$queryRaw<{ timezone: string }[]>`select timezone from businesses where id = ${ctx.businessId}`)[0]?.timezone || "Africa/Nairobi"; }

/** Runs an extra tool. Returns undefined when the name is not one of these. Proposals are handed to setPending. */
export async function extraTool(ctx: Ctx, name: string, a: Json, setPending: (p: Proposal) => void): Promise<unknown> {
  const biz = ctx.businessId;
  const kes = (n: number) => kesL(n, ctx.lang);
  switch (name) {
    case "recent_sales": {
      const tz = await tzOf(ctx); const { from, to } = range(a, tz);
      const rows = await prisma.$queryRaw<{ receipt: string; at: Date; total: number; customer: string | null; cashier: string | null; status: string; pay: string }[]>`
        select s.receipt_number as receipt, s.sale_date as at, s.total::float as total, c.name as customer, u.name as cashier, s.status, s.payment_status as pay
        from sales s left join customers c on c.id = s.customer_id left join users u on u.id = s.salesperson_id
        where s.business_id = ${biz} and (s.sale_date at time zone ${tz})::date between ${from}::date and ${to}::date order by s.sale_date desc limit ${lim(a.limit)}`;
      return { from, to, sales: rows.map((r) => ({ receipt: r.receipt, time: new Intl.DateTimeFormat("en-KE", { timeStyle: "short", dateStyle: "short", timeZone: tz }).format(r.at), total: r.total, customer: r.customer, cashier: r.cashier, status: r.status, payment: r.pay })) };
    }
    case "sale_details": {
      const rc = clean(a.receiptNumber, 100);
      const [s] = await prisma.$queryRaw<{ id: bigint; receipt: string; at: Date; total: number; paid: number; due: number; status: string; customer: string | null; cashier: string | null }[]>`
        select s.id, s.receipt_number as receipt, s.sale_date as at, s.total::float as total, s.amount_paid::float as paid, s.balance_due::float as due, s.status, c.name as customer, u.name as cashier
        from sales s left join customers c on c.id = s.customer_id left join users u on u.id = s.salesperson_id where s.business_id = ${biz} and upper(s.receipt_number) = upper(${rc}) limit 1`;
      if (!s) return { error: "No sale with that receipt number." };
      const items = await prisma.$queryRaw<{ name: string; q: number; price: number; total: number }[]>`select p.name, si.quantity::float as q, si.unit_price::float as price, si.total::float as total from sale_items si join products p on p.id = si.product_id where si.sale_id = ${s.id}`;
      const pays = await prisma.$queryRaw<{ method: string; amount: number }[]>`select method, amount::float as amount from payments where sale_id = ${s.id}`;
      return { receipt: s.receipt, total: s.total, paid: s.paid, stillOwed: s.due, status: s.status, customer: s.customer, cashier: s.cashier, items, payments: pays };
    }
    case "customer_details": {
      const c = await customerOf(ctx, a.customerId);
      const last = await prisma.$queryRaw<{ receipt: string; at: Date; total: number }[]>`select receipt_number as receipt, sale_date as at, total::float as total from sales where business_id = ${biz} and customer_id = ${c.id} and status = 'completed' order by sale_date desc limit 5`;
      return { name: c.name, phone: c.phone, owes: c.balance, creditLimit: c.credit_limit, lastPurchases: last.map((l) => ({ receipt: l.receipt, date: l.at.toISOString().slice(0, 10), total: l.total })) };
    }
    case "list_expenses": {
      const tz = await tzOf(ctx); const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
      const from = day(a.from) ?? `${today.slice(0, 8)}01`, to = day(a.to) ?? today;
      const rows = await prisma.$queryRaw<{ category: string; amount: number; description: string | null; d: string }[]>`select category, amount::float as amount, description, (expense_date at time zone ${tz})::date::text as d from expenses where business_id = ${biz} and (expense_date at time zone ${tz})::date between ${from}::date and ${to}::date order by expense_date desc, id desc limit ${lim(a.limit)}`;
      const [t] = await prisma.$queryRaw<{ total: number }[]>`select coalesce(sum(amount),0)::float as total from expenses where business_id = ${biz} and (expense_date at time zone ${tz})::date between ${from}::date and ${to}::date`;
      return { from, to, total: t!.total, expenses: rows };
    }
    case "sales_by_staff": {
      const tz = await tzOf(ctx); const { from, to } = range(a, tz);
      const rows = await prisma.$queryRaw<{ cashier: string | null; n: number; total: number }[]>`select u.name as cashier, count(*)::int as n, sum(s.total)::float as total from sales s left join users u on u.id = s.salesperson_id where s.business_id = ${biz} and s.status = 'completed' and (s.sale_date at time zone ${tz})::date between ${from}::date and ${to}::date group by u.name order by total desc`;
      return { from, to, staff: rows };
    }
    case "stock_by_branch": {
      const p = await productOf(ctx, a.productId);
      const rows = await prisma.$queryRaw<{ branch: string; q: number }[]>`select b.name as branch, bs.quantity::float as q from branch_stock bs join branches b on b.id = bs.branch_id join products p on p.id = bs.product_id where bs.business_id = ${biz} and p.public_id = ${p.id}::uuid order by b.name`;
      return { product: p.name, branches: rows };
    }
    case "stock_history": {
      const p = await productOf(ctx, a.productId);
      const rows = await prisma.$queryRaw<{ type: string; q: number; ref: string | null; notes: string | null; at: Date }[]>`select m.type, m.quantity::float as q, m.reference as ref, m.notes, m.created_at as at from inventory_movements m join products p on p.id = m.product_id where m.business_id = ${biz} and p.public_id = ${p.id}::uuid order by m.created_at desc limit ${lim(a.limit)}`;
      return { product: p.name, movements: rows.map((r) => ({ type: r.type, quantity: r.q, reference: r.ref, notes: r.notes, date: r.at.toISOString().slice(0, 16).replace("T", " ") })) };
    }
    case "list_employees": {
      const rows = await prisma.$queryRaw<{ name: string; role: string; active: boolean }[]>`select u.name, r.name as role, bu.is_active as active from business_users bu join users u on u.id = bu.user_id join roles r on r.id = bu.role_id where bu.business_id = ${biz} order by u.name limit 50`;
      return { employees: rows };
    }
    case "audit_trail": {
      const rows = await prisma.$queryRaw<{ action: string; entity: string; who: string | null; at: Date }[]>`select a.action, a.entity, u.name as who, a.created_at as at from audit_logs a left join users u on u.id = a.user_id where a.business_id = ${biz} order by a.created_at desc limit ${lim(a.limit)}`;
      return { events: rows.map((r) => ({ action: r.action, on: r.entity, by: r.who, at: r.at.toISOString().slice(0, 16).replace("T", " ") })) };
    }
    case "suppliers_owed": {
      const rows = await prisma.$queryRaw<{ name: string; balance: number }[]>`select name, balance::float as balance from suppliers where business_id = ${biz} and is_active and balance > 0 order by balance desc limit 15`;
      return { suppliers: rows, total: rows.reduce((n, r) => n + r.balance, 0) };
    }
    case "recent_purchases": {
      const rows = await prisma.$queryRaw<{ supplier: string; d: string; total: number; due: number; status: string }[]>`select s.name as supplier, p.purchase_date::date::text as d, p.total::float as total, p.balance_due::float as due, p.status from purchases p join suppliers s on s.id = p.supplier_id where p.business_id = ${biz} order by p.purchase_date desc, p.id desc limit ${lim(a.limit)}`;
      return { purchases: rows };
    }
    case "unpaid_invoices": {
      const rows = await prisma.$queryRaw<{ no: string; customer: string | null; total: number; due: number; due_date: string | null }[]>`select i.invoice_number as no, c.name as customer, i.total::float as total, i.balance_due::float as due, i.due_date::text as due_date from invoices i left join customers c on c.id = i.customer_id where i.business_id = ${biz} and i.balance_due > 0 and i.status <> 'cancelled' order by i.invoice_date limit 20`;
      return { invoices: rows };
    }

    case "business_summary": {
      const p = ["today", "yesterday", "this week", "this month"].includes(String(a.period)) ? String(a.period) : "today";
      const qs = [`how much did I sell ${p}`, `profit ${p}`, `expenses ${p}`, `top 3 products ${p}`, "what is running low", "who owes me money"];
      const out: { question: string; answer: string; rows: unknown[] }[] = [];
      for (const q of qs) { const r = await ask(biz, q); out.push({ question: q, answer: r.answer, rows: (r.rows ?? []).slice(0, 3) }); }
      return { period: p, summary: out };
    }
    case "propose_void_sale": {
      need(ctx, "sales.void", "void sales");
      const rc = clean(a.receiptNumber, 100), reason = clean(a.reason, 300);
      if (!rc) throw new AppError(400, "Which receipt number?");
      if (!reason) throw new AppError(400, "Why is the sale being voided?");
      const [s] = await prisma.$queryRaw<{ pid: string; receipt: string; total: number; paid: number; status: string; customer: string | null }[]>`
        select s.public_id::text as pid, s.receipt_number as receipt, s.total::float as total, s.amount_paid::float as paid, s.status, c.name as customer from sales s left join customers c on c.id = s.customer_id
        where s.business_id = ${biz} and upper(s.receipt_number) = upper(${rc}) limit 1`;
      if (!s) throw new AppError(400, "No sale with that receipt number.");
      if (s.status !== "completed") throw new AppError(400, "That sale is already voided.");
      setPending({ kind: "void", strict: true, summary: L(ctx.lang, `Void sale ${s.receipt} for ${kes(s.total)}${s.customer ? ` to ${s.customer}` : ""}, and refund ${kes(s.paid)} in cash. Reason: ${reason}.`, `Futa mauzo ${s.receipt} ya ${kes(s.total)}${s.customer ? ` ya ${s.customer}` : ""}, na rudisha ${kes(s.paid)} taslimu. Sababu: ${reason}.`), run: async () => {
        await voidBusinessSale(biz.toString(), s.pid, { reason: `${reason} (by voice)`, refundMethod: "cash" }, { userId: ctx.userId.toString(), onlyOwnSales: false });
        await restoreBatches(biz, s.pid);
        try { const [row] = await prisma.$queryRaw<{ id: bigint }[]>`select id from sales where public_id = ${s.pid}::uuid and business_id = ${biz}`; if (row) await signDocument(biz, row.id, "NC"); } catch { /* KRA outage never blocks a void: it is retried */ }
        return L(ctx.lang, `Done. Sale ${s.receipt} is voided${s.paid > 0 ? ` and ${kes(s.paid)} refunded` : ""}.`, `Imekamilika. Mauzo ${s.receipt} yamefutwa${s.paid > 0 ? ` na ${kes(s.paid)} zimerudishwa` : ""}.`);
      } });
      return { status: "waiting_for_user_to_confirm" };
    }
    case "payroll_status": return await payrollStatus(biz);
    case "list_payroll_employees": return { employees: ((await listEmployees(biz)) as { name: string; monthlySalary: number; isActive: boolean }[]).filter((e) => e.isActive).map((e) => ({ name: e.name, monthlySalary: e.monthlySalary })) };
    case "propose_payroll_draft": {
      const m = clean(a.month, 7);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new AppError(400, "Which month? For example 2027-01.");
      setPending({ kind: "payroll", summary: L(ctx.lang, `Prepare a draft payroll for ${m}. Nobody is paid until you approve and pay it on the Payroll screen with your PIN.`, `Andaa rasimu ya mishahara ya ${m}. Hakuna anayelipwa hadi uidhinishe na ulipe kwenye skrini ya Mishahara kwa PIN yako.`), run: async () => { await createRun(biz, ctx.userId, m); return L(ctx.lang, `Done. The draft payroll for ${m} is ready on the Payroll screen.`, `Imekamilika. Rasimu ya mishahara ya ${m} iko tayari kwenye skrini ya Mishahara.`); } });
      return { status: "waiting_for_user_to_confirm" };
    }
    case "propose_expense": {
      need(ctx, "expenses.manage", "record expenses");
      const category = clean(a.category, 100), amount = money(a.amount);
      if (!category) throw new AppError(400, "Which expense category is it?");
      if (Number.isNaN(amount)) throw new AppError(400, "How much was the expense?");
      const method = ["cash", "mpesa", "bank"].includes(String(a.paymentMethod)) ? String(a.paymentMethod) : "cash";
      const note = clean(a.description, 300);
      setPending({ kind: "expense", summary: L(ctx.lang, `Record an expense: ${category}, ${kes(amount)}, paid by ${method}${note ? `, ${note}` : ""}.`, `Rekodi matumizi: ${category}, ${kes(amount)}, kwa ${method}${note ? `, ${note}` : ""}.`), run: async () => { await createBusinessExpense(biz.toString(), { category, amount, paymentMethod: method, ...(note && { description: note }), notes: "Recorded by voice" }, ctx.userId.toString(), await mainBranch(ctx)); return L(ctx.lang, "Done. The expense is recorded.", "Imekamilika. Matumizi yamerekodiwa."); } });
      return { status: "waiting_for_user_to_confirm" };
    }
    case "propose_new_customer": {
      need(ctx, "customers.manage", "add customers");
      const nm = clean(a.name, 120), phone = clean(a.phone, 30);
      if (!nm) throw new AppError(400, "What is the customer's name?");
      setPending({ kind: "customer", summary: L(ctx.lang, `Add a new customer: ${nm}${phone ? `, phone ${phone}` : ""}.`, `Ongeza mteja mpya: ${nm}${phone ? `, simu ${phone}` : ""}.`), run: async () => { await createBusinessCustomer(biz.toString(), { name: nm, ...(phone && { phone }) } as never); return L(ctx.lang, "Done. The customer is added.", "Imekamilika. Mteja ameongezwa."); } });
      return { status: "waiting_for_user_to_confirm" };
    }
    case "propose_price_change": {
      need(ctx, "products.manage", "change prices");
      const p = await productOf(ctx, a.productId), sell = money(a.sellingPrice), cost = a.costPrice === undefined ? undefined : money(a.costPrice);
      if (Number.isNaN(sell) || (cost !== undefined && Number.isNaN(cost))) throw new AppError(400, "Give the new price as a number above zero.");
      setPending({ kind: "price", summary: L(ctx.lang, `Change ${p.name} from ${kes(p.price)} to ${kes(sell)}${cost !== undefined ? `, cost ${kes(cost)}` : ""}.`, `Badilisha bei ya ${p.name} kutoka ${kes(p.price)} hadi ${kes(sell)}${cost !== undefined ? `, gharama ${kes(cost)}` : ""}.`), run: async () => { await updateBusinessProduct(biz.toString(), p.id, { sellingPrice: sell, ...(cost !== undefined && { costPrice: cost }) }); return L(ctx.lang, `Done. ${p.name} now sells for ${kes(sell)}.`, `Imekamilika. ${p.name} sasa inauzwa kwa ${kes(sell)}.`); } });
      return { status: "waiting_for_user_to_confirm" };
    }
    case "propose_new_product": {
      need(ctx, "products.manage", "add products");
      const nm = clean(a.name, 150), sell = money(a.sellingPrice), cost = money(a.costPrice), stock = a.openingStock === undefined ? 0 : Number(a.openingStock);
      if (!nm) throw new AppError(400, "What is the product called?");
      if (Number.isNaN(sell) || Number.isNaN(cost)) throw new AppError(400, "Give the selling price and the cost price.");
      if (!Number.isFinite(stock) || stock < 0 || stock > 1_000_000) throw new AppError(400, "Opening stock must be zero or more.");
      setPending({ kind: "product", summary: L(ctx.lang, `Add a new product: ${nm}, selling ${kes(sell)}, cost ${kes(cost)}${stock ? `, with ${stock} in stock` : ""}.`, `Ongeza bidhaa mpya: ${nm}, bei ${kes(sell)}, gharama ${kes(cost)}${stock ? `, ina ${stock} kwenye bidhaa` : ""}.`), run: async () => { await createBusinessProduct(biz.toString(), await mainBranch(ctx), { name: nm, sellingPrice: sell, costPrice: cost, ...(stock > 0 && { stockQuantity: stock }) }); return L(ctx.lang, `Done. ${nm} is added.`, `Imekamilika. ${nm} imeongezwa.`); } });
      return { status: "waiting_for_user_to_confirm" };
    }
    case "propose_customer_payment": {
      need(ctx, "payments.create", "take payments");
      const c = await customerOf(ctx, a.customerId), amount = money(a.amount);
      if (Number.isNaN(amount)) throw new AppError(400, "How much did the customer pay?");
      if (c.balance <= 0) throw new AppError(400, `${c.name} does not owe anything.`);
      if (amount > c.balance + 0.005) throw new AppError(400, `${c.name} owes only ${kes(c.balance)}.`);
      const stamp = Date.now();
      setPending({ kind: "payment", summary: L(ctx.lang, `Receive ${kes(amount)} cash from ${c.name}, who owes ${kes(c.balance)}. That leaves ${kes(Math.round((c.balance - amount) * 100) / 100)}.`, `Pokea ${kes(amount)} taslimu kutoka kwa ${c.name}, anayedaiwa ${kes(c.balance)}. Atabaki na deni la ${kes(Math.round((c.balance - amount) * 100) / 100)}.`), run: async () => {
        const sales = await prisma.$queryRaw<{ pid: string; due: number; receipt: string }[]>`select public_id::text as pid, balance_due::float as due, receipt_number as receipt from sales where business_id = ${biz} and customer_id = ${c.id} and status = 'completed' and balance_due > 0 order by sale_date, id`;
        let left = amount, n = 0;
        for (const s of sales) {
          if (left <= 0.004) break;
          const part = Math.round(Math.min(left, s.due) * 100) / 100;
          await createBusinessPayment(biz.toString(), { saleId: s.pid, amount: part, method: "cash", notes: "Received by voice", idempotencyKey: `voice-${ctx.keyId}-${stamp}-${n}` });
          left = Math.round((left - part) * 100) / 100; n++;
        }
        if (n === 0) throw new AppError(409, "There were no unpaid sales to apply it to.");
        return L(ctx.lang, `Done. ${kes(amount - left)} received from ${c.name}, applied to ${n} sale${n > 1 ? "s" : ""}.`, `Imekamilika. ${kes(amount - left)} zimepokelewa kutoka kwa ${c.name}, zimetumika kwa mauzo ${n}.`);
      } });
      return { status: "waiting_for_user_to_confirm" };
    }
    default: return undefined;
  }
}
