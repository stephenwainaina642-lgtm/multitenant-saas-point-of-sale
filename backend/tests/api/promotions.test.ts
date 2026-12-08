import { describe, it, expect, beforeAll } from "vitest";
import { resetData, query } from "../support/db.js";
import { get, post, put, del } from "../support/http.js";
import { createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("promotions", () => {
  let t: Tenant, pid: string, other: Tenant;

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Offers Mart");
    other = await registerTenant("Other Mart");
    pid = (await createProduct(t, { name: "Sugar 1kg", costPrice: 120, sellingPrice: 190, stockQuantity: 100 })).id;
    await query(`update businesses set modules = array_append(modules, 'supermarket') where id in ($1, $2)`, [t.businessId, other.businessId]);
  }, 60_000);

  it("creates a multi-buy offer with a readable default name", async () => {
    const r = await post("/promotions", t, { productId: pid, kind: "multibuy", minQty: 3, value: 500 });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ kind: "multibuy", minQty: "3.000", value: "500.00", isActive: true, productName: "Sugar 1kg" });
    expect(r.body.data.name).toContain("3 for KES 500");
  });

  it("rejects offers that make no sense", async () => {
    expect((await post("/promotions", t, { productId: pid, kind: "multibuy", minQty: 1, value: 100 })).status).toBe(400);
    expect((await post("/promotions", t, { productId: pid, kind: "percent", minQty: 1, value: 150 })).status).toBe(400);
    expect((await post("/promotions", t, { productId: pid, kind: "wild", minQty: 1, value: 10 })).status).toBe(400);
    expect((await post("/promotions", t, { productId: pid, kind: "break", minQty: 0, value: 10 })).status).toBe(400);
    expect((await post("/promotions", t, { productId: pid, kind: "break", minQty: 5, value: 10, startsOn: "2099-02-01", endsOn: "2099-01-01" })).status).toBe(400);
    expect((await post("/promotions", t, { productId: "nope", kind: "break", minQty: 5, value: 10 })).status).toBe(400);
  });

  it("only offers running today reach the till", async () => {
    await post("/promotions", t, { productId: pid, kind: "percent", minQty: 1, value: 10, name: "Future sale", startsOn: "2099-01-01" });
    await post("/promotions", t, { productId: pid, kind: "break", minQty: 12, value: 170, name: "Expired", endsOn: "2000-01-01" });
    const active = (await get("/promotions/active", t)).body.data;
    expect(active.map((o: any) => o.kind)).toEqual(["multibuy"]);
    expect((await get("/promotions", t)).body.data).toHaveLength(3);
  });

  it("switches off, edits and deletes an offer", async () => {
    const id = (await get("/promotions/active", t)).body.data[0].id;
    expect((await put(`/promotions/${id}`, t, { isActive: false })).body.data.isActive).toBe(false);
    expect((await get("/promotions/active", t)).body.data).toHaveLength(0);
    const edited = await put(`/promotions/${id}`, t, { isActive: true, kind: "multibuy", minQty: 2, value: 350, name: "2 for 350" });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ minQty: "2.000", value: "350.00", name: "2 for 350" });
    expect((await del(`/promotions/${id}`, t)).status).toBe(200);
    expect((await del(`/promotions/${id}`, t)).status).toBe(404);
  });

  it("never shows or changes another business's offers", async () => {
    const id = (await post("/promotions", t, { productId: pid, kind: "percent", minQty: 1, value: 5 })).body.data.id;
    expect((await get("/promotions", other)).body.data).toHaveLength(0);
    expect((await put(`/promotions/${id}`, other, { isActive: false })).status).toBe(404);
    expect((await del(`/promotions/${id}`, other)).status).toBe(404);
    const foreignProduct = (await createProduct(other, { name: "Theirs", costPrice: 1, sellingPrice: 2, stockQuantity: 1 })).id;
    expect((await post("/promotions", t, { productId: foreignProduct, kind: "percent", minQty: 1, value: 5 })).status).toBe(404);
  });
});
