import { Router, type NextFunction, type Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess, type BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { AppError } from "../lib/errors.js";
import prisma from "../lib/prisma.js";
import { httpPush, readSyncToken, runSync, saveSyncToken, syncStatus, syncUrl } from "./sender.js";

/** Offline shop server only: where the owner saves the cloud sync token, sees how sync is doing, and can sync right now. The token is never sent back to the browser. */
const router = Router();
const base = [authenticate, requireBusinessAccess, requirePermission("settings.manage")];
const wrap = (fn: (req: BusinessRequest, res: Response) => Promise<void>) => (req: BusinessRequest, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const status = async () => ({ ...(await syncStatus(prisma, readSyncToken() !== null)), canSync: syncUrl() !== null });

router.get("/", ...base, wrap(async (_req, res) => { res.json({ success: true, data: await status() }); }));
router.put("/token", ...base, wrap(async (req, res) => {
  const t = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  if (!/^nxs_[A-Za-z0-9_-]{20,150}$/.test(t)) throw new AppError(400, "That is not a nexaPOS sync token. Copy the whole token nexaPOS gave you, starting with nxs_.");
  saveSyncToken(t);
  res.json({ success: true, data: await status() });
}));
router.delete("/token", ...base, wrap(async (_req, res) => { saveSyncToken(null); res.json({ success: true, data: await status() }); }));
router.post("/run", ...base, wrap(async (_req, res) => {
  const token = readSyncToken(), url = syncUrl();
  if (!token) throw new AppError(400, "Cloud sync is not set up. Save the sync token from nexaPOS first.");
  if (!url) throw new AppError(400, "This install has no cloud address. Reinstall with the latest nexaPOS Server.");
  const r = await runSync(prisma, httpPush(url, token), 100, 0);
  res.json({ success: r.ok, message: r.message, data: await status() });
}));

export default router;
