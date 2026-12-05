import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { registerTenant, type Tenant } from "../support/seed.js";

const BASE = `http://localhost:${loadTestConfig().apiPort}/api`;
const call = async (method: string, path: string, t: Tenant, body?: unknown) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { "Content-Type": "application/json", "X-Auth-Mode": "bearer", Authorization: `Bearer ${t.token}`, "X-Business-ID": t.businessPublicId }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
};
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

describe("pharmacy module", () => {
  let shop: Tenant, chem: Tenant, amox = "", cough = "";
  const sell = (t: Tenant, productId: string, extra: object = {}) => call("POST", "/sales", t, { items: [{ productId, quantity: 2, unitPrice: 100 }], amountPaid: 200, paymentMethod: "cash", ...extra });

  beforeAll(async () => {
    await resetData();
    shop = await registerTenant("Plain Shop");
    chem = await registerTenant("Chemist");
    await query(`update businesses set modules = modules || array['pharmacy'] where id = $1`, [chem.businessId]);
    amox = (await call("POST", "/products", chem, { name: "Amoxicillin 500mg", sellingPrice: 100, costPrice: 40, stockQuantity: 0 })).body.data.id;
    cough = (await call("POST", "/products", chem, { name: "Cough syrup", sellingPrice: 100, costPrice: 40, stockQuantity: 0 })).body.data.id;
  }, 60_000);

  it("is closed to a business without the module", async () => {
    expect((await call("GET", "/pharmacy/items", shop)).status).toBe(403);
  });

  it("saves drug details; controlled implies prescription-only", async () => {
    expect((await call("PUT", `/pharmacy/items/${amox}`, chem, { requiresPrescription: true, shaCode: "J01CA04", genericName: "Amoxicillin", strength: "500mg", dosageForm: "capsule" })).status).toBe(200);
    const items = (await call("GET", "/pharmacy/items", chem)).body.data;
    expect(items.find((i: any) => i.id === amox)).toMatchObject({ requiresPrescription: true, shaCode: "J01CA04", controlled: false });
    expect((await call("PUT", `/pharmacy/items/${cough}`, chem, { controlled: true })).status).toBe(200);
    expect((await call("GET", "/pharmacy/items", chem)).body.data.find((i: any) => i.id === cough).requiresPrescription).toBe(true);
    await call("PUT", `/pharmacy/items/${cough}`, chem, { controlled: false, requiresPrescription: false });
  });

  it("receives batches into stock and rejects bad input", async () => {
    expect((await call("POST", "/pharmacy/batches", chem, { productId: amox, batchNo: "", quantity: 5, expiryDate: day(100) })).status).toBe(400);
    expect((await call("POST", "/pharmacy/batches", chem, { productId: amox, batchNo: "A", quantity: 0, expiryDate: day(100) })).status).toBe(400);
    expect((await call("POST", "/pharmacy/batches", chem, { productId: amox, batchNo: "A", quantity: 5, expiryDate: "soon" })).status).toBe(400);
    expect((await call("POST", "/pharmacy/batches", chem, { productId: amox, batchNo: "LATE", quantity: 10, expiryDate: day(400) })).status).toBe(201);
    expect((await call("POST", "/pharmacy/batches", chem, { productId: amox, batchNo: "SOON", quantity: 3, expiryDate: day(30) })).status).toBe(201);
    expect((await call("POST", "/pharmacy/batches", chem, { productId: amox, batchNo: "SOON", quantity: 3, expiryDate: day(30) })).status).toBe(409);
    const b = (await call("GET", "/pharmacy/batches", chem)).body.data;
    expect(b.map((x: any) => x.batchNo)).toEqual(["SOON", "LATE"]); // soonest expiry first
    expect(b[0].status).toBe("expiring");
    expect(b[1].status).toBe("ok");
    const [p] = await query<any>(`select stock_quantity::float as s from products where public_id = $1::uuid`, [amox]);
    expect(p.s).toBe(13);
  });

  it("refuses a prescription-only item without patient and prescriber, and sells nothing", async () => {
    const r = await sell(chem, amox);
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/prescription/);
    const [c] = await query<any>(`select count(*)::int as n from sales where business_id = $1`, [chem.businessId]);
    expect(c.n).toBe(0);
  });

  it("sells with details: oldest expiry first, and writes the register", async () => {
    const r = await sell(chem, amox, { dispensing: { patientName: "Jane W", shaMemberNo: "SHA-123", prescriber: "Dr Otieno", prescriberRegNo: "A123" } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const b = (await call("GET", "/pharmacy/batches", chem)).body.data;
    expect(b.find((x: any) => x.batchNo === "SOON").remaining).toBe(1);
    expect(b.find((x: any) => x.batchNo === "LATE").remaining).toBe(10);
    const reg = (await call("GET", "/pharmacy/dispensing", chem)).body.data;
    expect(reg).toHaveLength(1);
    expect(reg[0]).toMatchObject({ product: "Amoxicillin 500mg", patientName: "Jane W", shaMemberNo: "SHA-123", prescriber: "Dr Otieno", batchNo: "SOON", quantity: 2, shaCode: "J01CA04" });
  });

  it("never sells from an expired batch, and a repeated submission is counted once", async () => {
    await query(`update pharmacy_batches set expiry_date = current_date - 1 where batch_no = 'SOON' and business_id = $1`, [chem.businessId]);
    const d = { dispensing: { patientName: "Joe", prescriptionRef: "RX-9" } };
    const hdr = { "Idempotency-Key": "same-1" };
    const once = async () => (await fetch(`${BASE}/sales`, { method: "POST", headers: { "Content-Type": "application/json", "X-Auth-Mode": "bearer", Authorization: `Bearer ${chem.token}`, "X-Business-ID": chem.businessPublicId, ...hdr }, body: JSON.stringify({ items: [{ productId: amox, quantity: 2, unitPrice: 100 }], amountPaid: 200, paymentMethod: "cash", ...d }) })).status;
    expect(await once()).toBe(201);
    expect(await once()).toBe(201);
    const b = (await call("GET", "/pharmacy/batches?all=true", chem)).body.data;
    expect(b.find((x: any) => x.batchNo === "LATE").remaining).toBe(8);
    expect(b.find((x: any) => x.batchNo === "SOON").status).toBe("expired");
    expect((await call("GET", "/pharmacy/dispensing", chem)).body.data).toHaveLength(2);
  });

  it("a controlled drug also needs the patient's ID; the controlled register filters", async () => {
    await call("PUT", `/pharmacy/items/${cough}`, chem, { controlled: true });
    const no = await sell(chem, cough, { dispensing: { patientName: "Sam", prescriber: "Dr K" } });
    expect(no.status).toBe(400);
    expect(no.body.message).toMatch(/ID number/);
    await call("POST", "/pharmacy/batches", chem, { productId: cough, batchNo: "C1", quantity: 5, expiryDate: day(200) });
    expect((await sell(chem, cough, { dispensing: { patientName: "Sam", patientIdNo: "12345678", prescriber: "Dr K" } })).status).toBe(201);
    const only = (await call("GET", "/pharmacy/dispensing?controlled=true", chem)).body.data;
    expect(only).toHaveLength(1);
    expect(only[0].product).toBe("Cough syrup");
  });

  it("ordinary items sell as before, with no details", async () => {
    const other = (await call("POST", "/products", chem, { name: "Plasters", sellingPrice: 100, costPrice: 40, stockQuantity: 10 })).body.data.id;
    expect((await sell(chem, other)).status).toBe(201);
  });

  it("a voided sale puts the goods back into the batch they came from; stock outside batches is reported", async () => {
    const stock = (await call("POST", "/products", chem, { name: "Paracetamol", sellingPrice: 100, costPrice: 40, stockQuantity: 20 })).body.data.id;
    await call("POST", "/pharmacy/batches", chem, { productId: stock, batchNo: "P1", quantity: 10, expiryDate: day(300) });
    const items = (await call("GET", "/pharmacy/items", chem)).body.data;
    expect(items.find((i: any) => i.id === stock)).toMatchObject({ stock: 30, batched: 10 }); // the 20 opening units have no batch
    const sale = await sell(chem, stock);
    expect(sale.status).toBe(201);
    const left = async () => (await call("GET", "/pharmacy/batches", chem)).body.data.find((x: any) => x.batchNo === "P1").remaining;
    expect(await left()).toBe(8);
    const v = await call("POST", `/sales/${sale.body.data.id}/void`, chem, { reason: "Customer returned", refundMethod: "cash" });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(await left()).toBe(10);
    await call("POST", `/sales/${sale.body.data.id}/void`, chem, { reason: "again", refundMethod: "cash" });
    expect(await left()).toBe(10); // never restored twice
  });

  describe("SHA covers part of the bill", () => {
    const pay = (t: Tenant, sid: string) => query<any>(`select method, amount::float as amount from payments where sale_id = (select id from sales where public_id = $1::uuid) order by method`, [sid]);
    const info = { patientName: "Mary", shaMemberNo: "SHA-777", prescriber: "Dr A" };
    let drug = "";
    beforeAll(async () => {
      drug = (await call("POST", "/products", chem, { name: "Insulin", sellingPrice: 500, costPrice: 200, stockQuantity: 50 })).body.data.id;
    });
    const sellSha = (t: Tenant, extra: object) => call("POST", "/sales", t, { items: [{ productId: drug, quantity: 2, unitPrice: 500 }], amountPaid: 1000, paymentMethod: "cash", ...extra });

    it("needs the module and the member number, and takes the patient's share only as cash", async () => {
      expect((await sellSha(shop, { shaCover: 800, dispensing: info })).status).toBe(403);
      const noMember = await sellSha(chem, { shaCover: 800, dispensing: { patientName: "Mary", prescriber: "Dr A" } });
      expect(noMember.status).toBe(400);
      expect(noMember.body.message).toMatch(/SHA member/);
      const r = await sellSha(chem, { shaCover: 800, dispensing: info });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(await pay(chem, r.body.data.id)).toEqual([{ method: "cash", amount: 200 }, { method: "sha", amount: 800 }]);
      expect(r.body.data.paymentStatus).toBe("paid");
      const c = (await call("GET", "/pharmacy/claims", chem)).body.data;
      expect(c.claims[0]).toMatchObject({ amount: 800, status: "pending", shaMemberNo: "SHA-777", patient: "Mary" });
      expect(c.totals.pending).toMatchObject({ count: 1, amount: 800 });
    });

    it("moves a claim: submitted, paid; paid is final; rejection needs a reason", async () => {
      const id = (await call("GET", "/pharmacy/claims", chem)).body.data.claims[0].id;
      expect((await call("POST", `/pharmacy/claims/${id}/status`, chem, { status: "rejected" })).status).toBe(400);
      expect((await call("POST", `/pharmacy/claims/${id}/status`, chem, { status: "submitted", claimRef: "CLM-1" })).status).toBe(200);
      expect((await call("POST", `/pharmacy/claims/${id}/status`, chem, { status: "paid", paidAmount: 750 })).status).toBe(200);
      expect((await call("POST", `/pharmacy/claims/${id}/status`, chem, { status: "submitted" })).status).toBe(409);
      expect((await call("POST", `/pharmacy/claims/${id}/status`, shop, { status: "paid" })).status).toBe(403);
      const c = (await call("GET", "/pharmacy/claims?status=paid", chem)).body.data.claims[0];
      expect(c).toMatchObject({ status: "paid", paidAmount: 750, claimRef: "CLM-1" });
    });

    it("voiding refunds only the patient's share and cancels the claim; full SHA cover works with no cash", async () => {
      const full = await sellSha(chem, { shaCover: 1000, amountPaid: 1000, dispensing: info });
      expect(full.status).toBe(201);
      expect(await pay(chem, full.body.data.id)).toEqual([{ method: "sha", amount: 1000 }]);
      const part = await sellSha(chem, { shaCover: 800, dispensing: info });
      const v = await call("POST", `/sales/${part.body.data.id}/void`, chem, { reason: "Wrong drug", refundMethod: "cash" });
      expect(v.status, JSON.stringify(v.body)).toBe(200);
      expect(Number(v.body.data.refund.amount)).toBe(200);
      const v2 = await call("POST", `/sales/${full.body.data.id}/void`, chem, { reason: "Wrong drug" });
      expect(v2.status, JSON.stringify(v2.body)).toBe(200);
      expect(v2.body.data.refund).toBeNull();
      const cancelled = (await call("GET", "/pharmacy/claims?status=cancelled", chem)).body.data.claims;
      expect(cancelled).toHaveLength(2);
    });
  });

  describe("SHA number on the customer", () => {
    it("is saved and updated on the customer, and validated", async () => {
      const c = await call("POST", "/customers", chem, { name: "Peter Mwangi", shaMemberNo: "sha 456-789" });
      expect(c.status, JSON.stringify(c.body)).toBe(201);
      expect(c.body.data.shaMemberNo).toBe("SHA456-789");
      expect((await call("PUT", `/customers/${c.body.data.id}`, chem, { shaMemberNo: "bad number!" })).status).toBe(400);
      expect((await call("PUT", `/customers/${c.body.data.id}`, chem, { phone: "0712345678" })).body.data.shaMemberNo).toBe("SHA456-789"); // untouched by other edits
      const list = (await call("GET", "/customers", chem)).body.data;
      expect(list.find((x: any) => x.id === c.body.data.id).shaMemberNo).toBe("SHA456-789");
    });

    it("a SHA sale remembers the number on a customer who had none", async () => {
      const c = (await call("POST", "/customers", chem, { name: "Grace Njeri" })).body.data;
      const drug = (await call("POST", "/products", chem, { name: "Metformin", sellingPrice: 100, costPrice: 40, stockQuantity: 20 })).body.data.id;
      const r = await call("POST", "/sales", chem, { customerId: c.id, items: [{ productId: drug, quantity: 2, unitPrice: 100 }], amountPaid: 200, paymentMethod: "cash", shaCover: 150, dispensing: { patientName: "Grace Njeri", shaMemberNo: "sha-9001" } });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      const list = (await call("GET", "/customers", chem)).body.data;
      expect(list.find((x: any) => x.id === c.id).shaMemberNo).toBe("SHA-9001");
    });
  });
});
