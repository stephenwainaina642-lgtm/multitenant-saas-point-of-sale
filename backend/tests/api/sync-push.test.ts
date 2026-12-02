import { describe, it, expect, beforeAll } from "vitest";
import crypto from "node:crypto";
import { query, resetData } from "../support/db.js";
import { api } from "../support/http.js";
import { registerTenant, type Tenant } from "../support/seed.js";
import { hashSyncToken } from "../../src/sync/sync.service.js";

const id = () => crypto.randomUUID();
const TOKEN = "nxs_" + crypto.randomBytes(24).toString("base64url");
const INSTALL = id();
const T0 = "2026-12-01T08:00:00.000Z";

let mirror: Tenant;
let licenceId: string;

async function link(token: string, licenceStatus = "active") {
  const [l] = await query<{ id: string }>(
    `insert into platform_licences (customer_name, device_id, status, revoked_at) values ('Shop', $1, $2::varchar, case when $2::varchar = 'revoked' then now() end) returning id`,
    [`DEVICE-${crypto.randomBytes(8).toString("hex")}`, licenceStatus]
  );
  await query(`insert into sync_links (licence_id, business_id, token_hash) values ($1, $2, $3)`, [l!.id, mirror.businessId, hashSyncToken(token)]);
  return l!.id;
}
const push = (entities: Record<string, any[]>, extra: Record<string, unknown> = {}, token = TOKEN, install = INSTALL) => {
  const counts = Object.fromEntries(Object.entries(entities).map(([k, v]) => [k, v.length]));
  const salesTotal = ((entities.sales ?? []).reduce((a, s) => a + Math.round(Number(s.total) * 100), 0) / 100).toFixed(2);
  return api("POST", "/sync/push", { headers: { authorization: `Bearer ${token}` }, body: { installId: install, entities, check: { counts, salesTotal }, ...extra } });
};
const count = async (table: string) => Number((await query<{ n: string }>(`select count(*)::int as n from ${table} where business_id = $1`, [mirror.businessId]))[0]!.n);

// One small shop's records, with their permanent ids.
const ids = { staff: id(), cat: id(), main: id(), prod: id(), cust: id(), sale: id(), pay: id(), mov: id(), exp: id(), stock: id(), tax: id() };
const base = () => ({
  staff: [{ id: ids.staff, name: "Wanjiru Cashier" }],
  categories: [{ id: ids.cat, name: "Women perfumes", description: null, isActive: true, createdAt: T0, updatedAt: T0 }],
  branches: [{ id: ids.main, name: "Town shop", address: null, phone: null, isMain: true, isActive: true, createdAt: T0, updatedAt: T0 }],
  taxRates: [{ id: ids.tax, code: "ZERO2", name: "Special", rate: "8", createdAt: T0 }],
  products: [{ id: ids.prod, categoryId: ids.cat, name: "Rose Oud", sku: "RO1", barcode: null, description: null, costPrice: "1500", sellingPrice: "2500", wholesalePrice: null, unitOfMeasure: "piece", taxClass: "standard", stockQuantity: "8", minimumStock: "2", isActive: true, tracksStock: true, isAvailable: true, createdAt: T0, updatedAt: T0 }],
  customers: [{ id: ids.cust, name: "Amina", phone: "0711000000", email: null, address: null, taxNumber: null, creditLimit: "0", balance: "0", notes: null, isActive: true, createdAt: T0, updatedAt: T0 }],
  sales: [{ id: ids.sale, branchId: ids.main, customerId: ids.cust, salespersonId: ids.staff, receiptNumber: "RCT-0001", saleDate: T0, offlineSoldAt: null, subtotal: "5000", discount: "0", tax: "0", total: "5000", pricesIncludeVat: false, amountPaid: "5000", balanceDue: "0", paymentStatus: "paid", status: "completed", channel: "walk_in", notes: null, createdAt: T0, updatedAt: T0,
    items: [{ productId: ids.prod, quantity: "2", unitPrice: "2500", costPrice: "1500", discount: "0", tax: "0", total: "5000", taxClass: "standard", taxRate: "0", createdAt: T0 }] }],
  payments: [{ id: ids.pay, saleId: ids.sale, amount: "5000", method: "cash", reference: null, paymentDate: T0, notes: null, createdBy: ids.staff, createdAt: T0 }],
  inventoryMovements: [{ id: ids.mov, branchId: ids.main, productId: ids.prod, type: "OUT", quantity: "2", reference: "RCT-0001", notes: null, createdAt: T0 }],
  expenses: [{ id: ids.exp, branchId: ids.main, category: "Rent", description: null, amount: "1000", expenseDate: T0, paymentMethod: "cash", reference: null, notes: null, createdAt: T0, updatedAt: T0 }],
  branchStock: [{ id: ids.stock, branchId: ids.main, productId: ids.prod, quantity: "8", updatedAt: T0 }],
});

describe("cloud sync: receiving a shop's push", () => {
  beforeAll(async () => {
    await resetData();
    mirror = await registerTenant("Mirror Shop");
    licenceId = await link(TOKEN);
  }, 60_000);

  it("refuses a missing, wrong or withdrawn token, and saves nothing", async () => {
    expect((await api("POST", "/sync/push", { body: { entities: {} } })).status).toBe(401);
    expect((await push(base(), {}, "nxs_" + crypto.randomBytes(24).toString("base64url"))).status).toBe(401);
    expect(await count("sales")).toBe(0);
  });

  it("saves a whole shop in dependency order, with the shop's own ids", async () => {
    const r = await push(base());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.accepted).toMatchObject({ staff: 1, categories: 1, branches: 1, products: 1, sales: 1, payments: 1, branchStock: 1 });
    expect(await count("sales")).toBe(1);
    expect(await count("payments")).toBe(1);
    const [s] = await query<any>(`select public_id::text, total::text, salesperson_id from sales where business_id = $1`, [mirror.businessId]);
    expect(s.public_id).toBe(ids.sale);
    expect(s.total).toBe("5000.00");
    expect(s.salesperson_id).not.toBeNull();
    expect(Number((await query<any>(`select count(*)::int n from sale_items where sale_id = (select id from sales where public_id = $1)`, [ids.sale]))[0].n)).toBe(1);
    // the shop's own branch took over the mirror's empty Main: still exactly one branch, one main
    const branches = await query<any>(`select public_id::text, name, is_main from branches where business_id = $1`, [mirror.businessId]);
    expect(branches).toEqual([{ public_id: ids.main, name: "Town shop", is_main: true }]);
    const [stock] = await query<any>(`select quantity::text from branch_stock where business_id = $1`, [mirror.businessId]);
    expect(stock.quantity).toBe("8.000");
  });

  it("pushing the same records again creates no duplicates", async () => {
    const before = { sales: await count("sales"), payments: await count("payments"), movements: await count("inventory_movements"), products: await count("products"), users: (await query<any>(`select count(*)::int n from users`))[0].n };
    const r = await push(base());
    expect(r.status).toBe(200);
    expect({ sales: await count("sales"), payments: await count("payments"), movements: await count("inventory_movements"), products: await count("products"), users: (await query<any>(`select count(*)::int n from users`))[0].n }).toEqual(before);
    expect(Number((await query<any>(`select count(*)::int n from sale_items`))[0].n)).toBe(1);
  });

  it("applies later changes to records that may change, and to a sale's payment status, but never its totals", async () => {
    const b = base();
    b.products[0]!.sellingPrice = "2700";
    b.products[0]!.updatedAt = "2026-12-02T08:00:00.000Z";
    b.sales[0]!.status = "voided";
    const r = await push({ products: b.products, sales: b.sales });
    expect(r.status).toBe(200);
    expect((await query<any>(`select selling_price::text p from products where public_id = $1`, [ids.prod]))[0].p).toBe("2700.00");
    expect((await query<any>(`select status from sales where public_id = $1`, [ids.sale]))[0].status).toBe("voided");
  });

  it("refuses to overwrite a sale that arrives with a different total, and lists it as a difference", async () => {
    const b = base();
    b.sales[0]!.total = "4000"; b.sales[0]!.subtotal = "4000";
    const r = await push({ sales: b.sales });
    expect(r.status).toBe(200);
    expect(r.body.data.skippedDifferences).toBe(1);
    expect((await query<any>(`select total::text t from sales where public_id = $1`, [ids.sale]))[0].t).toBe("5000.00");
    const d = await query<any>(`select entity, status from sync_differences where business_id = $1`, [mirror.businessId]);
    expect(d).toEqual([{ entity: "sales", status: "open" }]);
    await push({ sales: b.sales }); // the same difference is not listed twice
    expect((await query<any>(`select count(*)::int n from sync_differences`))[0].n).toBe(1);
  });

  it("an altered payment amount is also refused and listed", async () => {
    const b = base();
    b.payments[0]!.amount = "1";
    const r = await push({ payments: b.payments });
    expect(r.body.data.skippedDifferences).toBe(1);
    expect((await query<any>(`select amount::text a from payments where public_id = $1`, [ids.pay]))[0].a).toBe("5000.00");
  });

  it("a cut or altered request is refused: counts and sale totals must match what the shop said", async () => {
    const b = base();
    const cut = await api("POST", "/sync/push", { headers: { authorization: `Bearer ${TOKEN}` }, body: { installId: INSTALL, entities: { sales: [{ ...b.sales[0], id: id(), receiptNumber: "X1" }] }, check: { counts: { sales: 2 }, salesTotal: "5000.00" } } });
    expect(cut.status).toBe(400);
    const wrongSum = await api("POST", "/sync/push", { headers: { authorization: `Bearer ${TOKEN}` }, body: { installId: INSTALL, entities: { sales: [{ ...b.sales[0], id: id(), receiptNumber: "X2" }] }, check: { counts: { sales: 1 }, salesTotal: "1.00" } } });
    expect(wrongSum.status).toBe(400);
    expect(await count("sales")).toBe(1);
  });

  it("one bad record rolls the whole push back", async () => {
    const b = base();
    const good = { ...b.categories[0]!, id: id(), name: "Should not be saved" };
    const badSale = { ...b.sales[0]!, id: id(), receiptNumber: "X3", branchId: id() }; // branch that was never synced
    const r = await push({ categories: [good], sales: [badSale] });
    expect(r.status).toBe(400);
    expect(await count("categories")).toBe(1);
    expect(r.body.message).toMatch(/branch/);
  });

  it("a record the database rules refuse gives a clear 422 and saves nothing from that push", async () => {
    const b = base();
    const good = { ...b.categories[0]!, id: id(), name: "Also not saved" };
    const r = await push({ categories: [good], inventoryMovements: [{ ...b.inventoryMovements[0]!, id: id(), type: "sale" }] });
    expect(r.status).toBe(422);
    expect(r.body.message).toMatch(/refused a record/);
    expect(await count("categories")).toBe(1);
  });

  it("a record that belongs to another business is refused", async () => {
    const other = await registerTenant("Other Shop");
    const [c] = await query<any>(`insert into categories (business_id, name) values ($1, 'Theirs') returning public_id::text`, [other.businessId]);
    const r = await push({ categories: [{ id: c.public_id, name: "Mine now", description: null, isActive: true, createdAt: T0, updatedAt: T0 }] });
    expect(r.status).toBe(400);
    expect((await query<any>(`select name from categories where public_id = $1`, [c.public_id]))[0].name).toBe("Theirs");
  });

  it("shop staff arrive as name-only placeholders that cannot sign in and carry no password", async () => {
    const [u] = await query<any>(`select u.email, u.password_hash, u.is_active, bu.is_active as m_active from users u join business_users bu on bu.user_id = u.id where u.email like 'sync-%'`);
    expect(u).toMatchObject({ password_hash: "!", is_active: false, m_active: false });
    const login = await api("POST", "/auth/login", { body: { email: u.email, password: "!" } });
    expect(login.status).toBeGreaterThanOrEqual(400);
  });

  it("a different installation cannot use the same token", async () => {
    const r = await push({ categories: [] }, {}, TOKEN, id());
    expect(r.status).toBe(409);
  });

  it("a withdrawn licence stops syncing", async () => {
    await query(`update platform_licences set status = 'revoked', revoked_at = now() where id = $1`, [licenceId]);
    const r = await push(base());
    expect(r.status).toBe(403);
    await query(`update platform_licences set status = 'active', revoked_at = null where id = $1`, [licenceId]);
    expect((await push({ categories: [] })).status).toBe(200);
  });

  it("a revoked link stops syncing", async () => {
    await query(`update sync_links set status = 'revoked', revoked_at = now() where business_id = $1`, [mirror.businessId]);
    expect((await push(base())).status).toBe(401);
    await query(`update sync_links set status = 'active', revoked_at = null where business_id = $1`, [mirror.businessId]);
  });

  it("takes a 500-record backfill quickly and refuses more than 500", async () => {
    const b = base();
    const many = Array.from({ length: 500 }, (_v, i) => ({ ...b.customers[0]!, id: id(), name: `Customer ${i}`, phone: null }));
    const t = Date.now();
    const ok = await push({ customers: many });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(Date.now() - t).toBeLessThan(5000);
    const tooMany = Array.from({ length: 501 }, (_v, i) => ({ ...b.customers[0]!, id: id(), name: `C ${i}` }));
    expect((await push({ customers: tooMany })).status).toBe(413);
    expect(await count("customers")).toBe(501);
  });

  it("records last push, rows received and the last error on the link", async () => {
    const [l] = await query<any>(`select install_id::text, last_ok_at, records_received::int rr, last_error from sync_links where business_id = $1`, [mirror.businessId]);
    expect(l.install_id).toBe(INSTALL);
    expect(l.last_ok_at).not.toBeNull();
    expect(l.rr).toBeGreaterThan(500);
  });
});
