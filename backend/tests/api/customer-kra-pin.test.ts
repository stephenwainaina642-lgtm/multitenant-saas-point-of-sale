import { describe, it, expect, beforeAll } from "vitest";
import { resetData } from "../support/db.js";
import { get, post, put } from "../support/http.js";
import { createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("customer KRA PIN", () => {
  let t: Tenant;
  beforeAll(async () => { await resetData(); t = await registerTenant("Pin Shop"); }, 60_000);

  it("is checked, tidied up and saved", async () => {
    expect((await post("/customers", t, { name: "Bad", taxNumber: "12345" })).status).toBe(400);
    const ok = await post("/customers", t, { name: "Acme Ltd", taxNumber: " a123456789b " });
    expect(ok.status).toBe(201);
    expect(ok.body.data.taxNumber).toBe("A123456789B");
    expect((await put(`/customers/${ok.body.data.id}`, t, { taxNumber: "nope" })).status).toBe(400);
    expect((await put(`/customers/${ok.body.data.id}`, t, { taxNumber: "" })).body.data.taxNumber).toBeNull();
  });

  it("appears on the sale detail used for receipts", async () => {
    const c = (await post("/customers", t, { name: "Corp", taxNumber: "P051234567Q" })).body.data;
    const p = await createProduct(t, { name: "Item", costPrice: 10, sellingPrice: 100, stockQuantity: 5 });
    const sale = await post("/sales", t, { customerId: c.id, amountPaid: 100, paymentMethod: "cash", items: [{ productId: p.id, quantity: 1, unitPrice: 100 }] });
    expect(sale.status).toBe(201);
    expect((await get(`/sales/${sale.body.data.id}`, t)).body.data.customerTaxPin).toBe("P051234567Q");
  });
});
