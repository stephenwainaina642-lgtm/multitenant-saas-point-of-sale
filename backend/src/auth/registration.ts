import prisma from "../lib/prisma.js";
import { loadConfig } from "../lib/config.js";

/**
 * Whether sign-up without an invitation is allowed right now.
 * Online: OPEN_REGISTRATION decides. Offline shop server: sign-up is open only until the first business exists, so
 * anyone else on the shop network cannot create a second business on the owner's PC. Staff join with staff invites.
 */
export async function registrationOpen(): Promise<boolean> {
  const config = loadConfig();
  if (!config.openRegistration) return false;
  if (!config.localServer) return true;
  return (await prisma.business.count()) === 0;
}
