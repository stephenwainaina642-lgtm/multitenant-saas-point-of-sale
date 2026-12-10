import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { api, get, post, put } from "../support/http.js";
import { createCustomer, createProduct, registerTenant, type Tenant } from "../support/seed.js";

const line = (productId: string, quantity: number, unitPrice = 100) => ({ productId, quantity, unitPrice });

describe("credit control: terms, ageing and statements", () => {
  let t: Tenant, other: Tenant, off: Tenant, product: string, njeri: { id: string }, otieno: { id: string };
  const sell = async (cust: string, qty: number, paid: number, daysAgo = 0) => {
    const r = await post("/sales", t, { customerId: cust, items: [line(product, qty)], paymentMethod: "cash", amountPaid: paid });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    if (daysAgo) await query(`update sales set sale_date = now() - ($1 || ' days')::interval where public_id = $2::uuid`, [String(daysAgo), r.body.data.id]);
    return r.body.data as { id: string; receiptNumber: string };
  };

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Credit Mart");
    other = await registerTenant("Other Mart");
    off = await registerTenant("No Credit Mart");
    await query(`update businesses set modules = array_append(modules, 'credit') where id in ($1, $2)`, [t.businessId, other.businessId]);
    product = (await createProduct(t, { name: "Unga 2kg", costPrice: 80, sellingPrice: 100, stockQuantity: 1000 })).id;
    njeri = await createCustomer(t, "Mama Njeri", "0712000111");
    otieno = await createCustomer(t, "Otieno Stores", "0722000222");
  }, 60_000);

  it("is closed to a client without the Credit control module", async () => {
    const r = await get("/credit/ageing", off);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain("Credit control");
  });

  it("puts each unpaid sale in the right age bucket, using the customer's terms", async () => {
    await sell(njeri.id, 3, 0, 0);    // 300, today
    await sell(njeri.id, 2, 0, 20);   // 200, 20 days old
    await sell(njeri.id, 4, 0, 75);   // 400, 75 days old
    await sell(otieno.id, 5, 100, 100); // 400 still owed, 100 days old
    const none = await get("/credit/ageing", t);
    expect(none.status).toBe(200);
    // terms 0: due on the day of sale, so today's sale is not yet overdue by a full day
    const n0 = none.body.data.customers.find((c: { name: string }) => c.name === "Mama Njeri");
    expect(n0.buckets).toMatchObject({ current: "300.00", d1_30: "200.00", d61_90: "400.00" });
    expect(n0.total).toBe("900.00");
    expect(n0.overdue).toBe("600.00");

    const s = await put(`/credit/terms/${njeri.id}`, t, { termsDays: 30 });
    expect(s.status).toBe(200);
    const withTerms = await get("/credit/ageing", t);
    const n = withTerms.body.data.customers.find((c: { name: string }) => c.name === "Mama Njeri");
    expect(n.termsDays).toBe(30);
    // 20-day-old sale is now inside its 30 days; 75-day-old one is 45 days overdue
    expect(n.buckets).toMatchObject({ current: "500.00", d31_60: "400.00", d1_30: "0.00" });
    expect(n.overdue).toBe("400.00");
    const o = withTerms.body.data.customers.find((c: { name: string }) => c.name === "Otieno Stores");
    expect(o.buckets.d90_plus).toBe("400.00");
    expect(withTerms.body.data.totals).toMatchObject({ total: "1300.00", overdue: "800.00", d90_plus: "400.00" });
    // worst payer first
    expect(withTerms.body.data.customers[0].name).toBe("Otieno Stores");
  });

  it("counts a sale made today as not overdue on the statement, the same as the ageing", async () => {
    const c = await createCustomer(t, "Fresh Debtor", "0700111222");
    await sell(c.id, 2, 0, 0);
    const st = await get(`/credit/statement/${c.id}`, t);
    expect(st.body.data).toMatchObject({ outstanding: "200.00", overdue: "0.00" });
    await sell(c.id, 1, 0, 3);
    const st2 = await get(`/credit/statement/${c.id}`, t);
    expect(st2.body.data).toMatchObject({ outstanding: "300.00", overdue: "100.00" });
  });

  it("refuses terms that are not whole days from 0 to 365 and other businesses' customers", async () => {
    expect((await put(`/credit/terms/${njeri.id}`, t, { termsDays: -1 })).status).toBe(400);
    expect((await put(`/credit/terms/${njeri.id}`, t, { termsDays: 12.5 })).status).toBe(400);
    expect((await put(`/credit/terms/${njeri.id}`, t, { termsDays: 366 })).status).toBe(400);
    expect((await put(`/credit/terms/${njeri.id}`, other, { termsDays: 10 })).status).toBe(404);
    expect((await get(`/credit/statement/${njeri.id}`, other)).status).toBe(404);
  });

  it("shows a statement with a running balance that matches what is owed, and payments reduce the ageing", async () => {
    const pay = await api("POST", `/customers/${njeri.id}/payments`, { session: t, body: { amount: 500, method: "cash" } });
    expect(pay.status, JSON.stringify(pay.body)).toBe(201);
    const st = await get(`/credit/statement/${njeri.id}`, t);
    expect(st.status).toBe(200);
    expect(st.body.data.customer).toMatchObject({ name: "Mama Njeri", termsDays: 30 });
    const lines = st.body.data.lines as { kind: string; debit: string; credit: string; balance: string }[];
    expect(lines.filter((l) => l.kind === "sale")).toHaveLength(3);
    expect(lines.filter((l) => l.kind === "payment").length).toBeGreaterThanOrEqual(1);
    expect(lines[lines.length - 1]!.balance).toBe("400.00");
    expect(st.body.data.outstanding).toBe("400.00");
    expect(st.body.data.overdue).toBe("0.00"); // the same rule as the ageing: nothing is past its 30 days
    // the 500 cleared the oldest debt first (the 75-day-old 400 and 100 of the 20-day-old one)
    const ag = await get("/credit/ageing", t);
    const n = ag.body.data.customers.find((c: { name: string }) => c.name === "Mama Njeri");
    expect(n.total).toBe("400.00");
    expect(n.overdue).toBe("0.00");
  });

  it("a customer who owes nothing is left out of the ageing", async () => {
    await api("POST", `/customers/${otieno.id}/payments`, { session: t, body: { amount: 400, method: "cash" } });
    const ag = await get("/credit/ageing", t);
    expect(ag.body.data.customers.find((c: { name: string }) => c.name === "Otieno Stores")).toBeUndefined();
  });
});
