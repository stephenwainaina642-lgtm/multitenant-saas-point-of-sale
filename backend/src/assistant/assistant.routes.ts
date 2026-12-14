import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { AppError } from "../lib/errors.js";
import { ask } from "./assistant.js";
import { createKey, listKeys, revokeKey, voiceAsk } from "./voice-keys.js";
import { chatStarters, helpChat } from "./help-chat.js";

const router = Router();
router.post("/ask", authenticate, requireBusinessAccess, requirePermission("reports.view"), async (req: BusinessRequest, res: Response, next: NextFunction) => {
  try { res.json({ success: true, data: await ask(req.businessId!, req.body?.question) }); }
  catch (e) { if (e instanceof AppError) return res.status(e.status).json({ success: false, message: e.message }); next(e); }
});

// The help assistant inside the app: any signed-in person, read-only. It explains the system and answers follow-up questions.
router.post("/chat", authenticate, requireBusinessAccess, (req: BusinessRequest, res: Response, next: NextFunction) => {
  helpChat(
    { businessId: req.businessId!, userId: BigInt(req.user!.userId), modules: new Set(req.businessModules ?? []), perms: req.permissions ?? new Set(), branchId: req.branchId ?? null },
    req.body?.message, { reset: req.body?.reset === true, lang: req.body?.lang },
  ).then((data) => res.json({ success: true, data })).catch((e) => (e instanceof AppError ? res.status(e.status).json({ success: false, message: e.message }) : next(e)));
});
router.get("/chat/starters", authenticate, requireBusinessAccess, (_req, res) => { res.json({ success: true, data: chatStarters() }); });

const fail = (res: Response, next: NextFunction) => (e: unknown) => (e instanceof AppError ? res.status(e.status).json({ success: false, message: e.message }) : next(e));
const mine = [authenticate, requireBusinessAccess, requirePermission("reports.view")];
router.get("/keys", ...mine, (req: BusinessRequest, res, next) => { listKeys(req.businessId!, BigInt(req.user!.userId)).then((data) => res.json({ success: true, data })).catch(fail(res, next)); });
router.post("/keys", ...mine, (req: BusinessRequest, res, next) => { createKey(req.businessId!, BigInt(req.user!.userId), req.body?.label, req.body?.canAct).then((data) => res.status(201).json({ success: true, data })).catch(fail(res, next)); });
router.delete("/keys/:id", ...mine, (req: BusinessRequest, res, next) => { revokeKey(req.businessId!, BigInt(req.user!.userId), String(req.params.id)).then(() => res.json({ success: true, message: "Key revoked" })).catch(fail(res, next)); });

// Called by a phone assistant, not a browser: the voice key in the header is the only credential.
router.post("/voice", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  voiceAsk(req.header("x-voice-key"), req.body?.question, req.body?.lang).then((d) => res.json({ success: true, speech: d.speech, data: d.answer, ...("aiNote" in d && d.aiNote ? { note: d.aiNote } : {}) })).catch(fail(res, next));
});

export default router;
