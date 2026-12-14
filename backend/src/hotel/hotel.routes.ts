import { Router, type NextFunction, type Response } from "express";
import { authenticate } from "../auth/auth.middleware.js";
import { requireBusinessAccess, type BusinessRequest } from "../auth/business.middleware.js";
import { requirePermission } from "../auth/permissions.js";
import * as hotel from "./hotel.service.js";
import * as stays from "./stays.service.js";
import * as resv from "./reservations.service.js";
import { MODULE_INFO, moduleError } from "../lib/packages.js";
import * as recipes from "../recipes/recipes.js";

/**
 * Tables and open orders for hotels and restaurants. Taking orders and billing use the till permission (sales.create);
 * adding or removing tables needs products.manage. Billing goes through the normal sale code.
 */
const router = Router();
router.use(authenticate, requireBusinessAccess);

type Handler = (req: BusinessRequest) => Promise<unknown>;
const wrap = (fn: Handler, status = 200) => async (req: BusinessRequest, res: Response, next: NextFunction) => {
  try { res.status(status).json({ success: true, data: await fn(req) }); } catch (e) { next(e); }
};
const id = (req: BusinessRequest, name = "id") => String(req.params[name]);

router.get("/menu", requirePermission("sales.create"), wrap((r) => hotel.menu(r.businessId!)));
router.get("/settings", requirePermission("sales.create"), wrap((r) => hotel.getSettings(r.businessId!)));
router.put("/settings", requirePermission("settings.manage"), wrap((r) => hotel.updateSettings(r.businessId!, r.body ?? {})));
router.get("/addons", requirePermission("sales.create"), wrap((r) => hotel.listAddons(r.businessId!)));
router.post("/addons", requirePermission("products.manage"), wrap((r) => hotel.createAddon(r.businessId!, r.body ?? {}), 201));
router.delete("/addons/:id", requirePermission("products.manage"), wrap(async (r) => { await hotel.deleteAddon(r.businessId!, id(r)); return null; }));
router.get("/tables", requirePermission("sales.create"), wrap((r) => hotel.listTables(r.businessId!, r.branchId!)));
router.post("/tables", requirePermission("products.manage"), wrap((r) => hotel.createTable(r.businessId!, r.branchId!, r.body ?? {}), 201));
router.delete("/tables/:id", requirePermission("products.manage"), wrap(async (r) => { await hotel.deleteTable(r.businessId!, id(r)); return null; }));

router.post("/tables/:id/orders", requirePermission("sales.create"), wrap((r) => hotel.openOrder(r.businessId!, r.branchId!, BigInt(r.user!.userId), id(r), r.body ?? {}), 201));
router.get("/orders/:id", requirePermission("sales.create"), wrap((r) => hotel.getOrder(r.businessId!, id(r))));
router.post("/orders/:id/items", requirePermission("sales.create"), wrap((r) => hotel.addItem(r.businessId!, id(r), r.body ?? {}), 201));
router.put("/orders/:id/items/:itemId", requirePermission("sales.create"), wrap((r) => hotel.setItemQuantity(r.businessId!, id(r), id(r, "itemId"), r.body ?? {})));
router.delete("/orders/:id/items/:itemId", requirePermission("sales.create"), wrap((r) => hotel.removeItem(r.businessId!, id(r), id(r, "itemId"), r.body ?? {})));
router.get("/kitchen", requirePermission("sales.create"), wrap((r) => hotel.kitchenBoard(r.businessId!, r.branchId!)));
router.post("/kitchen/orders/:id/ready", requirePermission("sales.create"), wrap((r) => hotel.markReady(r.businessId!, id(r))));
router.post("/kitchen/orders/:id/items/:itemId/ready", requirePermission("sales.create"), wrap((r) => hotel.markReady(r.businessId!, id(r), id(r, "itemId"))));
router.post("/kitchen/orders/:id/undo", requirePermission("sales.create"), wrap((r) => hotel.undoReady(r.businessId!, id(r))));
router.post("/orders/:id/send", requirePermission("sales.create"), wrap((r) => hotel.sendToKitchen(r.businessId!, id(r))));
router.post("/orders/:id/cancel", requirePermission("sales.create"), wrap((r) => hotel.cancelOrder(r.businessId!, id(r), r.body ?? {})));
// Charging a bill to a guest's room needs its own permission on top of the till permission.
const chargeToRoomGuard = (req: BusinessRequest, res: Response, next: NextFunction) => {
  const b = (req.body ?? {}) as { stayId?: unknown };
  if (b.stayId === undefined || b.stayId === null || b.stayId === "") return next();
  // A business without the Rooms module cannot charge to a room, even if it still holds an old stay id.
  if (!req.businessModules?.includes("rooms")) return moduleError(res, MODULE_INFO.rooms.label);
  return requirePermission("hotel.charge_room")(req, res, next);
};
router.post("/orders/:id/bill", requirePermission("sales.create"), chargeToRoomGuard, wrap((r) => hotel.billOrder(r.businessId!, BigInt(r.user!.userId), id(r), r.body ?? {})));

// Room accounts: check-in, folio, check-out. The till only needs the list of in-house guests to charge a bill to.
router.get("/calendar", requirePermission("hotel.stays"), wrap((r) => resv.calendar(r.businessId!, r.query)));
router.get("/reservations", requirePermission("hotel.stays"), wrap((r) => resv.listReservations(r.businessId!, r.query)));
router.post("/reservations", requirePermission("hotel.stays"), wrap((r) => resv.createReservation(r.businessId!, BigInt(r.user!.userId), r.body ?? {}), 201));
router.get("/reservations/:id", requirePermission("hotel.stays"), wrap((r) => resv.getReservation(r.businessId!, id(r))));
router.put("/reservations/:id", requirePermission("hotel.stays"), wrap((r) => resv.updateReservation(r.businessId!, id(r), r.body ?? {})));
router.post("/reservations/:id/cancel", requirePermission("hotel.stays"), wrap((r) => resv.cancelReservation(r.businessId!, BigInt(r.user!.userId), id(r))));
router.post("/reservations/:id/no-show", requirePermission("hotel.stays"), wrap((r) => resv.markNoShow(r.businessId!, BigInt(r.user!.userId), id(r))));
router.post("/reservations/:id/check-in", requirePermission("hotel.stays"), wrap((r) => resv.checkInReservation(r.businessId!, BigInt(r.user!.userId), id(r), r.body ?? {})));
router.get("/stays/charge-targets", requirePermission("hotel.charge_room"), wrap((r) => stays.listStays(r.businessId!, { status: "in_house" })));
router.get("/stays", requirePermission("hotel.stays"), wrap((r) => stays.listStays(r.businessId!, r.query)));
router.post("/stays", requirePermission("hotel.stays"), wrap((r) => stays.checkIn(r.businessId!, BigInt(r.user!.userId), r.body ?? {}), 201));
router.get("/stays/:id", requirePermission("hotel.stays"), wrap((r) => stays.getStay(r.businessId!, id(r))));
router.put("/stays/:id", requirePermission("hotel.stays"), wrap((r) => stays.updateStay(r.businessId!, id(r), r.body ?? {})));
router.post("/stays/:id/checkout", requirePermission("hotel.stays"), wrap((r) => stays.checkOut(r.businessId!, BigInt(r.user!.userId), id(r), r.body ?? {})));

// Recipes: what a portion of a dish uses; cost per portion and margin follow the ingredients' buying prices.
router.get("/recipes", requirePermission("products.view"), wrap((r) => recipes.listRecipes(r.businessId!)));
router.get("/recipes/:id", requirePermission("products.view"), wrap((r) => recipes.getRecipe(r.businessId!, id(r))));
router.put("/recipes/:id", requirePermission("products.manage"), wrap((r) => recipes.setRecipe(r.businessId!, BigInt(r.user!.userId), id(r), r.body ?? {})));

export default router;
