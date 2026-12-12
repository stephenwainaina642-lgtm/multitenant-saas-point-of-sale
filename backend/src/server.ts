import express from "express";
import cors from "cors";
import helmet from "helmet";
import { csrfGuard } from "./lib/session-cookie.js";
import dotenv from "dotenv";
import path from "node:path";
import fs from "node:fs";
import prisma from "./lib/prisma.js";
import { requestLog } from "./middleware/request-log.js";
import { loadConfig } from "./lib/config.js";
import shiftRoutes from "./shifts/shift.routes.js";
import branchRoutes from "./branches/branch.routes.js";
import platformRoutes from "./platform/platform.routes.js";
import { accountLoginLimiter, loginLimiter, registerLimiter } from "./middleware/security.js";
import { errorHandler, notFoundHandler } from "./middleware/errors.js";

import authRoutes from "./auth/auth.routes.js";
import businessRoutes from "./business/business.routes.js";
import billingRoutes from "./billing/billing.routes.js";
import supportRoutes from "./support/support.routes.js";
import licencePublicRoutes from "./platform/licence-public.routes.js";
import platformCallbackRoutes from "./platform/platform-callbacks.routes.js";
import platformJobRoutes from "./platform/platform-jobs.routes.js";
import businessContextRoutes from "./business/business-context.routes.js";
import productRoutes from "./products/product.routes.js";
import categoryRoutes from "./categories/category.routes.js";
import inventoryRoutes from "./inventory/inventory.routes.js";
import hotelRoutes from "./hotel/hotel.routes.js";
import customerRoutes from "./customers/customer.routes.js";
import loyaltyRoutes from "./loyalty/loyalty.routes.js";
import etimsRoutes from "./etims/etims.routes.js";
import laybyRoutes from "./layby/layby.routes.js";
import promotionsRoutes from "./promotions/promotions.routes.js";
import stocktakeRoutes from "./stocktake/stocktake.routes.js";
import expiryRoutes from "./expiry/expiry.routes.js";
import packsRoutes from "./packs/packs.routes.js";
import liquorRoutes from "./liquor/liquor.routes.js";
import hardwareRoutes from "./hardware/hardware.routes.js";
import beautyRoutes from "./beauty/beauty.routes.js";
import membershipRoutes from "./memberships/memberships.routes.js";
import unitsRoutes from "./units/units.routes.js";
import priceLevelRoutes from "./pricing/price-levels.routes.js";
import creditRoutes from "./credit/credit.routes.js";
import supplierReturnsRoutes from "./supplier-returns/supplier-returns.routes.js";
import pharmacyRoutes from "./pharmacy/pharmacy.routes.js";
import assistantRoutes from "./assistant/assistant.routes.js";
import payrollRoutes from "./payroll/payroll.routes.js";
import supplierRoutes from "./suppliers/supplier.routes.js";
import purchaseRoutes from "./purchases/purchase.routes.js";
import saleRoutes from "./sales/sale.routes.js";
import paymentRoutes from "./payments/payment.routes.js";
import expenseRoutes from "./expenses/expense.routes.js";
import quotationRoutes from "./quotations/quotation.routes.js";
import auditRoutes from "./audit/audit.routes.js";
import reportRoutes from "./reports/reports.routes.js";
import importRoutes from "./imports/import.routes.js";
import dashboardRoutes from "./dashboard/dashboard.routes.js";
import invoiceRoutes from "./invoices/invoice.routes.js";
import roleRoutes from "./roles/role.routes.js";
import taxRoutes from "./tax/tax.routes.js";
import integrationRoutes from "./modules/integrations/integration.routes.js";
import employeeRoutes from "./employees/employee.routes.js";
import localLicenceRoutes from "./licence/local-licence.routes.js";
import localSyncRoutes from "./sync/local-sync.routes.js";
import { startSyncLoop } from "./sync/sender.js";
import syncRoutes from "./sync/sync.routes.js";
import localRecoveryRoutes from "./licence/local-recovery.routes.js";
import { currentLocalStatus, checkInNow, localMayProceed, checkTill } from "./lib/local-licence.js";

dotenv.config();

const config = loadConfig();
const app = express();
const PORT = config.port;

if (config.trustProxy) {
  app.set("trust proxy", config.trustProxy);
}

app.disable("x-powered-by");
if (config.isProduction) app.use(requestLog);
// Plain-http shop network: do not tell browsers to upgrade to https or remember https-only.
app.use(config.localServer ? helmet({ hsts: false, contentSecurityPolicy: { useDefaults: true, directives: { "upgrade-insecure-requests": null } } }) : helmet());
app.use(
  cors({
    origin(origin, callback) {
      // Non-browser clients (no Origin header) are allowed; browsers must be listed.
      if (!origin || config.corsOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    allowedHeaders: ["Content-Type", "Authorization", "X-Business-ID", "X-Branch-ID", "Idempotency-Key", "X-Requested-With", "X-Auth-Mode", "X-Session-User", "X-Till-Id"],
  })
);
app.use(csrfGuard(config.corsOrigins, config.localServer));
// Shop sync pushes are bigger than normal requests (up to 500 records); only that route may be large.
app.use("/api/sync", express.json({ limit: "6mb" }));
app.use(express.json({ limit: "200kb" }));

app.use("/api/auth/login", loginLimiter(config));
app.use("/api/auth/login", accountLoginLimiter(config));
app.use("/api/auth/register", registerLimiter(config));
app.use("/api/auth/invite", loginLimiter(config)); // stops guessing invitation links
app.use("/api/auth/change-password", loginLimiter(config)); // stops guessing the current password
app.use("/api/auth/confirm-password", loginLimiter(config)); // same, for the check done before setting an offline PIN
app.use("/api/auth/forgot-password", loginLimiter(config)); // stops mail-bombing an address
app.use("/api/auth/reset-password", loginLimiter(config)); // stops guessing reset tokens
app.use("/api/auth/2fa", loginLimiter(config)); // stops guessing the password or code when turning two-factor on or off
app.use("/api/local-licence", loginLimiter(config)); // stops guessing at the licence endpoint
app.use("/api/local-recovery", loginLimiter(config));
app.use("/api/platform/login", loginLimiter(config)); // password + authenticator code guessing
// Offline shop server: an unlicensed/expired/withdrawn install turns read-only (viewing and exporting still work).
if (config.localServer) {
  app.use("/api", (req, res, next) => {
    const st = currentLocalStatus();
    if (st.restricted && !localMayProceed(req.method, req.originalUrl.split("?")[0] ?? "")) {
      return res.status(402).json({ success: false, code: "LICENCE_RESTRICTED", message: st.message });
    }
    // Terminal limit: each till sends its own id; a new one is refused when the licence's terminals are all in use.
    const till = req.header("x-till-id");
    const path = req.originalUrl.split("?")[0] ?? "";
    if (till && /^[A-Za-z0-9-]{8,64}$/.test(till) && !/^\/api\/(health|local-licence|local-recovery)/.test(path)) {
      const t = checkTill(till);
      if (!t.ok) {
        return res.status(403).json({ success: false, code: "TERMINAL_LIMIT", message: `Your licence allows ${t.limit} till${t.limit === 1 ? "" : "s"} at a time and ${t.limit === 1 ? "it is" : "they are"} all in use. A till frees up after 15 minutes without use. Ask nexaPOS to raise the limit to add more.` });
      }
    }
    next();
  });
  app.use("/api/local-licence", localLicenceRoutes);
  app.use("/api/local-recovery", localRecoveryRoutes);
  app.use("/api/local-sync", localSyncRoutes);
}
app.use("/api/platform", platformRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/businesses", businessRoutes);
app.use("/api/shifts", shiftRoutes);
app.use("/api/branches", branchRoutes);
app.use("/api/business-context", businessContextRoutes);
app.use("/api/products", productRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/hotel", hotelRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/loyalty", loyaltyRoutes);
app.use("/api/etims", etimsRoutes);
app.use("/api/layby", laybyRoutes);
app.use("/api/promotions", promotionsRoutes);
app.use("/api/stocktakes", stocktakeRoutes);
app.use("/api/expiry", expiryRoutes);
app.use("/api/packs", packsRoutes);
app.use("/api/supplier-returns", supplierReturnsRoutes);
app.use("/api/credit", creditRoutes);
app.use("/api/price-levels", priceLevelRoutes);
app.use("/api/units", unitsRoutes);
app.use("/api/liquor", liquorRoutes);
app.use("/api/hardware", hardwareRoutes);
app.use("/api/beauty", beautyRoutes);
app.use("/api/memberships", membershipRoutes);
app.use("/api/pharmacy", pharmacyRoutes);
app.use("/api/assistant", assistantRoutes);
app.use("/api/payroll", payrollRoutes);
app.use("/api/suppliers", supplierRoutes);
app.use("/api/purchases", purchaseRoutes);
app.use("/api/sales", saleRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/expenses", expenseRoutes);
app.use("/api/quotations", quotationRoutes);
app.use("/api/audit-logs", auditRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/import", importRoutes);
app.use("/api/invoices", invoiceRoutes);
app.use("/api/roles", roleRoutes);
app.use("/api/tax-rates", taxRoutes);
app.use("/api/integrations", integrationRoutes);
app.use("/api/employees", employeeRoutes);
app.use("/api/billing", billingRoutes);
app.use("/api/support", supportRoutes);
app.use("/api/licences", licencePublicRoutes);
if (!config.localServer) app.use("/api/sync", syncRoutes); // the cloud receives; a shop server never does
app.use("/api/platform-callbacks", platformCallbackRoutes);
app.use("/api/platform-jobs", platformJobRoutes);

// Liveness: the process is up. Readiness: it can also reach its database.
// Shows the caller their own address as the server sees it: use it to check TRUST_PROXY is right
// (behind a proxy a wrong value makes everyone share one address, and the login limiter then locks everyone out together).
app.get("/api/health/whoami", (req, res) => {
  // Also shows the address chain the proxies sent (the caller's own request headers, nothing secret)
  // plus the connecting address, so the right TRUST_PROXY value can be read off instead of guessed.
  res.json({ ip: req.ip, trustProxy: config.trustProxy, forwardedFor: req.headers["x-forwarded-for"] ?? null, socket: req.socket.remoteAddress ?? null });
});

app.get("/api/health", (_req, res) => {
  res.json({ success: true, message: "POS backend is running" });
});

app.get("/api/health/ready", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ success: true, message: "Ready" });
  } catch {
    res.status(503).json({ success: false, message: "Database is not reachable" });
  }
});

// Offline install: this server also hands out the web app, so tills only need its address.
if (config.localServer && config.staticDir && fs.existsSync(path.join(config.staticDir, "index.html"))) {
  const dir = path.resolve(config.staticDir);
  app.use(express.static(dir, { index: false, maxAge: "1h" }));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dir, "index.html")));
}

app.use(notFoundHandler);
app.use(errorHandler);

async function start() {
  // Refuse to serve traffic without a working database: a supervisor restarts us until it is back.
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (error) {
    console.error("Cannot reach PostgreSQL through DATABASE_URL:", (error as Error).message);
    process.exit(1);
  }

  if (config.localServer) {
    // Renew the licence when the internet is there; the shop keeps working without it until the offline window ends.
    setTimeout(() => void checkInNow().catch(() => undefined), 15_000).unref();
    setInterval(() => void checkInNow().catch(() => undefined), 6 * 3600_000).unref();
    startSyncLoop(prisma); // pushes this shop's records to its cloud copy while a sync token is saved
  }
  const server = app.listen(PORT, () => {
    console.log(`POS backend running on port ${PORT} (${config.nodeEnv})`);
  });

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received: finishing in-flight requests, then exiting`);
    // Give running requests (and their database transactions) time to finish.
    const force = setTimeout(() => {
      console.error("Shutdown took too long, exiting");
      process.exit(1);
    }, 15_000);
    force.unref();
    server.close(async () => {
      try {
        await prisma.$disconnect();
      } finally {
        process.exit(0);
      }
    });
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});
process.on("uncaughtException", (error) => {
  console.error("Uncaught exception, exiting:", error);
  process.exit(1);
});

void start();
