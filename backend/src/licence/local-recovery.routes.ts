import { Router } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess, type BusinessRequest } from "../auth/business.middleware.js";
import { confirmPassword } from "../auth/auth.service.js";
import prisma from "../lib/prisma.js";
import { createRecoveryCode, recoveryStatus, resetWithRecoveryCode } from "../lib/local-recovery.js";
import { AppError } from "../lib/errors.js";

/** Only mounted on the offline shop server. */
const router = Router();
router.get("/", (_req, res) => { res.json({ success: true, data: recoveryStatus() }); });

router.post("/reset", async (req, res, next) => {
  try {
    const r = await resetWithRecoveryCode(String(req.body?.code ?? ""), req.body?.newPassword);
    res.json({ success: true, message: "Password changed. Sign in with the new password.", data: r });
  } catch (e) { next(e); }
});

// The signed-in owner can make a new code (the old one stops working), after confirming their own password.
router.post("/new-code", authenticate, requireBusinessAccess, async (req: BusinessRequest, res, next) => {
  try {
    if (!req.isBusinessOwner) throw new AppError(403, "Only the business owner can make a recovery code");
    await confirmPassword(BigInt(req.user!.userId), String(req.body?.password ?? ""));
    const u = await prisma.user.findUnique({ where: { id: BigInt(req.user!.userId) }, select: { publicId: true } });
    if (!u) throw new AppError(404, "Account not found");
    res.json({ success: true, data: { recoveryCode: createRecoveryCode(u.publicId) } });
  } catch (e) { next(e); }
});
export default router;
