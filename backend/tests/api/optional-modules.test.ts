import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post, put } from "../support/http.js";
import { createCustomer, createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("lay-by, loyalty and eTIMS are licensed modules", () => {
  let t: Tenant, pid: string, cust: string;
  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Module Shop");
    pid = (await createProduct(t, { name: "Soap", costPrice: 400, sellingPrice: 1000, stockQuantity: 50 })).id;
    cust = (await createCustomer(t, "Wanjiku")).id;
  }, 60_000);

  it("a new retail business has lay-by and loyalty but not eTIMS", async () => {
    const [b] = await query<{ modules: string[] }>("select modules from businesses where id = $1", [t.businessId]);
    expect(b!.modules).toEqual(expect.arrayContaining(["layby", "loyalty"]));
    expect(b!.modules).not.toContain("etims");
    expect((await get("/etims", t)).status).toBe(403);
    expect((await get("/layby", t)).status).toBe(200);
    expect((await get("/loyalty", t)).status).toBe(200);
  });

  it("without the module the routes and the sale options are refused", async () => {
    await query("update businesses set modules = array['purchasing','documents'] where id = $1", [t.businessId]);
    expect((await get("/layby", t)).status).toBe(403);
    expect((await get("/loyalty", t)).status).toBe(403);
    const r = await post("/sales", t, { amountPaid: 300, paymentMethod: "cash", customerId: cust, layby: true, items: [{ productId: pid, quantity: 1, unitPrice: 1000 }] });
    expect(r.status).toBe(403);
    expect(r.body.message).toContain("Lay-by");
    // loyalty that was on keeps no effect once the module is off
    await query("update businesses set loyalty_enabled = true where id = $1", [t.businessId]);
    const s = await post("/sales", t, { amountPaid: 1000, paymentMethod: "cash", customerId: cust, items: [{ productId: pid, quantity: 1, unitPrice: 1000 }] });
    expect(s.status).toBe(201);
    expect(s.body.data.loyalty).toBeNull();
  });

  it("the platform can only hand out known modules", async () => {
    const [b] = await query<{ ok: boolean }>("select ('layby' = any(array['layby','loyalty','etims'])) as ok");
    expect(b!.ok).toBe(true);
    await expect(query("update businesses set modules = array['bogus'] where id = $1", [t.businessId])).rejects.toThrow();
  });
});
