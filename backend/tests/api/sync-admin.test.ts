import { describe, it, expect, beforeAll } from "vitest";
import crypto from "node:crypto";
import { query, resetData } from "../support/db.js";
import { api } from "../support/http.js";
import { loadTestConfig } from "../support/env.js";
import { registerTenant, type Tenant } from "../support/seed.js";

// The admin functions run in this process, so they need the test database for the moment they are loaded (and only then:
// the test support code refuses to run while DATABASE_URL names the test database).
const cfg = loadTestConfig();
let admin: typeof import("../../src/platform/sync-admin.js");
async function loadAdmin() {
  process.env.DATABASE_URL = cfg.databaseUrl;
  process.env.JWT_SECRET = cfg.jwtSecret;
  admin = await import("../../src/platform/sync-admin.js");
  const { createPlatformAdmin } = await import("../../src/platform/platform.service.js");
  delete process.env.DATABASE_URL;
  return createPlatformAdmin;
}
const id = () => crypto.randomUUID();
const T0 = "2026-12-01T08:00:00.000Z";
let adminId: bigint; let shop: Tenant; let fresh: Tenant; let busy: Tenant; let lic: string;
const push = (token: string, entities: Record<string, any[]>, salesTotal = "0.00") =>
  api("POST", "/sync/push", { headers: { authorization: `Bearer ${token}` }, body: { installId: INSTALL, entities, check: { counts: Object.fromEntries(Object.entries(entities).map(([k, v]) => [k, v.length])), salesTotal } } });
const INSTALL = id();
const category = () => ({ id: id(), name: "Cat " + id().slice(0, 4), description: null, isActive: true, createdAt: T0, updatedAt: T0 });

describe("Super Admin: connecting a licence to its cloud copy", () => {
  beforeAll(async () => {
    await resetData();
    const createPlatformAdmin = await loadAdmin();
    await createPlatformAdmin("Boss", "boss@nexa.test", "Platform-Admin-Pass-1");
    adminId = BigInt((await query<any>(`select id from platform_admins where email = 'boss@nexa.test'`))[0].id);
    fresh = await registerTenant("Fresh Cloud Copy");
    busy = await registerTenant("Has Products");
    shop = await registerTenant("Another Shop");
    await query(`insert into products (business_id, name, selling_price) values ($1, 'X', 10)`, [busy.businessId]);
    const [l] = await query<any>(`insert into platform_licences (customer_name, device_id) values ('Mama Njeri', $1) returning public_id::text p`, [`DEVICE-${crypto.randomBytes(8).toString("hex")}`]);
    lic = l.p;
  }, 60_000);
  const pub = async (b: Tenant) => (await query<any>(`select public_id::text p from businesses where id = $1`, [b.businessId]))[0].p as string;

  it("starts with no cloud copy", async () => {
    expect(await admin.syncOverview(lic)).toMatchObject({ linked: false });
  });
  it("offers only fresh, unlinked businesses as candidates", async () => {
    const names = (await admin.syncCandidates()).map((c) => c.name);
    expect(names).toContain("Fresh Cloud Copy");
    expect(names).not.toContain("Has Products");
  });
  it("refuses a business that already has products or sales, and an unknown one", async () => {
    await expect(admin.linkSync(adminId, lic, await pub(busy))).rejects.toMatchObject({ status: 409 });
    await expect(admin.linkSync(adminId, lic, id())).rejects.toMatchObject({ status: 404 });
    await expect(admin.linkSync(adminId, lic, "nope")).rejects.toMatchObject({ status: 400 });
  });
  let token = "";
  it("links a fresh business and returns the token once; only a hash is stored", async () => {
    const r = await admin.linkSync(adminId, lic, await pub(fresh));
    token = r.token;
    expect(token).toMatch(/^nxs_[A-Za-z0-9_-]{32}$/);
    expect(r.overview).toMatchObject({ linked: true, status: "active", business: "Fresh Cloud Copy", recordsReceived: 0 });
    expect(JSON.stringify(r.overview)).not.toContain(token);
    const [row] = await query<any>(`select token_hash from sync_links`);
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.token_hash).not.toContain(token);
    await expect(admin.linkSync(adminId, lic, await pub(shop))).rejects.toMatchObject({ status: 409 }); // one copy per licence
  });
  it("the token works at once, and the overview shows the shop's progress", async () => {
    const r = await push(token, { categories: [category()] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const o: any = await admin.syncOverview(lic);
    expect(o).toMatchObject({ status: "active", recordsReceived: 1, lastError: null, installId: INSTALL });
    expect(o.lastOkAt).not.toBeNull();
  });
  it("lists a difference, and lets the admin mark it reviewed", async () => {
    const [d] = await query<any>(`insert into sync_differences (business_id, entity, record_public_id, reason, shop_values, cloud_values) values ($1, 'sales', $2, 'Totals differ', '{"total":"1"}', '{"total":"2"}') returning id::text`, [fresh.businessId, id()]);
    const o: any = await admin.syncOverview(lic);
    expect(o.differences).toHaveLength(1);
    expect(o.differences[0]).toMatchObject({ entity: "sales", status: "open", reason: "Totals differ" });
    const after: any = await admin.resolveDifference(adminId, lic, d.id);
    expect(after.differences[0].status).toBe("resolved");
    await expect(admin.resolveDifference(adminId, lic, d.id)).rejects.toMatchObject({ status: 404 });
  });
  it("a new token replaces the old one at once and lets a replaced computer connect", async () => {
    const r = await admin.resetSyncToken(adminId, lic);
    expect(r.token).not.toBe(token);
    expect((await push(token, { categories: [category()] })).status).toBe(401);
    const other = id();
    const ok = await api("POST", "/sync/push", { headers: { authorization: `Bearer ${r.token}` }, body: { installId: other, entities: { categories: [category()] }, check: { counts: { categories: 1 }, salesTotal: "0.00" } } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200); // a different installation id is accepted after a reset
    token = r.token;
  });
  it("stopping sync refuses the shop but keeps the cloud copy's records", async () => {
    const before = Number((await query<any>(`select count(*)::int n from categories where business_id = $1`, [fresh.businessId]))[0].n);
    expect(await admin.revokeSync(adminId, lic)).toMatchObject({ status: "revoked" });
    expect((await push(token, { categories: [] })).status).toBe(401);
    expect(Number((await query<any>(`select count(*)::int n from categories where business_id = $1`, [fresh.businessId]))[0].n)).toBe(before);
    await expect(admin.revokeSync(adminId, lic)).rejects.toMatchObject({ status: 404 });
  });
  it("is recorded in the licence history and the audit trail", async () => {
    const ev = await query<any>(`select details from platform_licence_events where details ? 'cloudCopy' order by id`);
    expect(ev.map((e) => e.details.cloudCopy)).toEqual(["link", "difference_resolved", "token_reset", "stop"]);
    expect((await query<any>(`select count(*)::int n from platform_audit_logs where action like 'sync.%'`))[0].n).toBe(4);
  });
  it("a revoked licence cannot be linked or given a new token", async () => {
    const [l] = await query<any>(`insert into platform_licences (customer_name, device_id, status, revoked_at) values ('Gone', $1, 'revoked', now()) returning public_id::text p`, [`DEVICE-${crypto.randomBytes(8).toString("hex")}`]);
    await expect(admin.linkSync(adminId, l.p, await pub(shop))).rejects.toMatchObject({ status: 409 });
    await expect(admin.resetSyncToken(adminId, l.p)).rejects.toMatchObject({ status: 409 });
  });
});
