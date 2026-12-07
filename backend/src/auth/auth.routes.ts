import { registrationOpen } from "./registration.js";
import { Router } from "express";
import { changePasswordController, confirmPasswordController, loginController, logoutController, twoFactorDisableController, twoFactorEnableController, twoFactorSetupController, twoFactorStatusController } from "./auth.controller.js";
import { authenticate } from "./auth.middleware.js";
import { loadConfig } from "../lib/config.js";
import { inviteInfo } from "../platform/invites.js";
import { acceptEmployeeInvite, employeeInviteInfo } from "../employees/employee-invites.js";
import { registerController } from "./register.controller.js";
import { capabilitiesController, forgotPasswordController, resetPasswordController } from "./password-reset.js";

const router = Router();

router.post("/login", loginController);
router.post("/register", registerController);
// Sign-up page support: is open sign-up on, and what is this invitation link for?
router.get("/signup-mode", async (_req, res, next) => { try { res.json({ success: true, data: { open: await registrationOpen() } }); } catch (e) { next(e); } });
router.get("/invite/:token", async (req, res, next) => {
  try { res.json({ success: true, data: await inviteInfo(req.params.token) }); } catch (e) { next(e); }
});
router.get("/staff-invite/:token", async (req, res, next) => {
  try { res.json({ success: true, data: await employeeInviteInfo(req.params.token) }); } catch (e) { next(e); }
});
router.post("/staff-invite/accept", async (req, res, next) => {
  try { res.status(201).json({ success: true, message: "Account created. You can sign in now.", data: await acceptEmployeeInvite(req.body ?? {}) }); } catch (e) { next(e); }
});
router.post("/logout", logoutController);
router.post("/change-password", authenticate, changePasswordController);
router.post("/confirm-password", authenticate, confirmPasswordController);
router.get("/2fa", authenticate, twoFactorStatusController);
router.post("/2fa/setup", authenticate, twoFactorSetupController);
router.post("/2fa/enable", authenticate, twoFactorEnableController);
router.post("/2fa/disable", authenticate, twoFactorDisableController);
router.get("/capabilities", capabilitiesController);
router.post("/forgot-password", forgotPasswordController);
router.post("/reset-password", resetPasswordController);

export default router;