import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post, put } from "../support/http.js";
import { createProduct, registerTenant, type Tenant } from "../support/seed.js";

describe("eTIMS signing of sales and credit notes", () => {
  let t: Tenant, server: http.Server, pid: string;
  let down = false;
  const calls: { path: string; body: any }[] = [];
  let counter = 0;

  const sale = (qty = 2, price = 1000) => post("/sales", t, { amountPaid: Math.round(qty * price * 1.16), paymentMethod: "cash", items: [{ productId: pid, quantity: qty, unitPrice: price }] });

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Signed Shop");
    await query("update businesses set modules = modules || '{etims}'::text[] where id = $1", [t.businessId]);
    await query("update businesses set vat_registered = true, vat_rate = 16, prices_include_vat = false where id = $1", [t.businessId]);
    pid = (await createProduct(t, { name: "Soap", costPrice: 400, sellingPrice: 1000, stockQuantity: 100 })).id;
    server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        calls.push({ path: req.url ?? "", body });
        res.setHeader("content-type", "application/json");
        if (req.url?.endsWith("selectInitInfo")) return res.end(JSON.stringify({ resultCd: "000", data: { info: { taxprNm: "SIGNED SHOP", sdcId: "SDC1" } } }));
        if (down && req.url?.endsWith("saveSales")) return res.end(JSON.stringify({ resultCd: "999", resultMsg: "KRA is busy" }));
        if (req.url?.endsWith("saveSales")) { counter++; return res.end(JSON.stringify({ resultCd: "000", data: { curRcptNo: String(counter), totRcptNo: String(counter), intrlData: "INTRL" + counter, rcptSign: "SIGN" + counter, sdcId: "SDC1", sdcDateTime: "20261203160000" } })); }
        res.end(JSON.stringify({ resultCd: "000", data: {} }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await put("/etims", t, { mode: "vscu", vscuUrl: url, tin: "P051234567Q", bhfId: "00", deviceSerial: "SN-1" });
    expect((await post("/etims/activate", t, {})).status).toBe(200);
  }, 60_000);
  afterAll(() => { server?.close(); });

  it("does nothing while eTIMS is off", async () => {
    const r = await sale();
    expect(r.status).toBe(201);
    expect(r.body.data.etims).toBeNull();
    expect(calls.some((c) => c.path.endsWith("saveSales"))).toBe(false);
    const [n] = await query<{ n: string }>("select count(*)::text as n from etims_receipts");
    expect(n!.n).toBe("0");
  });

  it("registers the item once and sends a sale whose amounts add up", async () => {
    expect((await post("/etims/enable", t, { enabled: true })).status).toBe(200);
    const r = await sale(2, 1000); // 2000 + 16% = 2320
    expect(r.body.data.etims).toMatchObject({ status: "signed" });
    const item = calls.filter((c) => c.path.endsWith("saveItems"));
    expect(item).toHaveLength(1);
    expect(item[0]!.body).toMatchObject({ itemTyCd: "2", taxTyCd: "B", dftPrc: 1000 });
    expect(item[0]!.body.itemCd).toMatch(/^KE2NTU\d{7}$/);
    const s = calls.filter((c) => c.path.endsWith("saveSales")).at(-1)!.body;
    expect(s).toMatchObject({ invcNo: 1, orgInvcNo: 0, rcptTyCd: "S", salesSttsCd: "02", totItemCnt: 1, taxblAmtB: 2000, taxAmtB: 320, totTaxblAmt: 2000, totTaxAmt: 320, totAmt: 2320, pmtTyCd: "01" });
    expect(s.itemList[0]).toMatchObject({ itemCd: item[0]!.body.itemCd, qty: 2, prc: 1000, splyAmt: 2000, taxTyCd: "B", taxblAmt: 2000, taxAmt: 320, totAmt: 2320 });
    await sale(1, 1000);
    expect(calls.filter((c) => c.path.endsWith("saveItems"))).toHaveLength(1);
  });

  it("shows the signature on the sale and refuses edits once KRA has it", async () => {
    const r = await sale(1, 1000);
    const id = r.body.data.id as string;
    const st = (await get(`/etims/sales/${id}`, t)).body.data;
    expect(st.sale).toMatchObject({ status: "signed", receiptSignature: expect.stringMatching(/^SIGN/), internalData: expect.stringMatching(/^INTRL/) });
    expect(st).toMatchObject({ tin: "P051234567Q", bhfId: "00", environment: "sandbox", taxpayerName: "SIGNED SHOP" });
    expect(st.creditNote).toBeNull();
    const edit = await put(`/sales/${id}`, t, { items: [{ productId: pid, quantity: 1, unitPrice: 1000 }] });
    expect(edit.status).toBe(409);
    expect(edit.body.message).toContain("KRA");
  });

  it("voiding sends a credit note that points at the original", async () => {
    const r = await sale(1, 1000);
    const id = r.body.data.id as string;
    const orig = (await get(`/etims/sales/${id}`, t)).body.data.sale.invoiceNo;
    const v = await post(`/sales/${id}/void`, t, { reason: "Customer returned it", refundMethod: "cash" });
    expect(v.status).toBe(200);
    expect(v.body.data.etims).toMatchObject({ status: "signed" });
    const nc = calls.filter((c) => c.path.endsWith("saveSales")).at(-1)!.body;
    expect(nc).toMatchObject({ rcptTyCd: "R", salesSttsCd: "05", orgInvcNo: orig, rfdRsnCd: "06", totAmt: 1160 });
    expect(nc.invcNo).toBeGreaterThan(orig);
    expect((await get(`/etims/sales/${id}`, t)).body.data.creditNote.status).toBe("signed");
  });

  it("a KRA outage never blocks a sale; it stays pending and a retry signs it", async () => {
    down = true;
    const r = await sale(1, 1000);
    expect(r.status).toBe(201);
    expect(r.body.data.etims.status).toBe("pending");
    expect(r.body.data.etims.error).toContain("KRA is busy");
    down = false;
    const retry = await post("/etims/retry", t, {});
    expect(retry.body.data).toMatchObject({ tried: 1, signed: 1, failed: 0 });
    expect((await get(`/etims/sales/${r.body.data.id}`, t)).body.data.sale.status).toBe("signed");
    // Invoice numbers have no gaps and no repeats.
    const nums = await query<{ invoice_no: string }>("select invoice_no::text from etims_receipts order by invoice_no");
    nums.forEach((n, i) => expect(Number(n.invoice_no)).toBe(i + 1));
  });

  it("a sale made before eTIMS was on needs no credit note when voided", async () => {
    await post("/etims/enable", t, { enabled: false });
    const r = await sale();
    await post("/etims/enable", t, { enabled: true });
    const v = await post(`/sales/${r.body.data.id}/void`, t, { reason: "Mistake", refundMethod: "cash" });
    expect(v.status).toBe(200);
    expect(v.body.data.etims).toBeNull();
  });

  it("tells KRA the remaining stock after a signed sale", async () => {
    calls.length = 0;
    await sale(3, 1000);
    const m = calls.find((c) => c.path.endsWith("saveStockMaster"));
    expect(m).toBeDefined();
    const [p] = await query<{ stock_quantity: string; kra_item_code: string }>("select stock_quantity::text, kra_item_code from products where public_id = $1::uuid", [pid]);
    expect(m!.body).toMatchObject({ itemCd: p!.kra_item_code, rsdQty: Number(p!.stock_quantity) });
  });

  it("lets the owner set a product's KRA class, which is re-sent under the same item code", async () => {
    expect((await put(`/etims/products/${pid}`, t, { itemClassCode: "123" })).status).toBe(400);
    const [before] = await query<{ kra_item_code: string }>("select kra_item_code from products where public_id = $1::uuid", [pid]);
    expect((await put(`/etims/products/${pid}`, t, { itemClassCode: "5022110801" })).status).toBe(200);
    const list = (await get("/etims/products", t)).body.data as { id: string; registered: boolean; itemClassCode: string }[];
    expect(list.find((x) => x.id === pid)).toMatchObject({ registered: false, itemClassCode: "5022110801" });
    calls.length = 0;
    const r = await post("/etims/products/register-all", t, {});
    expect(r.body.data).toMatchObject({ registered: 1, failed: 0 });
    const saved = calls.find((c) => c.path.endsWith("saveItems"))!.body;
    expect(saved).toMatchObject({ itemCd: before!.kra_item_code, itemClsCd: "5022110801" });
    expect(calls.some((c) => c.path.endsWith("saveStockMaster"))).toBe(true);
  });

  it("validates and stores a default item class", async () => {
    expect((await put("/etims", t, { defaultItemClass: "abc" })).status).toBe(400);
    expect((await put("/etims", t, { defaultItemClass: "5059690800", enabled: true })).body.data.defaultItemClass).toBe("5059690800");
  });

  it("X report adds up what KRA signed, Z report closes the period, PLU lists items", async () => {
    const x = (await get("/etims/reports/x", t)).body.data;
    const [tot] = await query<{ ns: string; nc: string; nsn: string; ncn: string }>(`
      select coalesce(sum((figures->>'total')::bigint) filter (where kind='NS'),0)::text as ns, coalesce(sum((figures->>'total')::bigint) filter (where kind='NC'),0)::text as nc,
             count(*) filter (where kind='NS')::text as nsn, count(*) filter (where kind='NC')::text as ncn
        from etims_receipts where status='signed'`);
    expect(x).toMatchObject({ type: "X", pin: "P051234567Q", tradeName: "SIGNED SHOP", sinceZ: null });
    expect(x.sales.count).toBe(Number(tot!.nsn));
    expect(x.creditNotes.count).toBe(Number(tot!.ncn));
    expect(x.sales.total).toBeCloseTo(Number(tot!.ns) / 100, 2);
    expect(x.netTotal).toBeCloseTo((Number(tot!.ns) - Number(tot!.nc)) / 100, 2);
    expect(x.sales.taxable.B + x.sales.tax.B).toBeCloseTo(x.sales.total, 2); // all lines are 16% VAT items
    expect(x.sales.byPayment.Cash).toBeCloseTo(x.sales.total, 2);

    const z = await post("/etims/reports/z", t, {});
    expect(z.status).toBe(201);
    expect(z.body.data).toMatchObject({ type: "Z", zNo: 1 });
    expect(z.body.data.sales.total).toBeCloseTo(x.sales.total, 2);
    expect((await post("/etims/reports/z", t, {})).status).toBe(400); // nothing new to close
    const x2 = (await get("/etims/reports/x", t)).body.data;
    expect(x2).toMatchObject({ sinceZ: 1 });
    expect(x2.sales.count).toBe(0);
    await sale(1, 1000);
    expect((await get("/etims/reports/x", t)).body.data.sales.count).toBe(1);
    expect((await get("/etims/reports/z", t)).body.data).toHaveLength(1);
    expect((await get("/etims/reports/z/1", t)).body.data.zNo).toBe(1);
    expect((await get("/etims/reports/z/9", t)).status).toBe(404);

    const day = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    const plu = (await get(`/etims/reports/plu?from=${day}&to=${day}`, t)).body.data;
    expect(plu.type).toBe("PLU");
    expect(plu.items).toHaveLength(1);
    expect(plu.items[0]).toMatchObject({ name: "Soap", unitPrice: 1000, taxLabel: "B", taxRate: 16 });
    expect(plu.items[0].remainingStock).toBeGreaterThanOrEqual(0);
    expect((await get("/etims/reports/plu?from=bad&to=bad", t)).status).toBe(400);
  });
});
