import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { allocate } from "../sales/sale-calc.js";
import { decimalToCents, decimalToMilli, lineAmount } from "../lib/money.js";
import { callKra, EtimsError, type Conn } from "./client.js";
import { connectionFor } from "./settings.js";

/** KRA's own sandbox class code for "other goods"; owners should set the right one for their products. */
export const FALLBACK_ITEM_CLASS = "5059690800";
const NAIROBI = "Africa/Nairobi";
const STAMP = (d: Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: NAIROBI, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  const h = p.hour === "24" ? "00" : p.hour;
  return `${p.year}${p.month}${p.day}${h}${p.minute}${p.second}`;
};
const num = (cents: bigint) => Number(cents) / 100;

type SettingsRow = { enabled: boolean; tax_map: Record<string, string>; default_item_class: string | null };
async function settingsRow(businessId: bigint) {
  const [r] = await prisma.$queryRaw<SettingsRow[]>`select (enabled and exists (select 1 from businesses where id = ${businessId} and 'etims' = any(modules))) as enabled, tax_map, default_item_class from etims_settings where business_id = ${businessId}`;
  return r ?? null;
}

type ProductRow = { id: bigint; name: string; barcode: string | null; tracks_stock: boolean; selling_price: string; tax_class: string; kra_item_class_code: string | null; kra_item_code: string | null; kra_registered_at: Date | null; stock_quantity: string; kra_pkg_unit: string | null; kra_qty_unit: string | null };

/** Tells KRA about a product (once) and remembers the item code KRA now knows it by. Services have no stock. */
export async function registerProduct(conn: Conn, businessId: bigint, p: ProductRow, row: SettingsRow, label: string): Promise<ProductRow> {
  if (p.kra_item_code && p.kra_registered_at) return p;
  const typeCd = p.tracks_stock ? "2" : "3";
  const pkg = p.kra_pkg_unit ?? "NT";
  const qty = p.kra_qty_unit ?? "U";
  // A product whose class was changed keeps its code and is simply sent again.
  let code = p.kra_item_code;
  if (!code) {
    const [seqRow] = await prisma.$queryRaw<{ n: bigint }[]>`select nextval('kra_item_code_seq') as n`;
    code = `KE${typeCd}${pkg}${qty}${seqRow!.n.toString().padStart(7, "0")}`;
  }
  const cls = p.kra_item_class_code ?? row.default_item_class ?? FALLBACK_ITEM_CLASS;
  const price = Number(p.selling_price);
  await callKra(conn, "saveItem", {
    itemCd: code, itemClsCd: cls, itemTyCd: typeCd, itemNm: p.name.slice(0, 200), itemStdNm: null, orgnNatCd: "KE", pkgUnitCd: pkg, qtyUnitCd: qty,
    taxTyCd: label, btchNo: null, bcd: p.barcode?.slice(0, 20) ?? null, dftPrc: price, grpPrcL1: price, grpPrcL2: null, grpPrcL3: null, grpPrcL4: null, grpPrcL5: null,
    addInfo: null, sftyQty: null, isrcAplcbYn: "N", useYn: "Y", regrId: "nexaPOS", regrNm: "nexaPOS", modrId: "nexaPOS", modrNm: "nexaPOS",
  });
  await prisma.$executeRaw`update products set kra_item_code = ${code}, kra_item_class_code = ${cls}, kra_pkg_unit = ${pkg}, kra_qty_unit = ${qty}, kra_registered_at = now() where id = ${p.id} and business_id = ${businessId}`;
  return { ...p, kra_item_code: code, kra_item_class_code: cls, kra_pkg_unit: pkg, kra_qty_unit: qty };
}

/** A tax class (and the rate it was charged at) to KRA's label A–E. */
export function taxLabel(map: Record<string, string>, vatRegistered: boolean, taxClass: string | null, ratePct: number): string {
  if (!vatRegistered) return "D"; // not VAT registered: Non-VAT
  if (taxClass && map[taxClass]) return map[taxClass]!;
  if (ratePct === 16) return "B";
  if (ratePct === 8) return "E";
  if (ratePct === 0) return "C";
  throw new AppError(400, `Tax class "${taxClass ?? "?"}" has no KRA label. Set one in the eTIMS settings.`);
}

const PAYMENT: Record<string, string> = { cash: "01", credit: "02", cheque: "04", bank: "04", card: "05", mpesa: "06", mobile_money: "06", mobile: "06" };

type SaleRow = { id: bigint; receipt_number: string; sale_date: Date; discount: string; tax: string; total: string; prices_include_vat: boolean; balance_due: string; customer_name: string | null; customer_pin: string | null; vat_registered: boolean; vat_rate: string; cn_reason: string | null; sale_status: string };
type ItemRow = { quantity: string; unit_price: string; discount: string; tax: string; total: string; tax_class: string | null; tax_rate: string | null; product_id: bigint };

/** The KRA message for one sale (kind NS) or the credit note that cancels it (NC). Money is worked in cents so it adds up exactly. */
export async function buildSalesBody(businessId: bigint, saleId: bigint, kind: "NS" | "NC", invoiceNo: bigint, origInvoiceNo: bigint | null, conn: Conn) {
  const [sale] = await prisma.$queryRaw<SaleRow[]>`
    select s.id, s.receipt_number, s.sale_date, s.discount::text, s.tax::text, s.total::text, s.prices_include_vat, s.balance_due::text, s.status as sale_status,
           c.name as customer_name, c.tax_number as customer_pin, b.vat_registered, b.vat_rate::text, s.credit_note_reason as cn_reason
      from sales s join businesses b on b.id = s.business_id left join customers c on c.id = s.customer_id
     where s.id = ${saleId} and s.business_id = ${businessId}`;
  if (!sale) throw new AppError(404, "Sale not found");
  const items = await prisma.$queryRaw<ItemRow[]>`select quantity::text, unit_price::text, discount::text, tax::text, total::text, tax_class, tax_rate::text, product_id from sale_items where sale_id = ${saleId} order by id`;
  if (items.length === 0) throw new AppError(400, "Sale has no items");
  const row = (await settingsRow(businessId))!;
  const pay = await prisma.$queryRaw<{ method: string }[]>`select method from payments where sale_id = ${saleId} order by id limit 1`;
  const pmt = decimalToCents(sale.balance_due) > 0n ? "02" : PAYMENT[(pay[0]?.method ?? "cash").toLowerCase()] ?? "07";

  // Registering is idempotent: products already known to KRA are skipped.
  const lines: Record<string, unknown>[] = [];
  const bases = items.map((i) => lineAmount(decimalToMilli(i.quantity), decimalToCents(i.unit_price)) - decimalToCents(i.discount));
  const baseTotal = bases.reduce((a, b) => a + b, 0n);
  // The sale-level discount (e.g. loyalty points) is spread over lines the same way the sale was priced.
  const lineTotals = items.map((i) => decimalToCents(i.total));
  const saleDiscount = sale.prices_include_vat ? lineTotals.reduce((a, b) => a + b, 0n) - decimalToCents(sale.total) : decimalToCents(sale.discount) - items.reduce((a, i) => a + decimalToCents(i.discount), 0n);
  const shares = allocate(saleDiscount > 0n && saleDiscount <= baseTotal ? saleDiscount : 0n, bases);

  const sums = { A: [0n, 0n], B: [0n, 0n], C: [0n, 0n], D: [0n, 0n], E: [0n, 0n] } as Record<string, [bigint, bigint]>;
  let seq = 0;
  for (let k = 0; k < items.length; k++) {
    const i = items[k]!;
    const [p] = await prisma.$queryRaw<ProductRow[]>`select id, name, barcode, tracks_stock, selling_price::text, tax_class, kra_item_class_code, kra_item_code, kra_registered_at, stock_quantity::text, kra_pkg_unit, kra_qty_unit from products where id = ${i.product_id} and business_id = ${businessId}`;
    if (!p) throw new AppError(404, "Product not found");
    const label = taxLabel(row.tax_map, sale.vat_registered, i.tax_class ?? p.tax_class, Number(i.tax_rate ?? 0));
    const reg = await registerProduct(conn, businessId, p, row, label);
    const tax = decimalToCents(i.tax);
    const after = bases[k]! - shares[k]!;
    const taxable = sale.prices_include_vat ? after - tax : after;
    const gross = taxable + tax;
    const supply = lineAmount(decimalToMilli(i.quantity), decimalToCents(i.unit_price));
    const dc = decimalToCents(i.discount) + shares[k]!;
    sums[label]![0] += taxable; sums[label]![1] += tax;
    seq += 1;
    lines.push({
      itemSeq: seq, itemClsCd: reg.kra_item_class_code, itemCd: reg.kra_item_code, itemNm: p.name.slice(0, 200), bcd: p.barcode?.slice(0, 20) ?? null,
      pkgUnitCd: reg.kra_pkg_unit, pkg: Number(i.quantity), qtyUnitCd: reg.kra_qty_unit, qty: Number(i.quantity), prc: Number(i.unit_price),
      splyAmt: num(supply), dcRt: supply > 0n ? Math.round((Number(dc) / Number(supply)) * 10000) / 100 : 0, dcAmt: num(dc),
      isrccCd: null, isrccNm: null, isrcRt: null, isrcAmt: null, taxTyCd: label, taxblAmt: num(taxable), taxAmt: num(tax), totAmt: num(gross),
    });
  }
  const totTaxbl = Object.values(sums).reduce((a, s) => a + s[0], 0n);
  const totTax = Object.values(sums).reduce((a, s) => a + s[1], 0n);
  const now = new Date();
  const cfm = STAMP(now);
  const credit = kind === "NC";
  const rate = Number(sale.vat_rate);
  return {
    trdInvcNo: sale.receipt_number.slice(0, 50), invcNo: Number(invoiceNo), orgInvcNo: credit ? Number(origInvoiceNo ?? 0) : 0,
    custTin: sale.customer_pin || null, custNm: sale.customer_name?.slice(0, 60) ?? null, salesTyCd: "N", rcptTyCd: credit ? "R" : "S", pmtTyCd: pmt,
    salesSttsCd: credit ? "05" : "02", cfmDt: cfm, salesDt: STAMP(sale.sale_date).slice(0, 8), stockRlsDt: cfm,
    cnclReqDt: null, cnclDt: null, rfdDt: credit ? cfm : null, rfdRsnCd: credit ? "06" : null, totItemCnt: lines.length,
    taxblAmtA: num(sums.A![0]), taxblAmtB: num(sums.B![0]), taxblAmtC: num(sums.C![0]), taxblAmtD: num(sums.D![0]), taxblAmtE: num(sums.E![0]),
    taxRtA: 0, taxRtB: rate, taxRtC: 0, taxRtD: 0, taxRtE: 8,
    taxAmtA: num(sums.A![1]), taxAmtB: num(sums.B![1]), taxAmtC: num(sums.C![1]), taxAmtD: num(sums.D![1]), taxAmtE: num(sums.E![1]),
    totTaxblAmt: num(totTaxbl), totTaxAmt: num(totTax), totAmt: num(totTaxbl + totTax), prchrAcptcYn: "N",
    remark: credit ? (sale.cn_reason ?? null)?.slice(0, 400) ?? null : null, regrId: "nexaPOS", regrNm: "nexaPOS", modrId: "nexaPOS", modrNm: "nexaPOS",
    receipt: { custTin: sale.customer_pin || null, custMblNo: null, rcptPbctDt: cfm, trdeNm: null, adrs: null, topMsg: null, btmMsg: null, prchrAcptcYn: "N" },
    itemList: lines,
  };
}

/** Tells KRA how much of each item is left now. Best effort: a failure here never undoes a signed receipt (the full sync button fixes it later). */
export async function syncStockMaster(conn: Conn, businessId: bigint, itemCodes: string[]): Promise<{ sent: number; failed: number }> {
  let sent = 0, failed = 0;
  for (const code of [...new Set(itemCodes)]) {
    const [p] = await prisma.$queryRaw<{ stock_quantity: string; tracks_stock: boolean }[]>`select stock_quantity::text, tracks_stock from products where business_id = ${businessId} and kra_item_code = ${code}`;
    if (!p || !p.tracks_stock) continue;
    try {
      await callKra(conn, "saveStockMaster", { itemCd: code, rsdQty: Math.max(0, Number(p.stock_quantity)), regrId: "nexaPOS", regrNm: "nexaPOS", modrId: "nexaPOS", modrNm: "nexaPOS" });
      sent++;
    } catch { failed++; }
  }
  return { sent, failed };
}

/** Registers every active product KRA does not know yet (and re-sends ones whose class changed), then sends stock levels. */
export async function registerAllProducts(businessId: bigint, limit = 200) {
  const row = await settingsRow(businessId);
  if (!row) throw new AppError(400, "Set up eTIMS first");
  const conn = await connectionFor(businessId);
  const [b] = await prisma.$queryRaw<{ vat_registered: boolean }[]>`select vat_registered from businesses where id = ${businessId}`;
  const todo = await prisma.$queryRaw<ProductRow[]>`
    select id, name, barcode, tracks_stock, selling_price::text, tax_class, kra_item_class_code, kra_item_code, kra_registered_at, stock_quantity::text, kra_pkg_unit, kra_qty_unit
      from products where business_id = ${businessId} and is_active and kra_registered_at is null order by id limit ${limit}`;
  let registered = 0, failed = 0, firstError: string | null = null;
  for (const p of todo) {
    try { await registerProduct(conn, businessId, p, row, taxLabel(row.tax_map, b?.vat_registered ?? false, p.tax_class, p.tax_class === "standard" ? 16 : 0)); registered++; }
    catch (e) { failed++; firstError ??= `${p.name}: ${e instanceof Error ? e.message : "failed"}`; }
  }
  const codes = await prisma.$queryRaw<{ kra_item_code: string }[]>`select kra_item_code from products where business_id = ${businessId} and is_active and tracks_stock and kra_registered_at is not null`;
  const stock = await syncStockMaster(conn, businessId, codes.map((c) => c.kra_item_code));
  return { registered, failed, firstError, stockSent: stock.sent, stockFailed: stock.failed };
}

const pmtLabel = (c: string) => ({ "01": "Cash", "02": "Credit", "04": "Cheque", "05": "Card", "06": "Mobile money", "07": "Other" } as Record<string, string>)[c] ?? "Other";
const cents = (n: unknown) => Math.round(Number(n ?? 0) * 100);
/** What the X / Z / PLU reports need from a document, in cents, so reports never have to rebuild the sale. */
export function figuresOf(body: Awaited<ReturnType<typeof buildSalesBody>>, payment: string) {
  const lines = body.itemList as { itemCd: string; itemNm: string; prc: number; qty: number; dcAmt: number; taxTyCd: string; totAmt: number }[];
  const b = body as unknown as Record<string, number>;
  const L = ["A", "B", "C", "D", "E"];
  return {
    total: cents(body.totAmt), tax: cents(body.totTaxAmt), taxable: Object.fromEntries(L.map((k) => [k, cents(b[`taxblAmt${k}`])])), taxAmt: Object.fromEntries(L.map((k) => [k, cents(b[`taxAmt${k}`])])),
    rates: Object.fromEntries(L.map((k) => [k, b[`taxRt${k}`]])), discount: lines.reduce((a, l) => a + cents(l.dcAmt), 0), qty: lines.reduce((a, l) => a + Number(l.qty), 0),
    payment, items: lines.map((l) => ({ code: l.itemCd, name: l.itemNm, price: cents(l.prc), qty: Number(l.qty), total: cents(l.totAmt), label: l.taxTyCd })),
  };
}

/** Parses KRA's yyyyMMddHHmmss (Nairobi time) into a Date. */
function parseKraStamp(s: unknown): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(s ?? ""));
  return m ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+03:00`) : null;
}

type ReceiptRow = { id: bigint; kind: "NS" | "NC"; invoice_no: bigint; status: string };

/** Makes sure the document has a number (gaps never happen: the number is fixed before KRA is asked and reused on every retry). */
async function ensureReceipt(businessId: bigint, saleId: bigint, kind: "NS" | "NC"): Promise<ReceiptRow> {
  return prisma.$transaction(async (tx) => {
    const [ex] = await tx.$queryRaw<ReceiptRow[]>`select id, kind, invoice_no, status from etims_receipts where sale_id = ${saleId} and kind = ${kind}`;
    if (ex) return ex;
    const [n] = await tx.$queryRaw<{ n: bigint }[]>`
      INSERT INTO document_sequences (business_id, kind, next_value) VALUES (${businessId}, 'etims_invoice', 2)
      ON CONFLICT (business_id, kind) DO UPDATE SET next_value = document_sequences.next_value + 1 RETURNING next_value - 1 AS n`;
    const [r] = await tx.$queryRaw<ReceiptRow[]>`insert into etims_receipts (business_id, sale_id, kind, invoice_no) values (${businessId}, ${saleId}, ${kind}, ${n!.n}) returning id, kind, invoice_no, status`;
    return r!;
  });
}

/** Sends one document to KRA. Never throws: a KRA outage must not stop selling, so a failure just leaves it pending to retry. */
export async function signDocument(businessId: bigint, saleId: bigint, kind: "NS" | "NC"): Promise<{ status: "signed" | "pending" | "off"; error?: string }> {
  const row = await settingsRow(businessId);
  if (!row?.enabled) return { status: "off" };
  if (kind === "NC") {
    // A sale made before eTIMS was switched on was never sent to KRA, so cancelling it needs no credit note.
    const [o] = await prisma.$queryRaw<{ n: number }[]>`select 1 as n from etims_receipts where sale_id = ${saleId} and kind = 'NS'`;
    if (!o) return { status: "off" };
  }
  const rec = await ensureReceipt(businessId, saleId, kind);
  if (rec.status === "signed") return { status: "signed" };
  try {
    const conn = await connectionFor(businessId);
    let orig: bigint | null = null;
    if (kind === "NC") {
      const [o] = await prisma.$queryRaw<{ invoice_no: bigint; status: string }[]>`select invoice_no, status from etims_receipts where sale_id = ${saleId} and kind = 'NS'`;
      if (!o) throw new AppError(400, "The original sale was never sent to KRA, so no credit note is needed.");
      if (o.status !== "signed") throw new AppError(409, "The original sale is not signed by KRA yet. Retry it first.");
      orig = o.invoice_no;
    }
    const body = await buildSalesBody(businessId, saleId, kind, rec.invoice_no, orig, conn);
    await prisma.$executeRaw`update etims_receipts set attempts = attempts + 1 where id = ${rec.id}`;
    const reply = await callKra(conn, "saveSales", body);
    const d = (reply.data ?? {}) as Record<string, unknown>;
    const sign = String(d.rcptSign ?? "");
    if (!sign) throw new EtimsError("999", "KRA did not return a receipt signature.");
    const cur = Number(String(d["curRcptNo"] ?? d["curRcptNo "] ?? "").trim()) || null;
    const tot = Number(String(d["totRcptNo"] ?? d["totRcptNo "] ?? "").trim()) || null;
    await prisma.$executeRaw`
      update etims_receipts set status = 'signed', signed_at = now(), last_error = null, kra_rcpt_no = ${cur}, total_rcpt_no = ${tot},
        internal_data = ${String(d.intrlData ?? "").slice(0, 60) || null}, receipt_signature = ${sign.slice(0, 60)}, sdc_id = ${String(d.sdcId ?? "").slice(0, 30) || null},
        sdc_datetime = ${parseKraStamp(d.sdcDateTime)}, figures = ${JSON.stringify(figuresOf(body, pmtLabel(body.pmtTyCd as string)))}::jsonb
      where id = ${rec.id}`;
    await syncStockMaster(conn, businessId, (body.itemList as { itemCd: string }[]).map((l) => l.itemCd));
    return { status: "signed" };
  } catch (e) {
    const msg = (e instanceof Error ? e.message : "Could not sign").slice(0, 300);
    await prisma.$executeRaw`update etims_receipts set last_error = ${msg} where id = ${rec.id}`;
    return { status: "pending", error: msg };
  }
}

/** For the receipt: what KRA said about this sale and its credit note (null when eTIMS is not used for it). */
export async function etimsStatusForSale(businessId: bigint, saleId: bigint) {
  const rows = await prisma.$queryRaw<{ kind: string; status: string; invoice_no: bigint; kra_rcpt_no: bigint | null; total_rcpt_no: bigint | null; internal_data: string | null; receipt_signature: string | null; sdc_id: string | null; sdc_datetime: Date | null; last_error: string | null }[]>`
    select kind, status, invoice_no, kra_rcpt_no, total_rcpt_no, internal_data, receipt_signature, sdc_id, sdc_datetime, last_error from etims_receipts where sale_id = ${saleId} and business_id = ${businessId}`;
  const shape = (r: (typeof rows)[number] | undefined) => r ? { status: r.status, invoiceNo: Number(r.invoice_no), rcptNo: r.kra_rcpt_no === null ? null : Number(r.kra_rcpt_no), totalRcptNo: r.total_rcpt_no === null ? null : Number(r.total_rcpt_no), internalData: r.internal_data, receiptSignature: r.receipt_signature, sdcId: r.sdc_id, sdcDateTime: r.sdc_datetime, error: r.status === "signed" ? null : r.last_error } : null;
  const [cfg] = await prisma.$queryRaw<{ tin: string | null; bhf_id: string; environment: string; taxpayer_name: string | null }[]>`select tin, bhf_id, environment, taxpayer_name from etims_settings where business_id = ${businessId}`;
  return {
    tin: cfg?.tin ?? null, bhfId: cfg?.bhf_id ?? "00", environment: cfg?.environment ?? "sandbox", taxpayerName: cfg?.taxpayer_name ?? null,
    sale: shape(rows.find((r) => r.kind === "NS")), creditNote: shape(rows.find((r) => r.kind === "NC")),
  };
}

/** Retries everything still unsigned for a business, oldest first (sales before their credit notes). */
export async function retryPending(businessId: bigint, limit = 50) {
  const pend = await prisma.$queryRaw<{ sale_id: bigint; kind: "NS" | "NC" }[]>`select sale_id, kind from etims_receipts where business_id = ${businessId} and status = 'pending' order by id limit ${limit}`;
  let signed = 0, failed = 0;
  for (const p of pend) { const r = await signDocument(businessId, p.sale_id, p.kind); if (r.status === "signed") signed++; else failed++; }
  return { tried: pend.length, signed, failed };
}
