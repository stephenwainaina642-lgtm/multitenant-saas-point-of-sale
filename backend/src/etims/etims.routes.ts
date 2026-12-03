import { Router } from "express";
import type { NextFunction, Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess } from "../auth/business.middleware.js";
import type { BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import { activate, checkConnection, getSettings, saveSettings, setEnabled } from "./settings.js";

const router = Router();
const wrap = (fn: (req: BusinessRequest, res: Response) => Promise<unknown>) => (req: BusinessRequest, res: Response, next: NextFunction) => { fn(req, res).catch(next); };
const guard = [authenticate, requireBusinessAccess, requirePermission("settings.manage")];

router.get("/", ...guard, wrap(async (req, res) => { res.json({ success: true, data: await getSettings(req.businessId!) }); }));
router.put("/", ...guard, wrap(async (req, res) => { res.json({ success: true, message: "eTIMS settings saved", data: await saveSettings(req.businessId!, req.body ?? {}) }); }));
router.post("/activate", ...guard, wrap(async (req, res) => { res.json({ success: true, message: "Device activated with KRA", data: await activate(req.businessId!) }); }));
router.post("/check", ...guard, wrap(async (req, res) => { res.json({ success: true, message: "KRA connection works", data: await checkConnection(req.businessId!) }); }));
router.post("/enable", ...guard, wrap(async (req, res) => { res.json({ success: true, data: await setEnabled(req.businessId!, req.body?.enabled === true) }); }));

export default router;
