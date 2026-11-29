import { Router } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess, type BusinessRequest } from "../auth/business.middleware.js";
import prisma from "../lib/prisma.js";
import { closeOwnTicket, createOwnTicket, getOwnTicket, listOwnTickets, replyOwnTicket, unreadTicketCount } from "../platform/operations.js";

/**
 * Help and support, for the business owner only. Every call is tied to the business in the request, so one business
 * can never see or answer another's tickets. It stays open when a subscription is restricted: someone who cannot
 * work must still be able to ask for help.
 */
const router = Router();
router.use(authenticate, requireBusinessAccess);
router.use((req: BusinessRequest, res, next) => {
  if (!req.isBusinessOwner) return res.status(403).json({ success: false, message: "Only the business owner can contact support" });
  next();
});
const who = async (req: BusinessRequest) => (await prisma.user.findUnique({ where: { id: BigInt(req.user!.userId) }, select: { name: true } }))?.name ?? "Owner";
const ok = (res: import("express").Response, data: unknown, status = 200) => res.status(status).json({ success: true, data });

router.get("/tickets", async (req: BusinessRequest, res, next) => { try { ok(res, { tickets: await listOwnTickets(req.businessId!), unread: await unreadTicketCount(req.businessId!) }); } catch (e) { next(e); } });
router.post("/tickets", async (req: BusinessRequest, res, next) => { try { ok(res, await createOwnTicket(req.businessId!, BigInt(req.user!.userId), await who(req), req.body ?? {}), 201); } catch (e) { next(e); } });
router.get("/tickets/:id", async (req: BusinessRequest, res, next) => { try { ok(res, await getOwnTicket(req.businessId!, String(req.params.id))); } catch (e) { next(e); } });
router.post("/tickets/:id/reply", async (req: BusinessRequest, res, next) => { try { ok(res, await replyOwnTicket(req.businessId!, await who(req), String(req.params.id), req.body ?? {})); } catch (e) { next(e); } });
router.post("/tickets/:id/close", async (req: BusinessRequest, res, next) => { try { ok(res, await closeOwnTicket(req.businessId!, String(req.params.id))); } catch (e) { next(e); } });
export default router;
