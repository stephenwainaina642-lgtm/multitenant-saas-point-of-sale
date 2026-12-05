import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { createInventoryMovement } from "../inventory/inventory.service.js";

/**
 * Pharmacy module: drug details, batches with expiry (sold first-expiry-first-out), and a dispensing register.
 * Batches sit beside normal stock: the product's stock total stays the truth, batches say what it is made of.
 * Raw SQL because the generated Prisma client does not know these tables.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = (v: unknown, max: number) => {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length > max) throw new AppError(400, `Text is too long (max ${max} characters)`);
  return s || null;
};

export type Dispensing = { patientName?: string; patientIdNo?: string; shaMemberNo?: string; prescriber?: string; prescriberRegNo?: string; prescriptionRef?: string };

export async function pharmacyEnabled(businessId: bigint) {
  const [r] = await prisma.$queryRaw<{ on: boolean }[]>`select 'pharmacy' = any(modules) as on from businesses where id = ${businessId}`;
  return Boolean(r?.on);
}

async function productId(businessId: bigint, publicId: unknown) {
  const id = String(publicId ?? "");
  if (!UUID.test(id)) throw new AppError(404, "Product not found");
  const [p] = await prisma.$queryRaw<{ id: bigint; tracks_stock: boolean }[]>`select id, tracks_stock from products where public_id = ${id}::uuid and business_id = ${businessId} and is_active`;
  if (!p) throw new AppError(404, "Product not found");
  return p;
}

export async function setItem(businessId: bigint, publicProductId: string, b: Record<string, unknown>) {
  const p = await productId(businessId, publicProductId);
  const rx = b.requiresPrescription === true || b.controlled === true;
  const controlled = b.controlled === true;
  await prisma.$executeRaw`
    insert into pharmacy_items (product_id, business_id, generic_name, strength, dosage_form, requires_prescription, controlled, sha_code, updated_at)
    values (${p.id}, ${businessId}, ${clean(b.genericName, 255)}, ${clean(b.strength, 100)}, ${clean(b.dosageForm, 100)}, ${rx}, ${controlled}, ${clean(b.shaCode, 60)}, now())
    on conflict (product_id) do update set generic_name = excluded.generic_name, strength = excluded.strength, dosage_form = excluded.dosage_form,
      requires_prescription = excluded.requires_prescription, controlled = excluded.controlled, sha_code = excluded.sha_code, updated_at = now()`;
}

export async function listItems(businessId: bigint) {
  const rows = await prisma.$queryRaw<any[]>`
    select p.public_id::text as id, p.name, p.stock_quantity::float as stock, p.tracks_stock,
      (select coalesce(sum(remaining_quantity), 0)::float from pharmacy_batches b where b.product_id = p.id) as batched,
      i.generic_name, i.strength, i.dosage_form, coalesce(i.requires_prescription, false) as rx, coalesce(i.controlled, false) as controlled, i.sha_code
    from products p left join pharmacy_items i on i.product_id = p.id
    where p.business_id = ${businessId} and p.is_active order by p.name limit 1000`;
  return rows.map((r) => ({ id: r.id, name: r.name, stock: r.stock, batched: r.batched, tracksStock: r.tracks_stock, genericName: r.generic_name, strength: r.strength, dosageForm: r.dosage_form, requiresPrescription: r.rx, controlled: r.controlled, shaCode: r.sha_code }));
}

/** Receives a batch: records it and adds the quantity to stock in one step. */
export async function receiveBatch(businessId: bigint, branchId: bigint | undefined, userId: string, b: Record<string, unknown>) {
  const p = await productId(businessId, b.productId);
  if (!p.tracks_stock) throw new AppError(400, "This product does not track stock");
  const batchNo = clean(b.batchNo, 100);
  if (!batchNo) throw new AppError(400, "Enter the batch number");
  const qty = Number(b.quantity);
  if (!Number.isFinite(qty) || qty <= 0) throw new AppError(400, "Quantity must be more than zero");
  const expiry = String(b.expiryDate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry) || Number.isNaN(Date.parse(expiry))) throw new AppError(400, "Enter the expiry date");
  const [dup] = await prisma.$queryRaw<{ id: bigint }[]>`select id from pharmacy_batches where product_id = ${p.id} and batch_no = ${batchNo}`;
  if (dup) throw new AppError(409, "This batch number is already recorded for this product");
  await createInventoryMovement(String(businessId), branchId ?? (await mainBranch(businessId)), { productId: String(b.productId), type: "IN", quantity: qty, reference: `Batch ${batchNo}`, notes: "Pharmacy batch received" } as never);
  await prisma.$executeRaw`insert into pharmacy_batches (business_id, product_id, batch_no, expiry_date, received_quantity, remaining_quantity, supplier, created_by)
    values (${businessId}, ${p.id}, ${batchNo}, ${expiry}::date, ${qty}, ${qty}, ${clean(b.supplier, 255)}, ${Number(userId) || null})`;
}

async function mainBranch(businessId: bigint) {
  const [r] = await prisma.$queryRaw<{ id: bigint }[]>`select id from branches where business_id = ${businessId} order by is_main desc, id limit 1`;
  if (!r) throw new AppError(400, "No branch found");
  return r.id;
}

export async function listBatches(businessId: bigint, includeEmpty: boolean) {
  const rows = await prisma.$queryRaw<any[]>`
    select b.public_id::text as id, p.public_id::text as product_id, p.name, b.batch_no, b.expiry_date::text as expiry, b.received_quantity::float as received,
      b.remaining_quantity::float as remaining, b.supplier, (b.expiry_date - current_date) as days_left
    from pharmacy_batches b join products p on p.id = b.product_id
    where b.business_id = ${businessId} and (${includeEmpty} or b.remaining_quantity > 0)
    order by b.expiry_date, p.name limit 1000`;
  return rows.map((r) => ({ id: r.id, productId: r.product_id, productName: r.name, batchNo: r.batch_no, expiryDate: r.expiry, received: r.received, remaining: r.remaining, supplier: r.supplier, daysLeft: Number(r.days_left), status: Number(r.days_left) < 0 ? "expired" : Number(r.days_left) <= 90 ? "expiring" : "ok" }));
}

/** Throws if a prescription-only item is in the sale without patient and prescriber details. */
export async function checkPrescriptions(businessId: bigint, productPublicIds: string[], d: Dispensing | undefined) {
  if (!(await pharmacyEnabled(businessId))) return;
  const ids = productPublicIds.filter((x) => UUID.test(x));
  if (!ids.length) return;
  const rx = await prisma.$queryRaw<{ name: string; controlled: boolean }[]>`
    select p.name, i.controlled from pharmacy_items i join products p on p.id = i.product_id
    where i.business_id = ${businessId} and i.requires_prescription and p.public_id = any(${ids}::uuid[])`;
  if (!rx.length) return;
  const ok = d && clean(d.patientName, 255) && (clean(d.prescriber, 255) || clean(d.prescriptionRef, 100));
  if (!ok) throw new AppError(400, `${rx[0]!.name} needs a prescription. Enter the patient's name and the prescriber or prescription number.`);
  if (rx.some((r) => r.controlled) && !clean(d!.patientIdNo, 60)) throw new AppError(400, "A controlled drug needs the patient's ID number.");
}

/** After a sale: take the quantities from the oldest-expiry batches, and write the dispensing register. Never blocks the sale. */
export async function afterSale(businessId: bigint, saleId: bigint, userId: string, d: Dispensing | undefined, recordAll = false) {
  try {
    if (!(await pharmacyEnabled(businessId))) return;
    const lines = await prisma.$queryRaw<{ product_id: bigint; qty: number; rx: boolean }[]>`
      select si.product_id, sum(si.quantity)::float as qty, coalesce(bool_or(i.requires_prescription), false) as rx
      from sale_items si left join pharmacy_items i on i.product_id = si.product_id where si.sale_id = ${saleId} group by si.product_id`;
    for (const l of lines) {
      let need = l.qty, used: string[] = [];
      const batches = await prisma.$queryRaw<{ id: bigint; batch_no: string; remaining: number }[]>`
        select id, batch_no, remaining_quantity::float as remaining from pharmacy_batches
        where product_id = ${l.product_id} and remaining_quantity > 0 and expiry_date >= current_date order by expiry_date, id`;
      for (const b of batches) {
        if (need <= 0) break;
        const take = Math.min(need, b.remaining);
        await prisma.$executeRaw`update pharmacy_batches set remaining_quantity = remaining_quantity - ${take} where id = ${b.id} and remaining_quantity >= ${take}`;
        await prisma.$executeRaw`insert into pharmacy_batch_usage (sale_id, batch_id, used_quantity) values (${saleId}, ${b.id}, ${take})`;
        used.push(b.batch_no); need -= take;
      }
      if ((l.rx || recordAll) && d) {
        await prisma.$executeRaw`insert into pharmacy_dispensing (business_id, sale_id, product_id, quantity, batch_no, patient_name, patient_id_no, sha_member_no, prescriber, prescriber_reg_no, prescription_ref, created_by)
          values (${businessId}, ${saleId}, ${l.product_id}, ${l.qty}, ${used.join(", ") || null}, ${clean(d.patientName, 255)}, ${clean(d.patientIdNo, 60)}, ${clean(d.shaMemberNo, 60)}, ${clean(d.prescriber, 255)}, ${clean(d.prescriberRegNo, 60)}, ${clean(d.prescriptionRef, 100)}, ${Number(userId) || null})`;
      }
    }
  } catch (e) { console.error("Pharmacy after-sale error:", e); }
}

/** A voided sale puts its goods back into the batches they came from. Never blocks the void. */
export async function restoreBatches(businessId: bigint, publicSaleId: string) {
  try {
    if (!UUID.test(publicSaleId) || !(await pharmacyEnabled(businessId))) return;
    const [sale] = await prisma.$queryRaw<{ id: bigint }[]>`select id from sales where public_id = ${publicSaleId}::uuid and business_id = ${businessId}`;
    if (!sale) return;
    const claimed = await prisma.$queryRaw<{ batch_id: bigint; used_quantity: number }[]>`
      update pharmacy_batch_usage set restored = true where sale_id = ${sale.id} and not restored returning batch_id, used_quantity::float as used_quantity`;
    for (const u of claimed) {
      await prisma.$executeRaw`update pharmacy_batches set remaining_quantity = least(received_quantity, remaining_quantity + ${u.used_quantity}) where id = ${u.batch_id}`;
    }
  } catch (e) { console.error("Pharmacy restore error:", e); }
}

export async function dispensingRegister(businessId: bigint, from?: string, to?: string, controlledOnly = false) {
  const f = /^\d{4}-\d{2}-\d{2}$/.test(from ?? "") ? from! : "1970-01-01";
  const t = /^\d{4}-\d{2}-\d{2}$/.test(to ?? "") ? to! : "2999-12-31";
  const rows = await prisma.$queryRaw<any[]>`
    select d.created_at, p.name, d.quantity::float as qty, d.batch_no, d.patient_name, d.patient_id_no, d.sha_member_no, d.prescriber, d.prescriber_reg_no, d.prescription_ref,
      s.receipt_number, coalesce(i.controlled, false) as controlled, i.sha_code, i.generic_name, i.strength
    from pharmacy_dispensing d join products p on p.id = d.product_id left join pharmacy_items i on i.product_id = d.product_id left join sales s on s.id = d.sale_id
    where d.business_id = ${businessId} and (d.created_at at time zone 'Africa/Nairobi')::date between ${f}::date and ${t}::date and (${!controlledOnly} or coalesce(i.controlled, false))
    order by d.created_at desc limit 5000`;
  return rows.map((r) => ({ date: r.created_at, product: r.name, genericName: r.generic_name, strength: r.strength, quantity: r.qty, batchNo: r.batch_no, patientName: r.patient_name, patientIdNo: r.patient_id_no,
    shaMemberNo: r.sha_member_no, prescriber: r.prescriber, prescriberRegNo: r.prescriber_reg_no, prescriptionRef: r.prescription_ref, receiptNumber: r.receipt_number, controlled: r.controlled, shaCode: r.sha_code }));
}

/**
 * SHA covers part of a sale. The till sends the whole total as paid; here the payment is split so the cash drawer only holds the
 * patient's share, and a claim tracks the SHA share until SHA pays. Never more than what was paid.
 */
export async function recordShaShare(businessId: bigint, saleId: bigint, userId: string, shaCover: number, d: Dispensing | undefined) {
  const member = clean(d?.shaMemberNo, 60);
  if (!member) return;
  await prisma.$transaction(async (tx) => {
    const pays = await tx.$queryRaw<{ id: bigint; amount: number }[]>`select id, amount::float as amount from payments where sale_id = ${saleId} order by id`;
    const paidTotal = pays.reduce((n, p) => n + Math.round(p.amount * 100), 0);
    const cents = Math.min(Math.round(shaCover * 100), paidTotal);
    if (cents <= 0) return;
    // Take the SHA share off the payments, newest first, and record it as its own 'sha' payment.
    let left = cents;
    for (const p of [...pays].reverse()) {
      if (left <= 0) break;
      const take = Math.min(left, Math.round(p.amount * 100));
      if (take === Math.round(p.amount * 100)) await tx.$executeRaw`delete from payments where id = ${p.id}`;
      else await tx.$executeRaw`update payments set amount = amount - ${take / 100} where id = ${p.id}`;
      left -= take;
    }
    const [c] = await tx.$queryRaw<{ id: bigint }[]>`
      insert into pharmacy_claims (business_id, sale_id, sha_member_no, amount, created_by) values (${businessId}, ${saleId}, ${member}, ${cents / 100}, ${Number(userId) || null}) returning id`;
    // Remember the number on the customer (only when they have none yet), so the till can fill it in next time.
    await tx.$executeRaw`update customers set sha_member_no = ${member.replace(/\s+/g, "").toUpperCase().slice(0, 60)}
      where sha_member_no is null and id = (select customer_id from sales where id = ${saleId} and business_id = ${businessId})`;
    await tx.$executeRaw`insert into payments (business_id, sale_id, amount, method, reference, notes, created_by)
      values (${businessId}, ${saleId}, ${cents / 100}, 'sha', ${`SHA claim ${c!.id}`}, 'Covered by SHA: claim pending', ${Number(userId) || null})`;
  });
}

export async function listClaims(businessId: bigint, status?: string) {
  const st = ["pending", "submitted", "paid", "rejected", "cancelled"].includes(status ?? "") ? status! : null;
  const rows = await prisma.$queryRaw<any[]>`
    select c.public_id::text as id, c.sha_member_no, c.amount::float as amount, c.status, c.claim_ref, c.paid_amount::float as paid_amount, c.note, c.submitted_at, c.settled_at, c.created_at,
      s.receipt_number, s.total::float as total,
      (select string_agg(distinct d.patient_name, ', ') from pharmacy_dispensing d where d.sale_id = c.sale_id) as patient
    from pharmacy_claims c join sales s on s.id = c.sale_id
    where c.business_id = ${businessId} and (${st}::text is null or c.status = ${st}::text) order by c.created_at desc limit 1000`;
  const sums = await prisma.$queryRaw<{ status: string; n: number; amount: number }[]>`select status, count(*)::int as n, sum(amount)::float as amount from pharmacy_claims where business_id = ${businessId} group by status`;
  return {
    totals: Object.fromEntries(sums.map((x) => [x.status, { count: x.n, amount: x.amount }])),
    claims: rows.map((r) => ({ id: r.id, shaMemberNo: r.sha_member_no, amount: r.amount, status: r.status, claimRef: r.claim_ref, paidAmount: r.paid_amount, note: r.note, submittedAt: r.submitted_at, settledAt: r.settled_at, createdAt: r.created_at, receiptNumber: r.receipt_number, saleTotal: r.total, patient: r.patient })),
  };
}

const NEXT: Record<string, string[]> = { pending: ["submitted", "paid", "rejected"], submitted: ["paid", "rejected"], rejected: ["submitted"] };
export async function moveClaim(businessId: bigint, publicId: string, b: Record<string, unknown>) {
  if (!UUID.test(publicId)) throw new AppError(404, "Claim not found");
  const to = String(b.status ?? "");
  const [c] = await prisma.$queryRaw<{ id: bigint; status: string; amount: number }[]>`select id, status, amount::float as amount from pharmacy_claims where public_id = ${publicId}::uuid and business_id = ${businessId}`;
  if (!c) throw new AppError(404, "Claim not found");
  if (!(NEXT[c.status] ?? []).includes(to)) throw new AppError(409, `A ${c.status} claim cannot be marked ${to || "empty"}.`);
  const ref = clean(b.claimRef, 100), note = clean(b.note, 500);
  if (to === "paid") {
    const paid = b.paidAmount === undefined || b.paidAmount === "" ? c.amount : Number(b.paidAmount);
    if (!Number.isFinite(paid) || paid < 0) throw new AppError(400, "Enter the amount SHA paid");
    const n = await prisma.$executeRaw`update pharmacy_claims set status = 'paid', paid_amount = ${paid}, settled_at = now(), claim_ref = coalesce(${ref}, claim_ref), note = coalesce(${note}, note) where id = ${c.id} and status = ${c.status}`;
    if (!n) throw new AppError(409, "This claim changed. Reload and try again.");
  } else if (to === "submitted") {
    const n = await prisma.$executeRaw`update pharmacy_claims set status = 'submitted', submitted_at = now(), settled_at = null, claim_ref = coalesce(${ref}, claim_ref), note = coalesce(${note}, note) where id = ${c.id} and status = ${c.status}`;
    if (!n) throw new AppError(409, "This claim changed. Reload and try again.");
  } else {
    if (!note) throw new AppError(400, "Say why SHA rejected it");
    const n = await prisma.$executeRaw`update pharmacy_claims set status = 'rejected', settled_at = now(), note = ${note}, claim_ref = coalesce(${ref}, claim_ref) where id = ${c.id} and status = ${c.status}`;
    if (!n) throw new AppError(409, "This claim changed. Reload and try again.");
  }
}
