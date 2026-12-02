import crypto from "node:crypto";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { requirePublicId } from "../lib/public-id.js";
import { hashSyncToken } from "../sync/sync.service.js";

/** Super Admin: connect a shop's licence to its cloud copy (a mirror business), issue or reset the sync token, and review differences. Raw SQL, like the rest of sync. */

const newToken = () => "nxs_" + crypto.randomBytes(24).toString("base64url");
type Licence = { id: string; status: string; customer_name: string; public_id: string };

async function licence(idText: string): Promise<Licence> {
  const [l] = await prisma.$queryRawUnsafe<Licence[]>(`select id::text, status, customer_name, public_id::text from platform_licences where public_id = $1::uuid`, requirePublicId(idText, "A valid licence ID is required"));
  if (!l) throw new AppError(404, "Licence not found");
  return l;
}
const audit = async (adminId: bigint, action: string, reason: string, l: Licence, extra: Record<string, unknown> = {}) => {
  await prisma.platformAuditLog.create({ data: { adminId, action, reason, details: { licence: l.public_id, ...extra } } });
  await prisma.$executeRawUnsafe(`insert into platform_licence_events (licence_id, admin_id, event, details) values ($1::bigint, $2::bigint, 'updated', $3::jsonb)`, l.id, adminId, JSON.stringify({ cloudCopy: action.replace("sync.", ""), ...extra }));
};

export async function syncOverview(idText: string) {
  const l = await licence(idText);
  const [link] = await prisma.$queryRawUnsafe<any[]>(
    `select s.status, s.install_id::text, s.last_push_at, s.last_ok_at, s.last_error, s.records_received::int as records, s.created_at, b.name as business, b.public_id::text as business_id
       from sync_links s join businesses b on b.id = s.business_id where s.licence_id = $1::bigint`, l.id);
  if (!link) return { linked: false as const, licenceStatus: l.status };
  const [bid] = await prisma.$queryRawUnsafe<{ id: string }[]>(`select business_id::text as id from sync_links where licence_id = $1::bigint`, l.id);
  const diffs = await prisma.$queryRawUnsafe<any[]>(
    `select id::text, entity, record_public_id::text as record, reason, shop_values, cloud_values, status, created_at, resolved_at from sync_differences where business_id = $1::bigint order by (status = 'open') desc, created_at desc limit 100`, bid!.id);
  return {
    linked: true as const, licenceStatus: l.status,
    status: link.status as string, business: link.business as string, businessId: link.business_id as string, installId: link.install_id as string | null,
    lastPushAt: link.last_push_at as Date | null, lastOkAt: link.last_ok_at as Date | null, lastError: link.last_error as string | null, recordsReceived: link.records as number, since: link.created_at as Date,
    differences: diffs.map((d) => ({ id: d.id as string, entity: d.entity as string, recordId: d.record as string, reason: d.reason as string, shopValues: d.shop_values, cloudValues: d.cloud_values, status: d.status as string, at: d.created_at as Date, resolvedAt: d.resolved_at as Date | null })),
  };
}

/** Link a licence to an EXISTING, still-empty cloud business (the shop owner's account, made through the normal invite). Returns the token once; only its hash is kept. */
export async function linkSync(adminId: bigint, idText: string, businessIdText: unknown) {
  const l = await licence(idText);
  if (l.status !== "active") throw new AppError(409, "This licence has been revoked");
  const [biz] = await prisma.$queryRawUnsafe<{ id: string; name: string; sales: number; products: number }[]>(
    `select b.id::text, b.name, (select count(*)::int from sales where business_id = b.id) as sales, (select count(*)::int from products where business_id = b.id) as products from businesses b where b.public_id = $1::uuid`,
    requirePublicId(businessIdText, "Choose the shop's cloud business"));
  if (!biz) throw new AppError(404, "That business was not found");
  if (biz.sales > 0 || biz.products > 0) throw new AppError(409, "That business already has products or sales. The cloud copy must be a fresh business, so the shop's records never mix with others.");
  const token = newToken();
  try {
    await prisma.$executeRawUnsafe(`insert into sync_links (licence_id, business_id, token_hash) values ($1::bigint, $2::bigint, $3)`, l.id, biz.id, hashSyncToken(token));
  } catch (e) {
    if ((e as any)?.meta?.driverAdapterError?.cause?.originalCode === "23505") throw new AppError(409, "This licence already has a cloud copy, or that business is already the copy of another shop.");
    throw e;
  }
  await audit(adminId, "sync.link", `Linked ${l.customer_name} to the cloud business ${biz.name}`, l, { business: biz.name });
  return { token, overview: await syncOverview(idText) };
}

/** A new token replaces the old one at once (a shop using the old one is refused) and the installation lock is cleared, so a replaced computer can connect. */
export async function resetSyncToken(adminId: bigint, idText: string) {
  const l = await licence(idText);
  if (l.status !== "active") throw new AppError(409, "This licence has been revoked");
  const token = newToken();
  const n = await prisma.$executeRawUnsafe(`update sync_links set token_hash = $2, status = 'active', revoked_at = null, install_id = null, last_error = null where licence_id = $1::bigint`, l.id, hashSyncToken(token));
  if (n === 0) throw new AppError(404, "This licence has no cloud copy yet");
  await audit(adminId, "sync.token_reset", `Issued a new sync token for ${l.customer_name}`, l);
  return { token, overview: await syncOverview(idText) };
}

/** Stops syncing. The cloud copy and everything already in it is kept. */
export async function revokeSync(adminId: bigint, idText: string) {
  const l = await licence(idText);
  const n = await prisma.$executeRawUnsafe(`update sync_links set status = 'revoked', revoked_at = now() where licence_id = $1::bigint and status = 'active'`, l.id);
  if (n === 0) throw new AppError(404, "There is no active cloud copy for this licence");
  await audit(adminId, "sync.stop", `Stopped the cloud copy of ${l.customer_name}`, l);
  return syncOverview(idText);
}

export async function resolveDifference(adminId: bigint, idText: string, differenceId: unknown) {
  const l = await licence(idText);
  const did = typeof differenceId === "string" && /^\d{1,15}$/.test(differenceId) ? differenceId : null;
  if (!did) throw new AppError(400, "A valid difference is required");
  const n = await prisma.$executeRawUnsafe(
    `update sync_differences set status = 'resolved', resolved_at = now() where id = $2::bigint and status = 'open' and business_id = (select business_id from sync_links where licence_id = $1::bigint)`, l.id, did);
  if (n === 0) throw new AppError(404, "That difference was not found or is already resolved");
  await audit(adminId, "sync.difference_resolved", `Marked a sync difference as reviewed for ${l.customer_name}`, l, { difference: did });
  return syncOverview(idText);
}

/** Businesses that can still become a cloud copy: no products or sales, not already linked, not deleted. */
export async function syncCandidates() {
  return (await prisma.$queryRawUnsafe<{ id: string; name: string; created_at: Date }[]>(
    `select b.public_id::text as id, b.name, b.created_at from businesses b
      where b.deleted_at is null and not exists (select 1 from sync_links s where s.business_id = b.id)
        and not exists (select 1 from sales where business_id = b.id) and not exists (select 1 from products where business_id = b.id)
      order by b.created_at desc limit 200`)).map((b) => ({ id: b.id, name: b.name, createdAt: b.created_at }));
}
