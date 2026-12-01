import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import prisma from "./prisma.js";
import { AppError } from "./errors.js";

/**
 * Recovery code for the OFFLINE shop server only. There is no e-mail on that install, so "forgot password" would
 * otherwise mean losing the data. The code is shown once to the owner at first sign-up (and again only when the owner
 * makes a new one while signed in). Only a salted hash is kept, in a file next to the licence. 80 random bits make
 * guessing pointless, and 5 wrong tries lock the endpoint for 15 minutes anyway.
 */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // 31 characters, no 0/O/1/I/L
const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60_000;

type Stored = { userPublicId: string; salt: string; hash: string; createdAt: string; failures: number; lockedUntil: string | null };

const dir = () => (process.env.RECOVERY_DIR ?? process.env.LICENCE_DIR ?? "").trim() || path.resolve("licence");
const file = () => path.join(dir(), "recovery.json");
const read = (): Stored | null => { try { return JSON.parse(fs.readFileSync(file(), "utf8")); } catch { return null; } };
const write = (s: Stored) => { fs.mkdirSync(dir(), { recursive: true }); const t = file() + ".tmp"; fs.writeFileSync(t, JSON.stringify(s), { mode: 0o600 }); fs.renameSync(t, file()); };
const normalise = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
const digest = (code: string, salt: string) => crypto.scryptSync(normalise(code), salt, 32).toString("hex");
export const isLocalServer = () => process.env.LOCAL_SERVER === "1";

function newCode(): string {
  const bytes = crypto.randomBytes(16);
  let s = "";
  for (let i = 0; i < 16; i++) s += ALPHABET[bytes[i]! % ALPHABET.length];
  return s.match(/.{4}/g)!.join("-");
}

/** Makes (and stores the hash of) a new recovery code for this owner. The returned code is the only copy. */
export function createRecoveryCode(userPublicId: string): string {
  const code = newCode();
  const salt = crypto.randomBytes(16).toString("hex");
  write({ userPublicId, salt, hash: digest(code, salt), createdAt: new Date().toISOString(), failures: 0, lockedUntil: null });
  return code;
}

export function recoveryStatus() { return { local: true as const, configured: read() !== null }; }
export function recoveryOwnerPublicId() { return read()?.userPublicId ?? null; }

/** Sets a new password for the recovery owner when the code is right. Returns a fresh code (the used one stops working). */
export async function resetWithRecoveryCode(code: string, newPassword: string): Promise<{ newRecoveryCode: string; email: string }> {
  if (typeof newPassword !== "string" || newPassword.length < 8) throw new AppError(400, "New password must be at least 8 characters");
  if (Buffer.byteLength(newPassword, "utf8") > 72) throw new AppError(400, "New password must be at most 72 bytes long");
  const s = read();
  if (!s) throw new AppError(404, "No recovery code has been set up on this computer.");
  const now = Date.now();
  if (s.lockedUntil && new Date(s.lockedUntil).getTime() > now) throw new AppError(429, "Too many wrong codes. Try again in 15 minutes.");
  const given = Buffer.from(digest(String(code ?? ""), s.salt), "hex");
  const ok = crypto.timingSafeEqual(given, Buffer.from(s.hash, "hex"));
  if (!ok) {
    const failures = s.failures + 1;
    write({ ...s, failures: failures >= MAX_FAILURES ? 0 : failures, lockedUntil: failures >= MAX_FAILURES ? new Date(now + LOCK_MS).toISOString() : null });
    throw new AppError(400, "That recovery code is not right. Check it and try again.");
  }
  const user = await prisma.user.findFirst({ where: { publicId: s.userPublicId, isActive: true }, select: { id: true, email: true } });
  if (!user) throw new AppError(404, "The account for this recovery code no longer exists.");
  const at = new Date();
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(newPassword, 12), sessionsValidAfter: at, updatedAt: at } });
  return { newRecoveryCode: createRecoveryCode(s.userPublicId), email: user.email };
}
