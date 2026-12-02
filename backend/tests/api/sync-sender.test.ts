import { describe, it, expect, beforeAll, afterAll } from "vitest";
import crypto from "node:crypto";
import pg from "pg";
import { applyMigrations, query, resetData } from "../support/db.js";
import { api } from "../support/http.js";
import { loadTestConfig } from "../support/env.js";
import { registerTenant, type Tenant } from "../support/seed.js";
import { hashSyncToken } from "../../src/sync/sync.service.js";
import { runSync, syncStatus, type Db, type PushFn } from "../../src/sync/sender.js";

/** Two real databases: the shop's own (created here) and the cloud's (the test API's). Nothing is mocked between them except the internet. */
const TOKEN = "nxs_" + crypto.randomBytes(24).toString("base64url");
let shop: pg.Client;
let db: Db;
let mirror: Tenant;
let licenceId: string;
const sent: string[] = [];

const cloudPush: PushFn = async (body) => {
  sent.push(JSON.stringify(body));
  const r = await api("POST", "/sync/push", { headers: { authorization: `Bearer ${TOKEN}` }, body });
  return r.status === 200 ? { ok: true, data: r.body.data } : { ok: false, status: r.status, message: String(r.body.message) };
};
const offline: PushFn = async () => ({ ok: false, status: 0, message: "No internet connection", network: true });
const run = (push: PushFn = cloudPush, max = 50) => runSync(db, push, max, 0);
const sh = async <T = any>(sql: string, ...p: unknown[]) => (await shop.query(sql, p)).rows as T[];
const cloud = async (table: string) => Number((await query<{ n: string }>(`select count(*)::int n from ${table} where business_id = $1`, [mirror.businessId]))[0]!.n);

async function addSale(receipt: string, total = 2500, qty = 1) {
  const [s] = await sh(`insert into sales (business_id, branch_id, salesperson_id, receipt_number, subtotal, total, amount_paid, balance_due) values (1, 1, 1, $1, $2, $2, $2, 0) returning id`, receipt, total);
  await sh(`insert into sale_items (sale_id, product_id, quantity, unit_price, cost_price, total) values ($1, 1, $2, 2500, 1500, $3)`, s.id, qty, total);
  await sh(`insert into payments (business_id, sale_id, amount, method) values (1, $1, $2, 'cash')`, s.id, total);
  await sh(`insert into inventory_movements (business_id, branch_id, product_id, type, quantity, reference) values (1, 1, 1, 'OUT', $1, $2)`, qty, receipt);
  return s.id as string;
}

describe("cloud sync: the shop sender, against a real cloud copy", () => {
  beforeAll(async () => {
    await resetData();
    mirror = await registerTenant("Mirror Shop");
    const [l] = await query<{ id: string }>(`insert into platform_licences (customer_name, device_id) values ('Shop', $1) returning id`, [`DEVICE-${crypto.randomBytes(8).toString("hex")}`]);
    licenceId = l!.id;
    await query(`insert into sync_links (licence_id, business_id, token_hash) values ($1, $2, $3)`, [licenceId, mirror.businessId, hashSyncToken(TOKEN)]);

    const cfg = loadTestConfig();
    const name = `${cfg.dbName}_shop_sender_test`;
    const admin = new pg.Client({ connectionString: cfg.adminUrl });
    await admin.connect();
    await admin.query(`drop database if exists "${name}" with (force)`);
    await admin.query(`create database "${name}"`);
    await admin.end();
    const url = new URL(cfg.databaseUrl); url.pathname = `/${name}`;
    shop = new pg.Client({ connectionString: url.toString() });
    await shop.connect();
    await shop.query(`set timezone = 'UTC'`);
    await applyMigrations(shop, () => true);
    db = { $queryRawUnsafe: async (sql, ...p) => (await shop.query(sql, p)).rows as any, $executeRawUnsafe: async (sql, ...p) => (await shop.query(sql, p)).rowCount ?? 0 };

    // The shop: an owner with a real password hash, a category, two products, a customer, and a few sales.
    await sh(`insert into users (name, email, password_hash) values ('Shop Owner', 'owner@shop.test', 'SECRET-HASH-DO-NOT-SEND')`);
    await sh(`insert into businesses (name, owner_user_id) values ('Luxury Perfumes', 1)`);
    await sh(`insert into categories (business_id, name) values (1, 'Women')`);
    await sh(`insert into products (business_id, category_id, name, sku, cost_price, selling_price, stock_quantity) values (1, 1, 'Rose Oud', 'RO1', 1500, 2500, 50), (1, 1, 'Musk', 'MU1', 1500, 2500, 50)`);
    await sh(`insert into branch_stock (branch_id, product_id, business_id, quantity) values (1, 1, 1, 50), (1, 2, 1, 50)`);
    await sh(`insert into customers (business_id, name, phone) values (1, 'Amina', '0711000000')`);
    await sh(`insert into tax_rates (business_id, code, name, rate) values (1, 'EXTRA', 'Extra', 5)`);
    for (let i = 1; i <= 3; i++) await addSale(`R-${i}`);
  }, 120_000);
  afterAll(async () => { await shop?.end(); });

  it("sends a whole shop to the cloud the first time, matching row for row", async () => {
    const r = await run();
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(r.pushed).toBeGreaterThan(10);
    for (const t of ["sales", "payments", "inventory_movements", "products", "categories", "customers", "branch_stock", "tax_rates"]) {
      const mine = Number((await sh(`select count(*)::int n from ${t}`))[0].n);
      expect(await cloud(t), t).toBe(mine);
    }
    const shopIds = (await sh<{ p: string }>(`select public_id::text p from sales order by id`)).map((x) => x.p);
    const cloudIds = (await query<{ p: string }>(`select public_id::text p from sales where business_id = $1 order by id`, [mirror.businessId])).map((x) => x.p);
    expect(cloudIds).toEqual(shopIds);
    expect(Number((await query<any>(`select count(*)::int n from sale_items`))[0].n)).toBe(3);
    expect((await query<any>(`select sum(total)::text t from sales where business_id = $1`, [mirror.businessId]))[0].t).toBe("7500.00");
  });

  it("a second round sends nothing and creates no duplicates", async () => {
    const before = sent.length;
    const r = await run();
    expect(r).toMatchObject({ ok: true, pushed: 0 });
    expect(sent.length).toBe(before);
    expect(await cloud("sales")).toBe(3);
  });

  it("sends only what is new or changed: a new sale, a voided old sale, and the changed stock", async () => {
    const id4 = await addSale("R-4");
    await sh(`update sales set status = 'voided', payment_status = 'voided' where receipt_number = 'R-1'`); // does not touch updated_at itself
    await sh(`update branch_stock set quantity = 40 where product_id = 1`);
    const r = await run();
    expect(r.ok, r.message).toBe(true);
    expect(await cloud("sales")).toBe(4);
    expect((await query<any>(`select status from sales where business_id = $1 and receipt_number = 'R-1'`, [mirror.businessId]))[0].status).toBe("voided");
    expect((await query<any>(`select stock_quantity::text q from products where business_id = $1 and sku = 'RO1'`, [mirror.businessId]))[0].q).toBe("40.000");
    expect((await query<any>(`select quantity::text q from branch_stock where business_id = $1 and product_id = (select id from products where business_id = $1 and sku = 'RO1')`, [mirror.businessId]))[0].q).toBe("40.000");
    expect(id4).toBeTruthy();
    expect(await cloud("payments")).toBe(4);
  });

  it("with no internet nothing is lost: the marks stay, the shop says so, and the next round catches up", async () => {
    await addSale("R-5"); await addSale("R-6");
    const down = await run(offline);
    expect(down).toMatchObject({ ok: false });
    expect(down.message).toMatch(/internet/i);
    const s1 = await syncStatus(db, true);
    expect(s1.waiting).toBeGreaterThanOrEqual(6);
    expect(s1.lastError).toMatch(/internet/i);
    expect(await cloud("sales")).toBe(4);
    const up = await run();
    expect(up.ok).toBe(true);
    expect(await cloud("sales")).toBe(6);
    const s2 = await syncStatus(db, true);
    expect(s2).toMatchObject({ waiting: 0, lastError: null });
    expect(s2.lastOkAt).not.toBeNull();
  });

  it("a cloud that refuses (withdrawn licence) moves no marks, and sync resumes when it is allowed again", async () => {
    await addSale("R-7");
    await query(`update platform_licences set status = 'revoked', revoked_at = now() where id = $1`, [licenceId]);
    const r = await run();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/withdrawn/i);
    expect((await syncStatus(db, true)).waiting).toBeGreaterThan(0);
    await query(`update platform_licences set status = 'active', revoked_at = null where id = $1`, [licenceId]);
    expect((await run()).ok).toBe(true);
    expect(await cloud("sales")).toBe(7);
  });

  it("never sends passwords, sign-in data or contact details of staff: only their names", async () => {
    const all = sent.join("\n");
    expect(all).not.toMatch(/SECRET-HASH/);
    expect(all).not.toMatch(/password/i);
    expect(all).not.toMatch(/owner@shop\.test/);
    expect(all).toMatch(/Shop Owner/);
    expect(all).not.toMatch(/token|secret|sessions_valid/i);
  });

  it("a shop restored from an older backup re-sends everything without creating duplicates or differences", async () => {
    await shop.query(`update sync_state set marks = '{}'::jsonb`);
    const before = { sales: await cloud("sales"), payments: await cloud("payments"), products: await cloud("products"), movements: await cloud("inventory_movements") };
    const r = await run();
    expect(r.ok).toBe(true);
    expect({ sales: await cloud("sales"), payments: await cloud("payments"), products: await cloud("products"), movements: await cloud("inventory_movements") }).toEqual(before);
    expect(Number((await query<any>(`select count(*)::int n from sync_differences`))[0].n)).toBe(0);
  });

  it("a large backfill goes in batches of 500, can be stopped part-way, and carries on", async () => {
    await shop.query(`insert into sales (business_id, branch_id, receipt_number, subtotal, total, amount_paid, balance_due) select 1, 1, 'B-' || g, 100, 100, 100, 0 from generate_series(1, 1200) g`);
    await shop.query(`insert into sale_items (sale_id, product_id, quantity, unit_price, cost_price, total) select id, 1, 1, 100, 60, 100 from sales where receipt_number like 'B-%'`);
    const part = await run(cloudPush, 2);
    expect(part).toMatchObject({ ok: true });
    expect(part.message).toMatch(/rest will follow/);
    const mid = await cloud("sales");
    expect(mid).toBeGreaterThan(7);
    expect(mid).toBeLessThan(1207);
    const t = Date.now();
    const rest = await run();
    expect(rest.ok).toBe(true);
    expect(Date.now() - t).toBeLessThan(30_000);
    expect(await cloud("sales")).toBe(1207);
    expect(Number((await query<any>(`select count(*)::int n from sale_items`))[0].n)).toBe(1207);
  });
});
