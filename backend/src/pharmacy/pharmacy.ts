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
export async function afterSale(businessId: bigint, saleId: bigint, userId: string, d: Dispensing | undefined) {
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
      if (l.rx && d) {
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
