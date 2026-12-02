import crypto from "node:crypto";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";

/**
 * Cloud side of shop-to-cloud sync (Phase A, one-way push). See docs/cloud-sync-design.md.
 * Written as raw SQL on purpose: every row is matched by its permanent public_id, so pushing the same record twice never duplicates it,
 * and a whole request is ONE transaction (a cut or invalid request changes nothing).
 * Safety rules enforced here: writes only ever go to the one mirror business linked to the token; sales, payments, refunds and
 * stock movements are append-only (a changed money figure is refused and listed as a "difference", never overwritten); nothing is deleted.
 */

export const MAX_ROWS_PER_PUSH = 500;
export const hashSyncToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

type FieldType = "text" | "num" | "ts" | "bool" | "int";
type Field = { j: string; c: string; t: FieldType; req?: boolean; max?: number };
type Ref = { j: string; c: string; to: "categories" | "branches" | "customers" | "products" | "sales" | "staff"; req?: boolean };
type Entity = {
  table: string;
  fields: Field[];
  refs?: Ref[];
  /** Columns a later push may change. Absent = append-only: an existing record is never touched. */
  mutable?: string[];
  /** Money/quantity columns that must match an existing record; a mismatch is a difference, the record is left alone. */
  guard?: string[];
};

const SQL_TYPE: Record<FieldType, string> = { text: "text", num: "numeric", ts: "timestamptz", bool: "boolean", int: "integer" };
const f = (j: string, t: FieldType, o: Partial<Field> = {}): Field => ({ j, c: j.replace(/[A-Z]/g, (m) => "_" + m.toLowerCase()), t, ...o });

/** Dependency order: a record's parents are always saved before it. */
export const ENTITY_ORDER = ["staff", "categories", "branches", "taxRates", "products", "customers", "sales", "payments", "refunds", "inventoryMovements", "expenses", "branchStock"] as const;
type EntityName = (typeof ENTITY_ORDER)[number];

const ENTITIES: Record<Exclude<EntityName, "staff" | "branchStock">, Entity> = {
  categories: { table: "categories", fields: [f("name", "text", { req: true, max: 150 }), f("description", "text"), f("isActive", "bool", { req: true }), f("createdAt", "ts", { req: true }), f("updatedAt", "ts", { req: true })], mutable: ["name", "description", "is_active", "updated_at"] },
  branches: { table: "branches", fields: [f("name", "text", { req: true, max: 120 }), f("address", "text"), f("phone", "text", { max: 50 }), f("isMain", "bool", { req: true }), f("isActive", "bool", { req: true }), f("createdAt", "ts", { req: true }), f("updatedAt", "ts", { req: true })], mutable: ["name", "address", "phone", "is_active", "updated_at"] },
  taxRates: { table: "tax_rates", fields: [f("code", "text", { req: true, max: 20 }), f("name", "text", { req: true, max: 60 }), f("rate", "num", { req: true }), f("createdAt", "ts", { req: true })], mutable: ["name", "rate"] },
  products: {
    table: "products",
    fields: [f("name", "text", { req: true, max: 255 }), f("sku", "text", { max: 100 }), f("barcode", "text", { max: 100 }), f("description", "text"), f("costPrice", "num", { req: true }), f("sellingPrice", "num", { req: true }), f("wholesalePrice", "num"), f("unitOfMeasure", "text", { req: true, max: 50 }), f("taxClass", "text", { req: true, max: 20 }), f("stockQuantity", "num", { req: true }), f("minimumStock", "num", { req: true }), f("isActive", "bool", { req: true }), f("tracksStock", "bool", { req: true }), f("isAvailable", "bool", { req: true }), f("createdAt", "ts", { req: true }), f("updatedAt", "ts", { req: true })],
    refs: [{ j: "categoryId", c: "category_id", to: "categories" }],
    // stock_quantity is the total of branch_stock (a database rule): it follows the pushed branch stock, never set directly on update.
    mutable: ["category_id", "name", "sku", "barcode", "description", "cost_price", "selling_price", "wholesale_price", "unit_of_measure", "tax_class", "minimum_stock", "is_active", "tracks_stock", "is_available", "updated_at"],
  },
  customers: {
    table: "customers",
    fields: [f("name", "text", { req: true, max: 255 }), f("phone", "text", { max: 50 }), f("email", "text", { max: 255 }), f("address", "text"), f("taxNumber", "text", { max: 100 }), f("creditLimit", "num", { req: true }), f("balance", "num", { req: true }), f("notes", "text"), f("isActive", "bool", { req: true }), f("createdAt", "ts", { req: true }), f("updatedAt", "ts", { req: true })],
    mutable: ["name", "phone", "email", "address", "tax_number", "credit_limit", "balance", "notes", "is_active", "updated_at"],
  },
  sales: {
    table: "sales",
    fields: [f("receiptNumber", "text", { req: true, max: 100 }), f("saleDate", "ts", { req: true }), f("offlineSoldAt", "ts"), f("subtotal", "num", { req: true }), f("discount", "num", { req: true }), f("tax", "num", { req: true }), f("total", "num", { req: true }), f("pricesIncludeVat", "bool", { req: true }), f("amountPaid", "num", { req: true }), f("balanceDue", "num", { req: true }), f("paymentStatus", "text", { req: true, max: 50 }), f("status", "text", { req: true, max: 50 }), f("channel", "text", { req: true, max: 20 }), f("notes", "text"), f("createdAt", "ts", { req: true }), f("updatedAt", "ts", { req: true })],
    refs: [{ j: "branchId", c: "branch_id", to: "branches", req: true }, { j: "customerId", c: "customer_id", to: "customers" }, { j: "salespersonId", c: "salesperson_id", to: "staff" }],
    // Paying off a credit sale or voiding a sale legitimately changes these; the amounts the customer was charged never change.
    mutable: ["amount_paid", "balance_due", "payment_status", "status", "notes", "updated_at"],
    guard: ["subtotal", "discount", "tax", "total", "receipt_number"],
  },
  payments: {
    table: "payments",
    fields: [f("amount", "num", { req: true }), f("method", "text", { req: true, max: 50 }), f("reference", "text", { max: 100 }), f("paymentDate", "ts", { req: true }), f("notes", "text"), f("createdAt", "ts", { req: true })],
    refs: [{ j: "saleId", c: "sale_id", to: "sales", req: true }, { j: "createdBy", c: "created_by", to: "staff" }],
    guard: ["amount", "method"],
  },
  refunds: {
    table: "refunds",
    fields: [f("amount", "num", { req: true }), f("method", "text", { req: true, max: 50 }), f("reference", "text", { max: 255 }), f("reason", "text"), f("createdAt", "ts", { req: true })],
    refs: [{ j: "saleId", c: "sale_id", to: "sales", req: true }, { j: "createdBy", c: "created_by", to: "staff" }],
    guard: ["amount", "method"],
  },
  inventoryMovements: {
    table: "inventory_movements",
    fields: [f("type", "text", { req: true, max: 50 }), f("quantity", "num", { req: true }), f("reference", "text", { max: 100 }), f("notes", "text"), f("createdAt", "ts", { req: true })],
    refs: [{ j: "branchId", c: "branch_id", to: "branches", req: true }, { j: "productId", c: "product_id", to: "products", req: true }],
    guard: ["quantity", "type"],
  },
  expenses: {
    table: "expenses",
    fields: [f("category", "text", { req: true, max: 100 }), f("description", "text"), f("amount", "num", { req: true }), f("expenseDate", "ts", { req: true }), f("paymentMethod", "text", { max: 50 }), f("reference", "text", { max: 100 }), f("notes", "text"), f("createdAt", "ts", { req: true }), f("updatedAt", "ts", { req: true })],
    refs: [{ j: "branchId", c: "branch_id", to: "branches", req: true }],
    mutable: ["category", "description", "amount", "expense_date", "payment_method", "reference", "notes", "updated_at"],
  },
};

const SALE_ITEM_FIELDS: Field[] = [f("productId", "text", { req: true }), f("quantity", "num", { req: true }), f("unitPrice", "num", { req: true }), f("costPrice", "num", { req: true }), f("discount", "num", { req: true }), f("tax", "num", { req: true }), f("total", "num", { req: true }), f("taxClass", "text", { max: 20 }), f("taxRate", "num"), f("createdAt", "ts", { req: true })];

// ---- input checks. Anything unexpected is a 400 that names the entity and row, and nothing is saved.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUM = /^-?\d{1,12}(\.\d{1,4})?$/;
const bad = (where: string, what: string): never => { throw new AppError(400, `Sync rejected: ${where}: ${what}`); };
const uuid = (v: unknown, where: string, label: string) => (typeof v === "string" && UUID.test(v) ? v.toLowerCase() : bad(where, `${label} is not a valid id`));

function coerce(v: unknown, fld: Field, where: string): unknown {
  if (v === undefined || v === null) return fld.req ? bad(where, `${fld.j} is required`) : null;
  if (v === "") return fld.t === "text" ? (fld.req ? "" : null) : fld.req ? bad(where, `${fld.j} is required`) : null;
  switch (fld.t) {
    case "text": { if (typeof v !== "string") return bad(where, `${fld.j} must be text`); if (v.length > (fld.max ?? 5000)) return bad(where, `${fld.j} is too long`); return v; }
    case "num": { const s = typeof v === "number" ? String(v) : v; if (typeof s !== "string" || !NUM.test(s)) return bad(where, `${fld.j} is not a valid number`); return s; }
    case "int": { if (!Number.isInteger(v)) return bad(where, `${fld.j} must be a whole number`); return v; }
    case "bool": { if (typeof v !== "boolean") return bad(where, `${fld.j} must be true or false`); return v; }
    case "ts": { const d = new Date(String(v)); if (Number.isNaN(d.getTime()) || d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2100) return bad(where, `${fld.j} is not a valid date`); return d.toISOString(); }
  }
}

const cents = (s: string) => { const neg = s.startsWith("-"); const [a, b = ""] = s.replace("-", "").split("."); const n = BigInt(a || "0") * 10000n + BigInt((b + "0000").slice(0, 4)); return neg ? -n : n; };

type Row = Record<string, unknown> & { id: string };
type Parsed = { entity: EntityName; rows: Row[] };

function parseBody(body: any): { installId: string; parts: Parsed[]; rowCount: number } {
  if (!body || typeof body !== "object") bad("request", "body is missing");
  const installId = uuid(body.installId, "request", "installId");
  const ents = body.entities && typeof body.entities === "object" ? body.entities : bad("request", "entities is missing");
  const check = body.check && typeof body.check === "object" ? body.check : bad("request", "check totals are missing");
  for (const k of Object.keys(ents)) if (!(ENTITY_ORDER as readonly string[]).includes(k)) bad("request", `unknown record type "${k}"`);
  const parts: Parsed[] = [];
  let rowCount = 0;
  for (const name of ENTITY_ORDER) {
    const raw = ents[name];
    if (raw === undefined) continue;
    if (!Array.isArray(raw)) bad(name, "must be a list");
    const expected = check.counts?.[name];
    if (expected !== raw.length) bad(name, `${raw.length} records arrived but the shop said ${expected ?? "nothing"}: the request was cut or changed`);
    rowCount += raw.length;
    if (rowCount > MAX_ROWS_PER_PUSH) throw new AppError(413, `Sync rejected: at most ${MAX_ROWS_PER_PUSH} records per push`);
    const rows: Row[] = [];
    const seen = new Set<string>();
    raw.forEach((r: any, i: number) => {
      const where = `${name} #${i + 1}`;
      if (!r || typeof r !== "object") bad(where, "is not a record");
      const id = uuid(r.id, where, "id");
      if (seen.has(id)) bad(where, "appears twice in the same push");
      seen.add(id);
      rows.push({ ...r, id });
    });
    parts.push({ entity: name, rows });
  }
  return { installId, parts, rowCount };
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
const q = <T = any>(tx: Tx, sql: string, ...params: unknown[]) => tx.$queryRawUnsafe<T[]>(sql, ...params);

/** Look up the internal id of already-saved records by their public ids, within this one business. */
async function lookup(tx: Tx, businessId: bigint, to: Ref["to"], ids: string[]): Promise<Map<string, bigint>> {
  const m = new Map<string, bigint>();
  if (ids.length === 0) return m;
  const rows = to === "staff"
    ? await q<{ k: string; id: bigint }>(tx, `select substring(email from 6 for 36) as k, id from users where email = any($1::text[])`, ids.map((i) => `sync-${i}@sync.invalid`))
    : await q<{ k: string; id: bigint }>(tx, `select public_id::text as k, id from ${to} where business_id = $1 and public_id = any($2::uuid[])`, businessId, ids);
  for (const r of rows) m.set(r.k, BigInt(r.id));
  return m;
}

export type PushResult = { accepted: Record<string, number>; skippedDifferences: number };

async function savePush(tx: Tx, businessId: bigint, parts: Parsed[], check: any): Promise<PushResult> {
  await q(tx, `select pg_advisory_xact_lock(7001, $1::int)::text as l`, Number(businessId % 2147483647n));
  const accepted: Record<string, number> = {};
  let differences = 0;

  for (const { entity, rows } of parts) {
    accepted[entity] = rows.length;
    if (rows.length === 0) continue;

    if (entity === "staff") { await saveStaff(tx, businessId, rows); continue; }
    if (entity === "branchStock") { await saveBranchStock(tx, businessId, rows); continue; }
    const spec = ENTITIES[entity];

    // 1) validate + coerce the columns
    const clean = rows.map((r, i) => {
      const where = `${entity} #${i + 1}`;
      const o: Record<string, unknown> = { id: r.id };
      for (const fld of spec.fields) o[fld.c] = coerce(r[fld.j], fld, where);
      return o;
    });

    // 2) turn parent public ids into this business's internal ids
    for (const ref of spec.refs ?? []) {
      const ids = new Set<string>();
      rows.forEach((r, i) => { const v = r[ref.j]; if (v !== undefined && v !== null) ids.add(uuid(v, `${entity} #${i + 1}`, ref.j)); });
      const found = await lookup(tx, businessId, ref.to, [...ids]);
      rows.forEach((r, i) => {
        const v = r[ref.j];
        if (v === undefined || v === null) { if (ref.req) bad(`${entity} #${i + 1}`, `${ref.j} is required`); clean[i]![ref.c] = null; return; }
        const internal = found.get(String(v).toLowerCase());
        if (internal === undefined) bad(`${entity} #${i + 1}`, `${ref.j} points to a ${ref.to === "staff" ? "staff member" : ref.to.replace(/s$/, "")} that has not been synced yet`);
        clean[i]![ref.c] = String(internal);
      });
    }

    // 3) public ids that already belong to another business are never touched
    const ids = clean.map((c) => c.id as string);
    const foreign = await q(tx, `select public_id from ${spec.table} where public_id = any($1::uuid[]) and business_id <> $2 limit 1`, ids, businessId);
    if (foreign.length > 0) bad(entity, "a record belongs to a different business and was refused");

    if (entity === "branches") await adoptEmptyBranches(tx, businessId, clean);

    // 4) records that exist with different money/quantity are kept as they are and listed for the super admin
    let toSave = clean;
    if (spec.guard) {
      const cols = [...spec.fields.map((x) => x.c), ...(spec.refs ?? []).map((x) => x.c)];
      const recordset = cols.map((c) => `${c} ${recordType(spec, c)}`).join(", ");
      const cond = spec.guard.map((c) => `t.${c} is distinct from r.${c}`).join(" or ");
      const clash = await q<{ id: string; cloud: unknown }>(tx, `select r.id::text as id, to_jsonb(t) - 'id' - 'business_id' as cloud from jsonb_to_recordset($1::jsonb) as r(id uuid, ${recordset}) join ${spec.table} t on t.public_id = r.id where t.business_id = $2 and (${cond})`, JSON.stringify(clean), businessId);
      if (clash.length > 0) {
        const bad_ids = new Set(clash.map((c) => c.id));
        for (const c of clash) {
          const shop = clean.find((x) => x.id === c.id);
          const open = await q(tx, `select 1 from sync_differences where business_id = $1 and record_public_id = $2::uuid and entity = $3 and status = 'open'`, businessId, c.id, entity);
          if (open.length === 0) await tx.$executeRawUnsafe(`insert into sync_differences (business_id, entity, record_public_id, reason, shop_values, cloud_values) values ($1, $2, $3::uuid, $4, $5::jsonb, $6::jsonb)`, businessId, entity, c.id, "The shop sent different figures for a record the cloud already holds; the cloud copy was not changed.", JSON.stringify(shop), JSON.stringify(c.cloud));
        }
        differences += clash.length;
        toSave = clean.filter((c) => !bad_ids.has(c.id as string));
        accepted[entity] = toSave.length;
      }
    }
    if (toSave.length === 0) continue;

    // 5) save: new records are inserted; existing ones are updated only in the columns allowed to change
    const cols = [...spec.fields.map((x) => x.c), ...(spec.refs ?? []).map((x) => x.c)];
    const recordset = cols.map((c) => `${c} ${recordType(spec, c)}`).join(", ");
    const update = spec.mutable ? `do update set ${spec.mutable.map((c) => `${c} = excluded.${c}`).join(", ")} where ${spec.table}.business_id = excluded.business_id` : "do nothing";
    await tx.$executeRawUnsafe(
      `insert into ${spec.table} (public_id, business_id, ${cols.join(", ")}) select r.id, $2, ${cols.map((c) => `r.${c}`).join(", ")} from jsonb_to_recordset($1::jsonb) as r(id uuid, ${recordset}) on conflict (public_id) ${update}`,
      JSON.stringify(toSave), businessId
    );

    if (entity === "sales") await saveSaleItems(tx, businessId, rows.filter((r) => toSave.some((s) => s.id === r.id)));
  }

  // Money check: the sale totals the shop says it sent equal the ones that arrived.
  const salesPart = parts.find((p) => p.entity === "sales");
  const arrived = (salesPart?.rows ?? []).reduce((a, r) => a + cents(String(r.total ?? "0")), 0n);
  const said = typeof check.salesTotal === "string" && NUM.test(check.salesTotal) ? cents(check.salesTotal) : 0n;
  if (salesPart && salesPart.rows.length > 0 && arrived !== said) bad("sales", "the sale totals that arrived do not match what the shop said it sent: nothing was saved");
  return { accepted, skippedDifferences: differences };
}

function recordType(spec: Entity, col: string): string {
  const fld = spec.fields.find((x) => x.c === col);
  return fld ? SQL_TYPE[fld.t] : "bigint";
}

async function saveStaff(tx: Tx, businessId: bigint, rows: Row[]) {
  const [role] = await q<{ id: bigint }>(tx, `select id from roles where business_id = $1 or business_id is null order by (business_id is null), (name = 'Cashier') desc, id limit 1`, businessId);
  if (!role) throw new AppError(409, "Sync rejected: the cloud copy of this shop has no staff roles yet");
  rows.forEach((r, i) => { if (typeof r.name !== "string" || r.name.trim() === "" || r.name.length > 255) bad(`staff #${i + 1}`, "name is required"); });
  // Name-only placeholders: no password anyone could use, not active, cannot sign in. They exist so cloud reports can say who sold.
  await tx.$executeRawUnsafe(
    `insert into users (name, email, password_hash, is_active) select r.name, 'sync-' || r.id || '@sync.invalid', '!', false from jsonb_to_recordset($1::jsonb) as r(id uuid, name text) on conflict (email) do update set name = excluded.name`,
    JSON.stringify(rows.map((r) => ({ id: r.id, name: String(r.name).trim() })))
  );
  await tx.$executeRawUnsafe(
    `insert into business_users (business_id, user_id, role_id, is_active) select $2, u.id, $3, false from jsonb_to_recordset($1::jsonb) as r(id uuid) join users u on u.email = 'sync-' || r.id || '@sync.invalid' on conflict (business_id, user_id) do nothing`,
    JSON.stringify(rows.map((r) => ({ id: r.id }))), businessId, role.id
  );
}

/** The mirror starts with an empty "Main" branch of its own. If the shop's branch matches it (same name, or both are the main one) and nothing uses it yet, the shop's branch takes its place instead of becoming a second one. */
async function adoptEmptyBranches(tx: Tx, businessId: bigint, clean: Record<string, unknown>[]) {
  const mine = await q<{ id: bigint; public_id: string; name: string; is_main: boolean; used: boolean }>(tx, `select b.id, b.public_id::text, b.name, b.is_main, (exists(select 1 from sales s where s.branch_id = b.id) or exists(select 1 from branch_stock x where x.branch_id = b.id) or exists(select 1 from inventory_movements m where m.branch_id = b.id) or exists(select 1 from expenses e where e.branch_id = b.id)) as used from branches b where b.business_id = $1`, businessId);
  for (const c of clean) {
    if (mine.some((m) => m.public_id === c.id)) continue;
    const spot = mine.find((m) => !m.used && !clean.some((x) => x.id === m.public_id) && ((c.is_main === true && m.is_main) || m.name.toLowerCase() === String(c.name).toLowerCase()));
    if (spot) { await tx.$executeRawUnsafe(`update branches set public_id = $1::uuid, name = $2, is_main = $3 where id = $4`, c.id, `__moving_${spot.id}`, c.is_main === true, spot.id); spot.public_id = String(c.id); }
  }
}

async function saveSaleItems(tx: Tx, businessId: bigint, sales: Row[]) {
  const items: Record<string, unknown>[] = [];
  const wanted = new Set<string>();
  sales.forEach((s, i) => {
    const list = s.items === undefined ? [] : s.items;
    if (!Array.isArray(list)) bad(`sales #${i + 1}`, "items must be a list");
    (list as any[]).forEach((it, k) => {
      const where = `sales #${i + 1} item #${k + 1}`;
      const o: Record<string, unknown> = { saleId: s.id };
      for (const fld of SALE_ITEM_FIELDS) o[fld.j] = coerce(it?.[fld.j], fld, where);
      o.productId = uuid(it?.productId, where, "productId");
      wanted.add(o.productId as string);
      items.push(o);
    });
  });
  if (items.length === 0) return;
  const found = await lookup(tx, businessId, "products", [...wanted]);
  for (const it of items) {
    const id = found.get(it.productId as string);
    if (id === undefined) bad("sales", "a sale line points to a product that has not been synced yet");
    it.productId = String(id);
  }
  // Lines are saved once, with the sale. A sale that already has its lines is left exactly as it is.
  await tx.$executeRawUnsafe(
    `insert into sale_items (sale_id, product_id, quantity, unit_price, cost_price, discount, tax, total, tax_class, tax_rate, created_at)
     select s.id, i."productId", i.quantity, i."unitPrice", i."costPrice", i.discount, i.tax, i.total, i."taxClass", i."taxRate", i."createdAt"
       from jsonb_to_recordset($1::jsonb) as i("saleId" uuid, "productId" bigint, quantity numeric, "unitPrice" numeric, "costPrice" numeric, discount numeric, tax numeric, total numeric, "taxClass" text, "taxRate" numeric, "createdAt" timestamptz)
       join sales s on s.public_id = i."saleId" and s.business_id = $2
      where not exists (select 1 from sale_items x where x.sale_id = s.id)`,
    JSON.stringify(items), businessId
  );
}

async function saveBranchStock(tx: Tx, businessId: bigint, rows: Row[]) {
  const clean = rows.map((r, i) => {
    const where = `branchStock #${i + 1}`;
    return { branchId: uuid(r.branchId, where, "branchId"), productId: uuid(r.productId, where, "productId"), quantity: coerce(r.quantity, f("quantity", "num", { req: true }), where), updatedAt: coerce(r.updatedAt, f("updatedAt", "ts", { req: true }), where) };
  });
  const branches = await lookup(tx, businessId, "branches", [...new Set(clean.map((c) => c.branchId))]);
  const products = await lookup(tx, businessId, "products", [...new Set(clean.map((c) => c.productId))]);
  const out = clean.map((c, i) => {
    const b = branches.get(c.branchId), p = products.get(c.productId);
    if (b === undefined || p === undefined) bad(`branchStock #${i + 1}`, "points to a branch or product that has not been synced yet");
    // The cloud refuses a negative branch count; a shop with legacy negative stock shows 0 here (the movements still carry the truth).
    const qty = String(c.quantity).startsWith("-") ? "0" : c.quantity;
    return { id: rows[i]!.id, branchId: String(b), productId: String(p), quantity: qty, updatedAt: c.updatedAt };
  });
  await tx.$executeRawUnsafe(
    `insert into branch_stock (public_id, business_id, branch_id, product_id, quantity, updated_at)
     select r.id, $2, r."branchId", r."productId", r.quantity, r."updatedAt" from jsonb_to_recordset($1::jsonb) as r(id uuid, "branchId" bigint, "productId" bigint, quantity numeric, "updatedAt" timestamptz)
     on conflict (branch_id, product_id) do update set quantity = excluded.quantity, updated_at = excluded.updated_at`,
    JSON.stringify(out), businessId
  );
}

// ---- entry point used by the route
export type Link = { id: bigint; businessId: bigint; installId: string | null };

/** The token must belong to an active link whose licence has not been withdrawn or run out. Every failure looks the same to the caller. */
export async function authenticate(token: string | undefined): Promise<Link> {
  const refused = new AppError(401, "This sync token is not valid");
  if (!token || token.length < 20 || token.length > 200) throw refused;
  const [row] = await prisma.$queryRawUnsafe<{ id: bigint; business_id: bigint; install_id: string | null; l_status: string; kind: string; term_ends_at: Date | null; grace_days: number }[]>(
    `select s.id, s.business_id, s.install_id::text, l.status as l_status, l.kind, l.term_ends_at, l.grace_days from sync_links s join platform_licences l on l.id = s.licence_id where s.token_hash = $1 and s.status = 'active'`, hashSyncToken(token));
  if (!row) throw refused;
  if (row.l_status !== "active") throw new AppError(403, "This licence has been withdrawn. Please contact nexaPOS.");
  if (row.kind === "term" && row.term_ends_at && row.term_ends_at.getTime() + row.grace_days * 86_400_000 < Date.now()) throw new AppError(403, "This licence has expired. Syncing resumes when it is renewed.");
  return { id: BigInt(row.id), businessId: BigInt(row.business_id), installId: row.install_id };
}

export async function receivePush(link: Link, body: unknown): Promise<PushResult> {
  const { installId, parts } = parseBody(body);
  if (link.installId && link.installId !== installId) throw new AppError(409, "This sync token is already used by a different installation. Ask nexaPOS to reset it if the shop computer was replaced.");
  try {
    const result = await prisma.$transaction((tx) => savePush(tx, link.businessId, parts, (body as any).check), { timeout: 60_000, maxWait: 10_000 });
    const n = Object.values(result.accepted).reduce((a, b) => a + b, 0);
    await prisma.$executeRawUnsafe(`update sync_links set install_id = coalesce(install_id, $2::uuid), last_push_at = now(), last_ok_at = now(), last_error = null, records_received = records_received + $3 where id = $1`, link.id, installId, n);
    return result;
  } catch (e) {
    // A database rule refused a row (check, unique, foreign key): say which rule, so the shop's records can be fixed. Nothing was saved.
    const pg = (e as any)?.meta?.driverAdapterError?.cause;
    if (!(e instanceof AppError) && pg && ["23514", "23505", "23503", "22P02", "22003"].includes(String(pg.originalCode))) {
      e = new AppError(422, `Sync rejected: the cloud database refused a record (${pg.originalMessage ?? "rule violated"}). Nothing from this push was saved.`);
    }
    const msg = e instanceof AppError ? e.message : "The cloud could not save this push";
    await prisma.$executeRawUnsafe(`update sync_links set last_push_at = now(), last_error = $2 where id = $1`, link.id, msg.slice(0, 300)).catch(() => undefined);
    throw e;
  }
}
