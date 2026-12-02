import fs from "node:fs";
import path from "node:path";
import { localConfig } from "../lib/local-licence.js";

/**
 * Shop side of cloud sync (Phase A, one-way push). See docs/cloud-sync-design.md.
 * Reads this shop's records and pushes them, in dependency order, to the cloud copy. A saved mark per kind of record says how far
 * each has been sent; a mark moves forward ONLY after the cloud confirmed that batch. Nothing here ever deletes anything, and every
 * column that leaves the shop is named below: passwords, sign-in data, saved payment credentials and licence files are never selected.
 */

export type Db = {
  $queryRawUnsafe<T = any>(sql: string, ...params: unknown[]): Promise<T>;
  $executeRawUnsafe(sql: string, ...params: unknown[]): Promise<number>;
};
export type PushResult = { ok: true; data: any } | { ok: false; status: number; message: string; network?: boolean };
export type PushFn = (body: unknown) => Promise<PushResult>;

type KeyCol = { sql: string; type: "timestamptz" | "bigint"; start: string };
type Kind = {
  name: string;
  from: string; // table and joins; the shop's table is always "x"
  json: string; // the exact record that leaves the shop
  keys: KeyCol[];
  /** A row is only sent once this column is a few seconds old, so a transaction still in progress cannot be skipped over. */
  settle: string;
};
const TS = (c: string): KeyCol => ({ sql: c, type: "timestamptz", start: "-infinity" });
const ID = (c: string): KeyCol => ({ sql: c, type: "bigint", start: "0" });

/** Dependency order: parents before children. */
export const KINDS: Kind[] = [
  { name: "categories", settle: "x.updated_at", from: `categories x`, keys: [TS("x.updated_at"), ID("x.id")],
    json: `jsonb_build_object('id', x.public_id, 'name', x.name, 'description', x.description, 'isActive', x.is_active, 'createdAt', x.created_at, 'updatedAt', x.updated_at)` },
  { name: "branches", settle: "x.updated_at", from: `branches x`, keys: [TS("x.updated_at"), ID("x.id")],
    json: `jsonb_build_object('id', x.public_id, 'name', x.name, 'address', x.address, 'phone', x.phone, 'isMain', x.is_main, 'isActive', x.is_active, 'createdAt', x.created_at, 'updatedAt', x.updated_at)` },
  { name: "products", settle: "x.updated_at", from: `products x left join categories c on c.id = x.category_id`, keys: [TS("x.updated_at"), ID("x.id")],
    json: `jsonb_build_object('id', x.public_id, 'categoryId', c.public_id, 'name', x.name, 'sku', x.sku, 'barcode', x.barcode, 'description', x.description, 'costPrice', x.cost_price::text, 'sellingPrice', x.selling_price::text, 'wholesalePrice', x.wholesale_price::text, 'unitOfMeasure', x.unit_of_measure, 'taxClass', x.tax_class, 'stockQuantity', x.stock_quantity::text, 'minimumStock', x.minimum_stock::text, 'isActive', x.is_active, 'tracksStock', x.tracks_stock, 'isAvailable', x.is_available, 'createdAt', x.created_at, 'updatedAt', x.updated_at)` },
  { name: "customers", settle: "x.updated_at", from: `customers x`, keys: [TS("x.updated_at"), ID("x.id")],
    json: `jsonb_build_object('id', x.public_id, 'name', x.name, 'phone', x.phone, 'email', x.email, 'address', x.address, 'taxNumber', x.tax_number, 'creditLimit', x.credit_limit::text, 'balance', x.balance::text, 'notes', x.notes, 'isActive', x.is_active, 'createdAt', x.created_at, 'updatedAt', x.updated_at)` },
  { name: "sales", settle: "x.updated_at", from: `sales x join branches b on b.id = x.branch_id left join customers c on c.id = x.customer_id left join users u on u.id = x.salesperson_id`, keys: [TS("x.updated_at"), ID("x.id")],
    json: `jsonb_build_object('id', x.public_id, 'branchId', b.public_id, 'customerId', c.public_id, 'salespersonId', u.public_id, 'receiptNumber', x.receipt_number, 'saleDate', x.sale_date, 'offlineSoldAt', x.offline_sold_at, 'subtotal', x.subtotal::text, 'discount', x.discount::text, 'tax', x.tax::text, 'total', x.total::text, 'pricesIncludeVat', x.prices_include_vat, 'amountPaid', x.amount_paid::text, 'balanceDue', x.balance_due::text, 'paymentStatus', x.payment_status, 'status', x.status, 'channel', x.channel, 'notes', x.notes, 'createdAt', x.created_at, 'updatedAt', x.updated_at,
      'items', (select coalesce(jsonb_agg(jsonb_build_object('productId', p.public_id, 'quantity', si.quantity::text, 'unitPrice', si.unit_price::text, 'costPrice', si.cost_price::text, 'discount', si.discount::text, 'tax', si.tax::text, 'total', si.total::text, 'taxClass', si.tax_class, 'taxRate', si.tax_rate::text, 'createdAt', si.created_at) order by si.id), '[]'::jsonb) from sale_items si join products p on p.id = si.product_id where si.sale_id = x.id))` },
  { name: "payments", settle: "x.created_at", from: `payments x join sales s on s.id = x.sale_id left join users u on u.id = x.created_by`, keys: [ID("x.id")],
    json: `jsonb_build_object('id', x.public_id, 'saleId', s.public_id, 'createdBy', u.public_id, 'amount', x.amount::text, 'method', x.method, 'reference', x.reference, 'paymentDate', x.payment_date, 'notes', x.notes, 'createdAt', x.created_at)` },
  { name: "refunds", settle: "x.created_at", from: `refunds x join sales s on s.id = x.sale_id left join users u on u.id = x.created_by`, keys: [ID("x.id")],
    json: `jsonb_build_object('id', x.public_id, 'saleId', s.public_id, 'createdBy', u.public_id, 'amount', x.amount::text, 'method', x.method, 'reference', x.reference, 'reason', x.reason, 'createdAt', x.created_at)` },
  { name: "inventoryMovements", settle: "x.created_at", from: `inventory_movements x join branches b on b.id = x.branch_id join products p on p.id = x.product_id`, keys: [ID("x.id")],
    json: `jsonb_build_object('id', x.public_id, 'branchId', b.public_id, 'productId', p.public_id, 'type', x.type, 'quantity', x.quantity::text, 'reference', x.reference, 'notes', x.notes, 'createdAt', x.created_at)` },
  { name: "expenses", settle: "x.updated_at", from: `expenses x join branches b on b.id = x.branch_id`, keys: [TS("x.updated_at"), ID("x.id")],
    json: `jsonb_build_object('id', x.public_id, 'branchId', b.public_id, 'category', x.category, 'description', x.description, 'amount', x.amount::text, 'expenseDate', x.expense_date, 'paymentMethod', x.payment_method, 'reference', x.reference, 'notes', x.notes, 'createdAt', x.created_at, 'updatedAt', x.updated_at)` },
  { name: "branchStock", settle: "x.updated_at", from: `branch_stock x join branches b on b.id = x.branch_id join products p on p.id = x.product_id`, keys: [TS("x.updated_at"), ID("x.branch_id"), ID("x.product_id")],
    json: `jsonb_build_object('id', x.public_id, 'branchId', b.public_id, 'productId', p.public_id, 'quantity', x.quantity::text, 'updatedAt', x.updated_at)` },
];

/** Small lists with no change date: sent in full whenever their content changed since the last confirmed push. */
const WHOLE = [
  { name: "staff", markKey: "staffHash",
    sql: `select jsonb_build_object('id', u.public_id, 'name', u.name) as r from users u where u.id in (
            select user_id from business_users where business_id = $1
            union select salesperson_id from sales where business_id = $1 and salesperson_id is not null
            union select created_by from payments where business_id = $1 and created_by is not null
            union select created_by from refunds where business_id = $1 and created_by is not null) order by u.id` },
  { name: "taxRates", markKey: "taxHash",
    sql: `select jsonb_build_object('id', x.public_id, 'code', x.code, 'name', x.name, 'rate', x.rate::text, 'createdAt', x.created_at) as r from tax_rates x where x.business_id = $1 order by x.id` },
];

type Marks = Record<string, any>;
const BATCH = 500;
const cents = (s: string) => { const neg = s.startsWith("-"); const [a, b = ""] = s.replace("-", "").split("."); const n = BigInt(a || "0") * 10000n + BigInt((b + "0000").slice(0, 4)); return neg ? -n : n; };
const hash = (rows: unknown[]) => JSON.stringify(rows).length + ":" + [...JSON.stringify(rows)].reduce((h, ch) => ((h * 31 + ch.charCodeAt(0)) >>> 0), 7);

async function businessId(db: Db): Promise<string | null> {
  const r = await db.$queryRawUnsafe<{ id: string }[]>(`select id::text as id from businesses order by id limit 1`);
  return r[0]?.id ?? null;
}
async function state(db: Db) {
  await db.$executeRawUnsafe(`insert into sync_state (id) values (1) on conflict (id) do nothing`);
  const [s] = await db.$queryRawUnsafe<any[]>(`select install_id::text, marks, last_push_at, last_ok_at, last_error from sync_state where id = 1`);
  return s as { install_id: string; marks: Marks; last_push_at: Date | null; last_ok_at: Date | null; last_error: string | null };
}
const saveMarks = (db: Db, marks: Marks) => db.$executeRawUnsafe(`update sync_state set marks = $1::jsonb, updated_at = now() where id = 1`, JSON.stringify(marks));
const noteResult = (db: Db, ok: boolean, err: string | null) =>
  db.$executeRawUnsafe(`update sync_state set last_push_at = now(), last_ok_at = case when $1::boolean then now() else last_ok_at end, last_error = $2, updated_at = now() where id = 1`, ok, err ? err.slice(0, 300) : null);

const where = (k: Kind, mark: string[] | undefined, firstParam: number, settleSecs: number) => {
  const m = mark ?? k.keys.map((c) => c.start);
  const lhs = k.keys.map((c) => c.sql).join(", ");
  const rhs = k.keys.map((c, i) => `$${firstParam + i}::${c.type}`).join(", ");
  return { sql: `x.business_id = $1 and (${lhs}) > (${rhs}) and ${k.settle} <= now() - make_interval(secs => $${firstParam + k.keys.length}::int)`, params: [...m, settleSecs] };
};
const keyList = (k: Kind) => `array[${k.keys.map((c) => `${c.sql}::text`).join(", ")}]`;

export type RunResult = { ok: boolean; pushed: number; message: string };
let running = false;

/** One sync round: sends what is new or changed since the last confirmed push, until nothing is left or `maxPushes` is reached. */
export async function runSync(db: Db, push: PushFn, maxPushes = 20, settleSecs = 10): Promise<RunResult> {
  if (running) return { ok: true, pushed: 0, message: "A sync is already running." };
  running = true;
  try {
    const bid = await businessId(db);
    if (!bid) return { ok: true, pushed: 0, message: "Nothing to sync yet." };
    const st = await state(db);
    const marks: Marks = { ...(st.marks ?? {}) };
    let pushes = 0, pushed = 0;

    const send = async (entities: Record<string, unknown[]>, salesTotal: string): Promise<string | null> => {
      const counts = Object.fromEntries(Object.entries(entities).map(([k, v]) => [k, v.length]));
      const r = await push({ installId: st.install_id, entities, check: { counts, salesTotal } });
      if (!r.ok) { await noteResult(db, false, r.network ? "No internet connection: will try again." : r.message); return r.network ? "No internet connection: the shop keeps working and will sync later." : r.message; }
      return null;
    };

    // 1) small lists in full when they changed
    for (const w of WHOLE) {
      const rows = (await db.$queryRawUnsafe<{ r: unknown }[]>(w.sql, bid)).map((x) => x.r);
      if (rows.length === 0 || hash(rows) === marks[w.markKey]) continue;
      const err = await send({ [w.name]: rows }, "0.00");
      if (err) return { ok: false, pushed, message: err };
      marks[w.markKey] = hash(rows); await saveMarks(db, marks); pushes++; pushed += rows.length;
    }

    // 2) records in batches of up to 500, oldest first, mark moves only after the cloud confirms
    for (const k of KINDS) {
      for (;;) {
        if (pushes >= maxPushes) { await noteResult(db, true, null); return { ok: true, pushed, message: "Part of the records were sent; the rest will follow." }; }
        const w = where(k, marks[k.name], 2, settleSecs);
        const rows = await db.$queryRawUnsafe<{ r: any; mk: string[] }[]>(`select ${k.json} as r, ${keyList(k)} as mk from ${k.from} where ${w.sql} order by ${k.keys.map((c) => c.sql).join(", ")} limit ${BATCH}`, bid, ...w.params);
        if (rows.length === 0) break;
        const total = k.name === "sales" ? rows.reduce((a, x) => a + cents(String(x.r.total)), 0n) : 0n;
        const salesTotal = `${total / 10000n}.${(total % 10000n).toString().padStart(4, "0").slice(0, 2)}`;
        const err = await send({ [k.name]: rows.map((x) => x.r) }, salesTotal);
        if (err) return { ok: false, pushed, message: err };
        marks[k.name] = rows[rows.length - 1]!.mk; await saveMarks(db, marks); pushes++; pushed += rows.length;
        if (rows.length < BATCH) break;
      }
    }
    await noteResult(db, true, null);
    return { ok: true, pushed, message: pushed === 0 ? "Everything is already in the cloud." : `Sent ${pushed} record${pushed === 1 ? "" : "s"}.` };
  } finally { running = false; }
}

export type SyncStatus = { configured: boolean; installId: string | null; lastPushAt: Date | null; lastOkAt: Date | null; lastError: string | null; waiting: number };
/** For Settings: how many records are still waiting to be sent. */
export async function syncStatus(db: Db, configured: boolean): Promise<SyncStatus> {
  const bid = await businessId(db);
  if (!bid) return { configured, installId: null, lastPushAt: null, lastOkAt: null, lastError: null, waiting: 0 };
  const st = await state(db);
  let waiting = 0;
  for (const w of WHOLE) {
    const rows = (await db.$queryRawUnsafe<{ r: unknown }[]>(w.sql, bid)).map((x) => x.r);
    if (rows.length > 0 && hash(rows) !== (st.marks ?? {})[w.markKey]) waiting += rows.length;
  }
  for (const k of KINDS) {
    const w = where(k, (st.marks ?? {})[k.name], 2, 0);
    const [c] = await db.$queryRawUnsafe<{ n: number }[]>(`select count(*)::int as n from ${k.from} where ${w.sql}`, bid, ...w.params);
    waiting += c?.n ?? 0;
  }
  return { configured, installId: st.install_id, lastPushAt: st.last_push_at, lastOkAt: st.last_ok_at, lastError: st.last_error, waiting };
}

// ---- the token and the address (this computer only)
const tokenFile = () => path.join(localConfig().dir, "sync.json");
export const readSyncToken = (): string | null => { try { const t = JSON.parse(fs.readFileSync(tokenFile(), "utf8"))?.token; return typeof t === "string" && t.length >= 20 ? t : null; } catch { return null; } };
export function saveSyncToken(token: string | null) {
  const f = tokenFile();
  if (token === null) { try { fs.rmSync(f); } catch { /* none */ } return; }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + ".tmp", JSON.stringify({ token }), { mode: 0o600 }); fs.renameSync(f + ".tmp", f);
}
export function syncUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const direct = (env.SYNC_URL ?? "").trim();
  if (direct) return direct;
  const c = localConfig(env).checkInUrl;
  return c && /\/licences\/check-in\/?$/.test(c) ? c.replace(/\/licences\/check-in\/?$/, "/sync/push") : null;
}

export const httpPush = (url: string, token: string): PushFn => async (body) => {
  try {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    const json: any = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true, data: json?.data };
    return { ok: false, status: res.status, message: String(json?.message ?? `The cloud answered ${res.status}.`) };
  } catch { return { ok: false, status: 0, message: "No internet connection", network: true }; }
};

/** Background loop: a round every 2 minutes while a token is saved, backing off (up to about 30 minutes) while the cloud is unreachable or refusing. */
export function startSyncLoop(db: Db) {
  let skip = 0, fails = 0;
  const tick = async () => {
    if (skip > 0) { skip--; return; }
    const token = readSyncToken(), url = syncUrl();
    if (!token || !url) return;
    try {
      const r = await runSync(db, httpPush(url, token));
      fails = r.ok ? 0 : fails + 1;
    } catch { fails++; }
    skip = fails === 0 ? 0 : Math.min(2 ** fails, 15) - 1;
  };
  setTimeout(() => void tick(), 30_000).unref();
  setInterval(() => void tick(), 120_000).unref();
}
