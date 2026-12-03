import { registrationOpen } from "./registration.js";
import type { NextFunction, Request, Response } from "express";
import { registerUser } from "./register.service.js";
import { loadConfig } from "../lib/config.js";
import { issueSession } from "../lib/session-cookie.js";
import { createRecoveryCode, isLocalServer } from "../lib/local-recovery.js";
import prisma from "../lib/prisma.js";
import { TERMS_VERSION, termsError } from "../lib/terms.js";

export async function registerController(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const { name, email, password, businessName, businessType, inviteToken, invitePin } = req.body ?? {};

    if (!name || !email || !password || !businessName) {
      return res.status(400).json({
        success: false,
        message: "Name, email, password, and business name are required",
      });
    }

    const termsProblem = termsError(req.body, process.env);
    if (termsProblem) return res.status(400).json({ success: false, message: termsProblem });

    const result = await registerUser({
      name,
      email,
      password,
      businessName,
      ...(businessType !== undefined && { businessType }),
      invite: { token: inviteToken, pin: invitePin },
      openRegistration: await registrationOpen(),
    });

    if (req.body?.acceptTerms === true) {
      await prisma.$executeRaw`update users set terms_accepted_at = now(), terms_version = ${TERMS_VERSION} where public_id = ${result.user.id}::uuid`;
    }

    return res.status(201).json({
      success: true,
      message: "Registration successful",
      data: {
        ...issueSession(req, res, result),
        // Offline shop server only: the owner's one-time recovery code, shown once by the sign-up screen.
        ...(isLocalServer() && { recoveryCode: createRecoveryCode(result.user.id) }),
      },
    });
  } catch (error) {
    return next(error);
  }
}
