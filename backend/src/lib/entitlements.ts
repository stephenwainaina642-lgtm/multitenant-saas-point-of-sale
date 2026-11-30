import prisma from "./prisma.js";
import { AppError } from "./errors.js";
import { localLicenceLimits } from "./local-licence.js";

type Db = Pick<typeof prisma, "platformSubscription" | "businessUser" | "branch" | "employeeInvite">;

/**
 * Plan limits, enforced on the server. A business without a subscription (legacy) has no limits.
 * Limits only stop NEW additions: lowering a limit never removes anyone who is already there.
 */
export async function assertWithinLimit(businessId: bigint, what: "employees" | "branches", db: Db = prisma): Promise<void> {
  const sub = await db.platformSubscription.findUnique({ where: { businessId }, select: { maxEmployees: true, maxBranches: true, planName: true } });
  // Offline install: the licence's limits apply when the business has no subscription of its own.
  const lic = sub ? null : localLicenceLimits();
  if (!sub && !lic) return;
  const maxEmployees = sub ? sub.maxEmployees : lic!.employees;
  const maxBranches = sub ? sub.maxBranches : lic!.branches;
  const planName = sub ? sub.planName : lic!.plan;
  if (what === "employees") {
    if (maxEmployees == null) return;
    const [members, pending] = await Promise.all([
      db.businessUser.count({ where: { businessId, isActive: true } }),
      db.employeeInvite.count({ where: { businessId, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } } }),
    ]);
    if (members + pending >= maxEmployees) {
      throw new AppError(403, `Your ${planName} plan allows ${maxEmployees} people on staff (including the owner and pending sign-in links). Ask nexaPOS to raise the limit to add more.`);
    }
    return;
  }
  if (maxBranches == null) return;
  const branches = await db.branch.count({ where: { businessId, isActive: true } });
  if (branches >= maxBranches) {
    throw new AppError(403, `Your ${planName} plan allows ${maxBranches} branch${maxBranches === 1 ? "" : "es"}. Ask nexaPOS to raise the limit to add more.`);
  }
}
