import { describe, it, expect, beforeAll } from "vitest";
import { resetData } from "../support/db.js";
import { get, post } from "../support/http.js";
import { createCustomer, createProduct, registerTenant, stockOf, type Tenant } from "../support/seed.js";

describe("lay-by", () => {
  let t: Tenant, pid: string, cust: string;
  const start = (body: Record<string, unknown> = {}, qty = 2, price = 5000, deposit = 2000) =>
    post("/sales", t, { layby: true, customerId: cust, amountPaid: deposit, paymentMethod: "cash", items: [{ productId: pid, quantity: qty, unitPrice: price }], ...body });

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Layby Shop");
    pid = (await createProduct(t, { name: "Sofa Cushion Set", costPrice: 3000, sellingPrice: 5000, stockQuantity: 10 })).id;
    cust = (await createCustomer(t, "Achieng")).id;
  }, 60_000);

  it("needs a customer, a deposit and something left to pay", async () => {
    expect((await start({ customerId: undefined })).status).toBe(400);
    expect((await start({}, 2, 5000, 0)).status).toBe(400);
    expect((await start({}, 2, 5000, 10000)).status).toBe(400);
    expect((await start({ laybyDueDate: "soon" })).status).toBe(400);
    expect(await stockOf(pid)).toBe(10);
  });

  it("holds the stock at once and lists the lay-by with its balance", async () => {
    const r = await start({ laybyDueDate: "2099-01-31" });
    expect(r.status).toBe(201);
    expect(await stockOf(pid)).toBe(8);
    const list = (await get("/layby", t)).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ total: "10000.00", amountPaid: "2000.00", balanceDue: "8000.00", status: "open", dueDate: "2099-01-31", overdue: false, items: "Sofa Cushion Set x2" });
    expect(list[0].customer.name).toBe("Achieng");
  });

  it("is not limited by the customer's credit limit", async () => {
    const limited = (await createCustomer(t, "Limited")).id;
    await post(`/customers`, t, {}); // harmless: validation error, nothing created
    const { query } = await import("../support/db.js");
    await query(`update customers set credit_limit = 100 where public_id = $1`, [limited]);
    expect((await start({ customerId: limited }, 1, 5000, 1000)).status).toBe(201);
  });

  it("takes part payments, refuses overpaying, and cannot be collected until fully paid", async () => {
    const id = (await get("/layby", t)).body.data.find((x: any) => x.customer.name === "Achieng").id;
    expect((await post(`/layby/${id}/collect`, t, {})).status).toBe(409);
    expect((await post(`/layby/${id}/payments`, t, { amount: 9000, method: "cash" })).status).toBe(400);
    const p1 = await post(`/layby/${id}/payments`, t, { amount: 3000, method: "cash" });
    expect(p1.status).toBe(201);
    expect(p1.body.data).toMatchObject({ balanceDue: "5000.00", readyToCollect: false });
    const p2 = await post(`/layby/${id}/payments`, t, { amount: 5000, method: "mpesa", reference: "QWE1234ABC" });
    expect(p2.body.data).toMatchObject({ balanceDue: "0.00", readyToCollect: true });
    const detail = (await get(`/layby/${id}`, t)).body.data;
    expect(detail.payments.map((p: any) => p.amount)).toEqual(["2000.00", "3000.00", "5000.00"]);
    expect((await post(`/layby/${id}/collect`, t, {})).body.data.status).toBe("collected");
    expect((await post(`/layby/${id}/collect`, t, {})).status).toBe(409);
    expect((await post(`/layby/${id}/payments`, t, { amount: 1, method: "cash" })).status).toBe(409);
    expect((await get("/layby", t)).body.data.map((x: any) => x.customer.name)).not.toContain("Achieng");
    expect((await get("/layby?status=collected", t)).body.data).toHaveLength(1);
  });

  it("cancelling is a void: stock returns, the lay-by is cancelled", async () => {
    const before = await stockOf(pid);
    const r = await start({}, 1, 5000, 1000);
    expect(await stockOf(pid)).toBe(before - 1);
    expect((await post(`/sales/${r.body.data.id}/void`, t, { reason: "Changed mind", refundMethod: "cash" })).status).toBe(200);
    expect(await stockOf(pid)).toBe(before);
    expect((await get("/layby?status=cancelled", t)).body.data).toHaveLength(1);
  });

  it("flags overdue lay-bys and keeps businesses apart", async () => {
    const { query } = await import("../support/db.js");
    const r = await start({ laybyDueDate: "2099-01-31" }, 1, 5000, 1000);
    await query(`update sales set layby_due_date = current_date - 3 where public_id = $1`, [r.body.data.id]);
    expect((await get("/layby", t)).body.data.find((x: any) => x.id === r.body.data.id).overdue).toBe(true);
    const other = await registerTenant("Other Layby");
    expect((await get("/layby", other)).body.data).toEqual([]);
    expect((await get(`/layby/${r.body.data.id}`, other)).status).toBe(404);
    expect((await post(`/layby/${r.body.data.id}/payments`, other, { amount: 1, method: "cash" })).status).toBe(404);
  });
});
