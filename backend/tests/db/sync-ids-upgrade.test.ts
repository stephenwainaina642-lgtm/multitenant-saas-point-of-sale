import { describe, it, expect } from "vitest";
import pg from "pg";
import { applyMigrations } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";

const SYNC = "20270104090000_sync_ids";

/** The sync migration runs on a database that already holds real data: it must keep every row and only add things. */
describe("cloud sync ids migration on a database with existing data", () => {
  it("keeps every row, gives each old row its own public_id, and adds the bookkeeping tables", async () => {
    const cfg = loadTestConfig();
    const name = `${cfg.dbName}_sync_upgrade_test`;
    expect(name.endsWith("_test")).toBe(true);
    const admin = new pg.Client({ connectionString: cfg.adminUrl });
    await admin.connect();
    await admin.query(`drop database if exists "${name}" with (force)`);
    await admin.query(`create database "${name}"`);
    const url = new URL(cfg.databaseUrl);
    url.pathname = `/${name}`;
    const db = new pg.Client({ connectionString: url.toString() });
    await db.connect();
    try {
      await applyMigrations(db, (m) => m < SYNC);
      await db.query(`insert into users(name,email,password_hash) values ('U','u@example.test','x')`);
      await db.query(`insert into businesses(name) values ('A')`);
      await db.query(`insert into products(business_id,name,stock_quantity) values (1,'sugar',12.5),(1,'flour',7)`);
      await db.query(`insert into branch_stock(branch_id,product_id,business_id,quantity) values (1,1,1,12.5),(1,2,1,7)`);
      await db.query(`insert into sales(business_id,receipt_number,total,amount_paid,balance_due) values (1,'R1',100,100,0)`);
      await db.query(`insert into inventory_movements(business_id,product_id,type,quantity) values (1,1,'IN',12.5),(1,2,'IN',7)`);
      await db.query(`insert into refunds(business_id,sale_id,amount,method) values (1,1,10,'cash')`);
      await db.query(`insert into tax_rates(business_id,code,name,rate) values (1,'A','Standard',16),(1,'B','Zero',0)`);
      const count = (t: string) => db.query(`select count(*)::int n from ${t}`).then((r) => r.rows[0].n);
      const tables = ["products", "sales", "inventory_movements", "refunds", "tax_rates", "branch_stock"];
      const before: Record<string, number> = {};
      for (const t of tables) before[t] = await count(t);
      const saleTotal = (await db.query(`select total::float t from sales`)).rows[0].t;

      await applyMigrations(db, (m) => m === SYNC);

      for (const t of tables) expect(await count(t), t).toBe(before[t]);
      expect((await db.query(`select total::float t from sales`)).rows[0].t).toBe(saleTotal);
      for (const t of ["inventory_movements", "branch_stock", "refunds", "tax_rates"]) {
        const r = await db.query(`select count(*)::int n, count(distinct public_id)::int d, count(public_id)::int p from ${t}`);
        expect(r.rows[0].n, t).toBeGreaterThan(0);
        expect(r.rows[0].d, `${t} ids are all different`).toBe(r.rows[0].n);
        expect(r.rows[0].p, `${t} every row has an id`).toBe(r.rows[0].n);
      }
      // new rows get an id on their own, and an id can never repeat
      await db.query(`insert into refunds(business_id,sale_id,amount,method) values (1,1,5,'cash')`);
      const dup = await db.query(`select public_id from refunds limit 1`);
      await expect(db.query(`update refunds set public_id = $1 where id = (select max(id) from refunds)`, [dup.rows[0].public_id])).rejects.toMatchObject({ code: "23505" });

      // shop-side state: exactly one row is allowed
      await db.query(`insert into sync_state default values`);
      expect((await db.query(`select install_id, marks from sync_state`)).rows[0].marks).toEqual({});
      await expect(db.query(`insert into sync_state(id) values (2)`)).rejects.toMatchObject({ code: "23514" });
      await expect(db.query(`insert into sync_state default values`)).rejects.toMatchObject({ code: "23505" });

      // cloud-side links: one mirror per licence, one licence per mirror, status limited
      await db.query(`insert into businesses(name) values ('Mirror')`);
      await db.query(`insert into platform_licences(customer_name, device_id) values ('Shop','device-0123456789ab')`);
      const lic = (await db.query(`select id from platform_licences limit 1`)).rows[0].id;
      await db.query(`insert into sync_links(licence_id,business_id,token_hash) values ($1,2,'h1')`, [lic]);
      await expect(db.query(`insert into sync_links(licence_id,business_id,token_hash) values ($1,1,'h2')`, [lic])).rejects.toMatchObject({ code: "23505" });
      await expect(db.query(`update sync_links set status = 'weird'`)).rejects.toMatchObject({ code: "23514" });
      // deleting the mirror business removes its link and differences, never the licence
      await db.query(`insert into sync_differences(business_id,entity,record_public_id,reason) values (2,'sale',gen_random_uuid(),'totals differ')`);
      await db.query(`delete from branches where business_id = 2`);
      await db.query(`delete from businesses where id = 2`);
      expect(await count("sync_links")).toBe(0);
      expect(await count("sync_differences")).toBe(0);
      expect(await count("platform_licences")).toBe(1);
    } finally {
      await db.end();
      await admin.query(`drop database if exists "${name}" with (force)`);
      await admin.end();
    }
  }, 120_000);
});
