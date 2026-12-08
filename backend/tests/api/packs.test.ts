import { describe, it, expect, beforeAll } from "vitest";
import { resetData, query } from "../support/db.js";
import { get, post, put, del } from "../support/http.js";
import { createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("cases and singles", () => {
  let t: Tenant, other: Tenant, soda: string;

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Pack Mart");
    other = await registerTenant("Other Pack Mart");
    await query(`update businesses set modules = array_append(modules, 'supermarket') where id in ($1, $2)`, [t.businessId, other.businessId]);
    soda = (await createProduct(t, { name: "Soda 300ml", costPrice: 40, sellingPrice: 60, stockQuantity: 200 })).id;
  }, 60_000);

  it("creates a carton and shows what the singles would cost", async () => {
    const r = await post("/packs", t, { productId: soda, name: "Carton of 24", units: 24, price: 1200, barcode: "6161100099991" });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ units: "24.000", price: "1200.00", singlesCost: "1440", productName: "Soda 300ml", barcode: "6161100099991", isActive: true });
  });

  it("rejects nonsense and clashing barcodes or names", async () => {
    expect((await post("/packs", t, { productId: soda, name: "", units: 12, price: 100 })).status).toBe(400);
    expect((await post("/packs", t, { productId: soda, name: "Pair", units: 1, price: 100 })).status).toBe(400);
    expect((await post("/packs", t, { productId: soda, name: "Free", units: 6, price: -1 })).status).toBe(400);
    expect((await post("/packs", t, { productId: soda, name: "Carton of 24", units: 24, price: 1100 })).status).toBe(409);
    expect((await post("/packs", t, { productId: soda, name: "Other carton", units: 12, price: 600, barcode: "6161100099991" })).status).toBe(409);
    expect((await post("/packs", t, { productId: "nope", name: "X", units: 12, price: 600 })).status).toBe(400);
  });

  it("the till list shows only active packs; edit, switch off and delete work", async () => {
    const id = (await get("/packs/active", t)).body.data[0].id;
    expect((await put(`/packs/${id}`, t, { price: 1150 })).body.data.price).toBe("1150.00");
    expect((await put(`/packs/${id}`, t, { isActive: false })).body.data.isActive).toBe(false);
    expect((await get("/packs/active", t)).body.data).toHaveLength(0);
    expect((await get("/packs", t)).body.data).toHaveLength(1);
    expect((await del(`/packs/${id}`, t)).status).toBe(200);
    expect((await del(`/packs/${id}`, t)).status).toBe(404);
  });

  it("is private to each business and closed without the module", async () => {
    const id = (await post("/packs", t, { productId: soda, name: "Dozen", units: 12, price: 650 })).body.data.id;
    expect((await get("/packs", other)).body.data).toHaveLength(0);
    expect((await put(`/packs/${id}`, other, { isActive: false })).status).toBe(404);
    expect((await del(`/packs/${id}`, other)).status).toBe(404);
    const plain = await registerTenant("Plain Pack Shop");
    expect((await get("/packs", plain)).status).toBe(403);
  });
});
