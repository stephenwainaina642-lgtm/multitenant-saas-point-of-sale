import { createHash, randomBytes } from "node:crypto";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { resolvePermissions } from "../auth/permissions.js";
import { ask, type Answer } from "./assistant.js";
import { converse, provider } from "./agent.js";

/**
 * Voice keys: a long secret a person puts in their phone's assistant (an iPhone Shortcut, an Android voice app).
 * The key can only ask the assistant's read-only questions, for one business, as one person with that person's current permissions.
 * Only a hash is stored, so a key is shown once and cannot be recovered; a lost key is revoked and replaced.
 */
const hash = (key: string) => createHash("sha256").update(key).digest("hex");
/** The voice assistant is for the business owner only, and only where the platform team has switched the module on. */
async function ownerAndModules(businessId: bigint, userId: bigint, needModule = true) {
  const [b] = await prisma.$queryRaw<{ owner: bigint | null; modules: string[] }[]>`select owner_user_id as owner, modules from businesses where id = ${businessId}`;
  if (!b || b.owner === null || b.owner !== userId) throw new AppError(403, "Only the business owner can use the voice assistant.");
  if (needModule && !b.modules.includes("assistant")) throw new AppError(403, "The voice assistant is not switched on for this business. Contact support to add it.");
  return new Set(b.modules);
}
/** Questions the AI may answer per business per day (Nairobi day). Env ASSISTANT_DAILY_LIMIT, default 300. */
export const dailyLimit = () => { const n = Number(process.env.ASSISTANT_DAILY_LIMIT); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 300; };
export async function usageToday(businessId: bigint) {
  const [r] = await prisma.$queryRaw<{ q: number }[]>`select coalesce(sum(questions), 0)::int as q from assistant_usage where business_id = ${businessId} and usage_date = (now() at time zone 'Africa/Nairobi')::date`;
  return { today: r?.q ?? 0, limit: dailyLimit() };
}
/** Takes one question from today's allowance. False when it is used up. */
export async function takeQuestion(businessId: bigint): Promise<boolean> {
  const limit = dailyLimit();
  const rows = await prisma.$queryRaw<{ questions: number }[]>`
    insert into assistant_usage (business_id, usage_date, questions) values (${businessId}, (now() at time zone 'Africa/Nairobi')::date, 1)
    on conflict (business_id, usage_date) do update set questions = assistant_usage.questions + 1 where assistant_usage.questions < ${limit}
    returning questions`;
  return rows.length > 0;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function createKey(businessId: bigint, userId: bigint, labelRaw: unknown, canActRaw?: unknown) {
  const canAct = canActRaw === true;
  await ownerAndModules(businessId, userId);
  const label = typeof labelRaw === "string" ? labelRaw.trim() : "";
  if (!label) throw new AppError(400, "Give this key a name, for example My iPhone");
  if (label.length > 60) throw new AppError(400, "The name is too long (60 characters at most)");
  const [n] = await prisma.$queryRaw<{ n: number }[]>`select count(*)::int as n from assistant_keys where business_id = ${businessId} and user_id = ${userId} and revoked_at is null`;
  if (n!.n >= 5) throw new AppError(409, "You already have 5 active voice keys. Revoke one you no longer use first.");
  const key = `nxv_${randomBytes(24).toString("base64url")}`;
  const [row] = await prisma.$queryRaw<{ id: string }[]>`insert into assistant_keys (business_id, user_id, label, key_hash, hint, can_act) values (${businessId}, ${userId}, ${label}, ${hash(key)}, ${key.slice(-4)}, ${canAct}) returning public_id::text as id`;
  return { id: row!.id, label, key, hint: key.slice(-4), canAct };
}

export async function listKeys(businessId: bigint, userId: bigint) {
  await ownerAndModules(businessId, userId, false);
  const rows = await prisma.$queryRaw<{ id: string; label: string; hint: string; created_at: Date; last_used_at: Date | null; revoked_at: Date | null; can_act: boolean }[]>`
    select public_id::text as id, label, hint, created_at, last_used_at, revoked_at, can_act from assistant_keys where business_id = ${businessId} and user_id = ${userId} order by created_at desc limit 50`;
  return { keys: rows.map((r) => ({ id: r.id, label: r.label, hint: r.hint, createdAt: r.created_at, lastUsedAt: r.last_used_at, revoked: r.revoked_at !== null, canAct: r.can_act })), usage: await usageToday(businessId) };
}

export async function revokeKey(businessId: bigint, userId: bigint, publicId: string) {
  await ownerAndModules(businessId, userId, false);
  if (!UUID.test(publicId)) throw new AppError(404, "Key not found");
  const n = await prisma.$executeRaw`update assistant_keys set revoked_at = now() where public_id = ${publicId}::uuid and business_id = ${businessId} and user_id = ${userId} and revoked_at is null`;
  if (!n) throw new AppError(404, "Key not found");
}

const hits = new Map<string, number[]>();
function limited(id: string) {
  const now = Date.now();
  const recent = (hits.get(id) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(id, recent);
  if (hits.size > 5000) for (const [k, v] of hits) if (v.every((t) => now - t > 60_000)) hits.delete(k);
  return recent.length > 30;
}

/** What a voice assistant should read out: short, with money said as shillings. */
export function speechOf(a: Answer): string {
  const money = (s: string) => s.replace(/KSh\s?([\d,]+(?:\.\d+)?)/g, "$1 shillings");
  if (a.intent === "unknown") return "Sorry, I did not understand. You can ask about sales, profit, expenses, best sellers, who owes you, or what is running low.";
  const rows = (a.rows ?? []).slice(0, 3).map((r) => `${r.label.replace(/^\d+\.\s*/, "")}: ${money(r.value)}`);
  return [money(a.answer), ...rows].join(". ").replace(/\.\./g, ".");
}

export async function voiceAsk(keyRaw: unknown, question: unknown, langRaw?: unknown) {
  const key = typeof keyRaw === "string" ? keyRaw.trim() : "";
  if (!/^nxv_[A-Za-z0-9_-]{20,80}$/.test(key)) throw new AppError(401, "Voice key is missing or not valid");
  const [k] = await prisma.$queryRaw<{ id: bigint; business_id: bigint; user_id: bigint; can_act: boolean }[]>`select id, business_id, user_id, can_act from assistant_keys where key_hash = ${hash(key)} and revoked_at is null`;
  if (!k) throw new AppError(401, "Voice key is missing or not valid");
  if (limited(String(k.id))) throw new AppError(429, "Too many questions. Wait a minute and try again.");
  // The person must still belong to the business, with a role that can see reports.
  const m = await prisma.businessUser.findFirst({
    where: { userId: k.user_id, businessId: k.business_id, isActive: true, business: { isActive: true, approvalStatus: "approved", deletedAt: null }, user: { isActive: true } },
    include: { role: true, business: { select: { ownerUserId: true } } },
  });
  if (!m) throw new AppError(403, "This key no longer has access");
  const perms = resolvePermissions(m.role.name, m.role.permissions, m.business.ownerUserId === k.user_id);
  if (!perms.has("reports.view")) throw new AppError(403, "This person can no longer see reports");
  const modules = await ownerAndModules(k.business_id, k.user_id);
  await prisma.$executeRaw`update assistant_keys set last_used_at = now() where id = ${k.id}`;
  let aiNote = "";
  if (provider() && !(await takeQuestion(k.business_id))) {
    aiNote = `Today's AI limit (${dailyLimit()} questions) is used up, so this is the basic assistant until tomorrow.`;
  } else if (provider()) {
    if (typeof question !== "string" || !question.trim()) throw new AppError(400, "Say something first");
    try {
      const branchId = m.branchId ?? null;
      const r = await converse({ businessId: k.business_id, userId: k.user_id, keyId: String(k.id), lang: langRaw === "sw" ? "sw" : "en", canAct: k.can_act, modules, perms, branchId, canSeeAllBranches: perms.has("branches.all") }, question);
      return { speech: r.speech, answer: { intent: r.pending ? "confirm" : "chat", title: "Ask nexaPOS", answer: r.speech } as Answer };
    } catch (e) {
      if (e instanceof AppError && e.status < 500 && e.status !== 503) throw e;
      // The AI service is down or out of quota: the built-in question matcher still answers the usual questions.
      console.error("[assistant] AI call failed, using the built-in matcher:", e instanceof Error ? e.message : e);
      aiNote = `The AI did not answer (${(e instanceof Error ? e.message : "error").replace(/key=[^&\s]+/g, "key=…").slice(0, 220)}), so this is the basic assistant.`;
    }
  } else aiNote = "The AI is not switched on: the server has no GEMINI_API_KEY or ANTHROPIC_API_KEY.";
  const a = await ask(k.business_id, question);
  return { speech: speechOf(a), answer: a, aiNote };
}
