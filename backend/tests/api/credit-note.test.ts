import { describe, it, expect, beforeAll } from "vitest";
import { resetData } from "../support/db.js";
import { get, post } from "../support/http.js";
import { createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("credit notes on voided sales", () => {
  let t: Tenant, pid: string;
  const sell = async () => (await post("/sales", t, { amountPaid: 100, paymentMethod: "cash", items: [{ productId: pid, quantity: 1, unitPrice: 100 }] })).body.data.id as string;

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("CN Shop");
    pid = (await createProduct(t, { name: "Pen", costPrice: 10, sellingPrice: 100, stockQuantity: 20 })).id;
  }, 60_000);

  it("numbers each void in order and shows the credit note on the sale", async () => {
    const a = await sell(), b = await sell();
    expect((await get(`/sales/${a}`, t)).body.data.creditNote).toBeNull();
    const v1 = await post(`/sales/${a}/void`, t, { reason: "Wrong item", refundMethod: "cash" });
    expect(v1.body.data.creditNoteNumber).toBe("CN-000001");
    expect((await post(`/sales/${b}/void`, t, { reason: "Customer returned it", refundMethod: "cash" })).body.data.creditNoteNumber).toBe("CN-000002");
    const d = (await get(`/sales/${a}`, t)).body.data;
    expect(d.creditNote).toMatchObject({ number: "CN-000001", reason: "Wrong item" });
    expect(d.status).toBe("voided");
  });

  it("is numbered separately for each business", async () => {
    const other = await registerTenant("Other CN");
    const p = (await createProduct(other, { name: "Pen", costPrice: 10, sellingPrice: 100, stockQuantity: 5 })).id;
    const s = (await post("/sales", other, { amountPaid: 100, paymentMethod: "cash", items: [{ productId: p, quantity: 1, unitPrice: 100 }] })).body.data.id;
    expect((await post(`/sales/${s}/void`, other, { reason: "x", refundMethod: "cash" })).body.data.creditNoteNumber).toBe("CN-000001");
  });
});
