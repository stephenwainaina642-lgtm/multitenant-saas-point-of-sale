import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { addEmployee, registerTenant, type Tenant } from "../support/seed.js";

const BASE = `http://localhost:${loadTestConfig().apiPort}/api`;
const call = async (method: string, path: string, t: Tenant, body?: unknown) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json", "X-Auth-Mode": "bearer", Authorization: `Bearer ${t.token}`, "X-Business-ID": t.businessPublicId }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
};
const voice = async (key: string | null, question: unknown) => {
  const res = await fetch(`${BASE}/assistant/voice`, { method: "POST", headers: { "Content-Type": "application/json", ...(key ? { "X-Voice-Key": key } : {}) }, body: JSON.stringify({ question }) });
  return { status: res.status, body: (await res.json()) as any };
};

describe("voice keys", () => {
  let owner: Tenant, other: Tenant, clerk: Tenant;
  let key = "", keyId = "";
  beforeAll(async () => {
    await resetData();
    owner = await registerTenant("Voice Shop");
    other = await registerTenant("Other Voice Shop");
    clerk = await addEmployee(owner, "cashier");
    await query(`update businesses set modules = array_append(modules, 'assistant') where id in ($1, $2)`, [owner.businessId, other.businessId]);
    const p = (await call("POST", "/products", owner, { name: "Unga", sellingPrice: 200, costPrice: 150, stockQuantity: 10 })).body.data.id;
    await call("POST", "/sales", owner, { items: [{ productId: p, quantity: 2, unitPrice: 200 }], amountPaid: 400, paymentMethod: "cash" });
    const o = (await call("POST", "/products", other, { name: "Hidden", sellingPrice: 777, costPrice: 1, stockQuantity: 9 })).body.data.id;
    await call("POST", "/sales", other, { items: [{ productId: o, quantity: 1, unitPrice: 777 }], amountPaid: 777, paymentMethod: "cash" });
  }, 60_000);

  it("only people who can see reports can make keys, and a name is needed", async () => {
    expect((await call("POST", "/assistant/keys", clerk, { label: "x" })).status).toBe(403);
    expect((await call("POST", "/assistant/keys", owner, { label: "  " })).status).toBe(400);
    expect((await call("POST", "/assistant/keys", owner, { label: "y".repeat(61) })).status).toBe(400);
  });

  it("shows the key once, stores only a hash", async () => {
    const r = await call("POST", "/assistant/keys", owner, { label: "My iPhone" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    key = r.body.data.key; keyId = r.body.data.id;
    expect(key).toMatch(/^nxv_[A-Za-z0-9_-]{20,}$/);
    const listed = (await call("GET", "/assistant/keys", owner)).body.data;
    expect(listed.usage).toMatchObject({ today: 0 });
    const list = listed.keys;
    expect(JSON.stringify(list)).not.toContain(key);
    expect(list[0]).toMatchObject({ label: "My iPhone", hint: key.slice(-4), revoked: false });
    const [row] = await query<any>(`select key_hash from assistant_keys where public_id = $1::uuid`, [keyId]);
    expect(row.key_hash).not.toContain(key);
    expect(row.key_hash).toHaveLength(64);
  });

  it("answers by voice using only this business's numbers, as a short spoken sentence", async () => {
    const r = await voice(key, "How much did I sell today?");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.speech).toContain("400 shillings");
    expect(r.body.speech).not.toContain("KSh");
    expect(JSON.stringify(r.body)).not.toContain("777");
    expect((await voice(key, "tell me a joke")).body.speech).toMatch(/did not understand/);
    const [row] = await query<any>(`select last_used_at from assistant_keys where public_id = $1::uuid`, [keyId]);
    expect(row.last_used_at).not.toBeNull();
  });

  it("refuses a missing, wrong or malformed key and a blank question", async () => {
    expect((await voice(null, "sales today")).status).toBe(401);
    expect((await voice("nxv_" + "a".repeat(32), "sales today")).status).toBe(401);
    expect((await voice("not-a-key", "sales today")).status).toBe(401);
    expect((await voice(key, "")).status).toBe(400);
  });

  it("stops working when revoked, and cannot be revoked by someone else", async () => {
    expect((await call("DELETE", `/assistant/keys/${keyId}`, other)).status).toBe(404);
    expect((await voice(key, "sales today")).status).toBe(200);
    expect((await call("DELETE", `/assistant/keys/${keyId}`, owner)).status).toBe(200);
    expect((await voice(key, "sales today")).status).toBe(401);
  });

  it("is for the owner only: a manager cannot make or use a key", async () => {
    const mgr = await addEmployee(owner, "manager");
    const made = await call("POST", "/assistant/keys", mgr, { label: "mgr" });
    expect(made.status).toBe(403);
    expect(made.body.message).toMatch(/owner/i);
    expect((await call("GET", "/assistant/keys", mgr)).status).toBe(403);
    // A key somehow held by a non-owner (made before this rule) is refused when used.
    const raw = "nxv_" + "m".repeat(32);
    const { createHash } = await import("node:crypto");
    await query(`insert into assistant_keys (business_id, user_id, label, key_hash, hint) values ($1, (select id from users where email = $2), 'old', $3, 'mmmm')`, [owner.businessId, mgr.email, createHash("sha256").update(raw).digest("hex")]);
    expect((await voice(raw, "sales today")).status).toBe(403);
  });

  it("needs the module switched on for the business, and keys are capped", async () => {
    for (let i = 0; i < 5; i++) expect((await call("POST", "/assistant/keys", owner, { label: `k${i}` })).status).toBe(201);
    expect((await call("POST", "/assistant/keys", owner, { label: "one too many" })).status).toBe(409);
    const k = (await query<any>(`select count(*)::int as n from assistant_keys where business_id = $1 and user_id = $2 and revoked_at is null`, [owner.businessId, owner.userId]))[0].n;
    expect(k).toBe(5);
    await query(`update businesses set modules = array_remove(modules, 'assistant') where id = $1`, [owner.businessId]);
    expect((await call("POST", "/assistant/keys", owner, { label: "late" })).status).toBe(403);
    const fresh = (await call("POST", "/assistant/keys", other, { label: "o" })).body.data.key;
    await query(`update businesses set modules = array_remove(modules, 'assistant') where id = $1`, [other.businessId]);
    const r = await voice(fresh, "sales today");
    expect(r.status).toBe(403);
    expect(r.body.message).toMatch(/not switched on/);
    await query(`update businesses set modules = array_append(modules, 'assistant') where id = $1`, [other.businessId]);
    expect((await voice(fresh, "sales today")).status).toBe(200);
  });
});
