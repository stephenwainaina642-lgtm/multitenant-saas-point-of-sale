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
});
