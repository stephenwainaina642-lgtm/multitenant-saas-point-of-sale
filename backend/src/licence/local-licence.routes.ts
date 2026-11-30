import { Router } from "express";
import { currentLocalStatus, installLicence, checkInNow, localConfig } from "../lib/local-licence.js";
import { AppError } from "../lib/errors.js";

/** Only mounted on the offline shop server. Public on purpose: a read-only or unlicensed install must still be able to take a licence, and a file is accepted only if the nexaPOS signature checks out. */
const router = Router();
router.get("/", (_req, res) => { res.json({ success: true, data: currentLocalStatus() }); });
router.post("/", (req, res, next) => {
  try {
    const file = req.body?.file ?? req.body;
    try { res.json({ success: true, data: installLicence(file) }); }
    catch (e) { throw new AppError(400, (e as Error).message); }
  } catch (e) { next(e); }
});
router.post("/check-in", async (_req, res, next) => {
  try { const r = await checkInNow(); res.json({ success: r.ok, message: r.message, data: currentLocalStatus() }); } catch (e) { next(e); }
});
export default router;
