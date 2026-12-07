import crypto from "node:crypto";
import prisma from "../lib/prisma.js";
import { AppError } from "../lib/errors.js";
import { decryptSecret, encryptSecret, newTotpSecret, otpauthUri, verifyTotp } from "../platform/totp.js";
import { confirmPassword } from "./auth.service.js";

/**
 * Optional two-factor sign-in: after the password, an authenticator-app code (or a single-use recovery code).
 * The secret is stored encrypted; a code can be used once; recovery codes are stored only as hashes.
 */
type Row = { secret_enc: string; enabled: boolean; last_step: string | number | bigint; recovery_hashes: string[] };

const ISSUER = "nexaPOS";
const RECOVERY_COUNT = 10;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const recoveryHash = (code: string) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is not set");
  return crypto.createHmac("sha256", secret).update(`recovery:${code.replace(/[^A-Za-z0-9]/g, "").toUpperCase()}`).digest("hex");
};
function newRecoveryCodes() {
  return Array.from({ length: RECOVERY_COUNT }, () => {
    const c = Array.from(crypto.randomBytes(10), (b) => ALPHABET[b % ALPHABET.length]).join("");
    return `${c.slice(0, 5)}-${c.slice(5)}`;
  });
}

async function rowOf(userId: bigint): Promise<Row | null> {
  const [r] = await prisma.$queryRaw<Row[]>`select secret_enc, enabled, last_step, recovery_hashes from user_two_factor where user_id = ${userId}`;
  return r ?? null;
}

export async function twoFactorEnabled(userId: bigint) { return (await rowOf(userId))?.enabled === true; }

export async function twoFactorStatus(userId: bigint) {
  const r = await rowOf(userId);
  return { enabled: r?.enabled === true, recoveryLeft: r?.enabled ? r.recovery_hashes.length : 0 };
}

/** Starts (or restarts) setup. Needs the account password. Nothing is enforced until the first code is confirmed. */
export async function beginTwoFactor(userId: bigint, password: string) {
  await confirmPassword(userId, password);
  if (await twoFactorEnabled(userId)) throw new AppError(409, "Two-factor sign-in is already on. Turn it off first to set it up again.");
  const [u] = await prisma.$queryRaw<{ email: string }[]>`select email from users where id = ${userId}`;
  const secret = newTotpSecret();
  const enc = encryptSecret(secret);
  await prisma.$executeRaw`insert into user_two_factor (user_id, secret_enc) values (${userId}, ${enc})
    on conflict (user_id) do update set secret_enc = excluded.secret_enc, enabled = false, last_step = 0, recovery_hashes = array[]::text[], enabled_at = null`;
  return { secret, uri: otpauthUri(secret, u?.email ?? "account", ISSUER) };
}

/** Confirms the first code, switches it on, and returns the recovery codes (shown once). */
export async function enableTwoFactor(userId: bigint, code: string) {
  const r = await rowOf(userId);
  if (!r) throw new AppError(409, "Start the setup first");
  if (r.enabled) throw new AppError(409, "Two-factor sign-in is already on");
  const step = verifyTotp(decryptSecret(r.secret_enc), String(code).trim(), 0);
  if (step === null) throw new AppError(400, "That code is not right. Check the code in your authenticator app and try again.");
  const codes = newRecoveryCodes();
  await prisma.$executeRaw`update user_two_factor set enabled = true, enabled_at = now(), last_step = ${BigInt(step)}, recovery_hashes = ${codes.map(recoveryHash)}::text[] where user_id = ${userId}`;
  return { recoveryCodes: codes };
}

/** True when the code is a valid authenticator code (used once) or an unused recovery code (burned). */
export async function checkSecondFactor(userId: bigint, codeIn: unknown): Promise<boolean> {
  const r = await rowOf(userId);
  if (!r?.enabled || typeof codeIn !== "string") return false;
  const code = codeIn.trim();
  if (/^\d{6}$/.test(code)) {
    const step = verifyTotp(decryptSecret(r.secret_enc), code, Number(r.last_step));
    if (step === null) return false;
    // The step only moves forward, so the same code can never be used twice, even by two requests at once.
    const n = await prisma.$executeRaw`update user_two_factor set last_step = ${BigInt(step)} where user_id = ${userId} and last_step < ${BigInt(step)}`;
    return n === 1;
  }
  if (code.replace(/[^A-Za-z0-9]/g, "").length !== 10) return false;
  const h = recoveryHash(code);
  const n = await prisma.$executeRaw`update user_two_factor set recovery_hashes = array_remove(recovery_hashes, ${h}) where user_id = ${userId} and ${h} = any(recovery_hashes)`;
  return n === 1;
}

export async function disableTwoFactor(userId: bigint, password: string, code: string) {
  await confirmPassword(userId, password);
  if (!(await twoFactorEnabled(userId))) throw new AppError(409, "Two-factor sign-in is not on");
  if (!(await checkSecondFactor(userId, code))) throw new AppError(401, "That code is not right");
  await prisma.$executeRaw`delete from user_two_factor where user_id = ${userId}`;
}

/** Used by the platform team when an owner has lost both their phone and their recovery codes. */
export async function clearTwoFactor(userId: bigint) { await prisma.$executeRaw`delete from user_two_factor where user_id = ${userId}`; }
