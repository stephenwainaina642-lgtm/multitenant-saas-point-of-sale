import type { NextFunction, Response } from "express";

/**
 * Packaging. A business has a package (the starting point) and an explicit list of optional modules.
 * The package only decides the defaults; what a business can actually use is its module list, which the platform
 * team can adjust per client. Core features (sales, products, stock, customers, reports, settings) are always on and
 * are not modules. Expenses, shifts, branches, the M-PESA statement and staff accounts used to be core; they are modules
 * now so the platform team can switch them per client, and every business that existed before keeps them.
 */
export const PACKAGES = ["retail", "hotel"] as const;
export type PackageName = (typeof PACKAGES)[number];

export const MODULES = ["tables", "rooms", "purchasing", "documents", "layby", "loyalty", "etims", "pharmacy", "assistant", "payroll", "supermarket", "expenses", "shifts", "branches", "mpesa", "employees", "credit", "pricelevels", "units", "liquor", "hardware", "beauty", "memberships"] as const;
export type ModuleName = (typeof MODULES)[number];

export const MODULE_INFO: Record<ModuleName, { label: string; covers: string }> = {
  tables: { label: "Tables & Orders", covers: "Tables, orders, kitchen tickets, split bills, menu extras, recipes and costing" },
  rooms: { label: "Rooms", covers: "Guest check-in, charge to room, folios, deposits and check-out" },
  purchasing: { label: "Purchasing", covers: "Suppliers and purchases" },
  documents: { label: "Quotations & Invoices", covers: "Customer quotations and invoices" },
  layby: { label: "Lay-by", covers: "Hold goods for a part-paid customer, take instalments, collect or cancel" },
  loyalty: { label: "Loyalty points", covers: "Customers earn points on purchases and spend them as a discount" },
  etims: { label: "KRA eTIMS", covers: "Signed KRA receipts and credit notes, item and stock reporting, X, Z and PLU reports" },
  pharmacy: { label: "Pharmacy", covers: "Drug details, batches and expiry, prescription-only items, dispensing register and SHA claim export" },
  assistant: { label: "AI voice assistant", covers: "The owner talks to the shop by voice: asks anything about the business, and records sales, stock moves, expenses and payments after a spoken yes" },
  payroll: { label: "Payroll & salary payouts", covers: "Employee salaries, monthly payroll with Kenyan statutory deductions, payslips, and optional M-PESA salary payouts released with the owner's PIN" },
  supermarket: { label: "Supermarket pack", covers: "Offers (multi-buy, bulk prices, timed deals), cartons and packs, stock-take by scanning, expiry dates with expired and expiring-soon lists, shelf labels and supplier returns" },
  expenses: { label: "Expenses", covers: "Record and report running costs such as rent, power and transport" },
  shifts: { label: "Shifts & cash-up", covers: "Cashiers open and close shifts with a float, count the cash and print a cash-up summary" },
  branches: { label: "Multiple branches", covers: "Extra branches, stock per branch, stock transfers and staff assigned to a branch" },
  mpesa: { label: "M-PESA statement", covers: "Live list of every M-PESA payment received, including ones that did not come from a till prompt" },
  employees: { label: "Staff & roles", covers: "Staff accounts, sign-in links and PINs, roles and permissions" },
  credit: { label: "Credit control", covers: "Customer payment terms, due dates, ageing of who owes what (current, 30, 60, 90+ days), printable account statements and a WhatsApp reminder." },
  pricelevels: { label: "Price levels", covers: "Retail, contractor and wholesale prices per customer, with prices set per product or as a percent off, and a minimum-margin floor that stops cashiers selling below cost plus your margin." },
  units: { label: "Selling units", covers: "Sell one stock item in several units, such as a bag, half a bag or by the kilo, each with its own price and barcode, taking the right amount off one stock count." },
  liquor: { label: "Wines & spirits pack", covers: "Alcohol items with an age check recorded on every sale, selling hours and licence expiry warnings, and tots poured from an open bottle with a pour-variance report." },
  hardware: { label: "Hardware pack", covers: "Customer sites with their own credit limit, delivery notes with a delivery charge and balance on delivery, profit by product family, and shelf or yard locations." },
  beauty: { label: "Beauty pack", covers: "Services with a stylist on each sale, commission and tips per stylist, appointments with clash checks, and client notes with a list of clients who have not visited lately." },
  memberships: { label: "Memberships & passes", covers: "Monthly plans and visit packs sold at the till for gyms, salons, spas and clubs, a front-desk check-in that refuses expired or used-up members, freezing, and a list of memberships about to expire with a WhatsApp renewal link." }
};
/** The modules that were core before they became switchable: a business that has none of them listed keeps them by default. */
export const FORMERLY_CORE: ModuleName[] = ["expenses", "shifts", "branches", "mpesa", "employees"];

export const PACKAGE_INFO: Record<PackageName, { label: string; modules: ModuleName[] }> = {
  retail: { label: "Retail shop", modules: ["purchasing", "documents", "layby", "loyalty", ...FORMERLY_CORE] },
  hotel: { label: "Hotel", modules: ["tables", "rooms", "purchasing", "documents", "loyalty", ...FORMERLY_CORE] },
};

export const isPackage = (v: unknown): v is PackageName => typeof v === "string" && (PACKAGES as readonly string[]).includes(v);
export const isModule = (v: unknown): v is ModuleName => typeof v === "string" && (MODULES as readonly string[]).includes(v);

/** What a new business starts with, by its type. Restaurants get the hotel package without Rooms. */
export function defaultsForType(businessType: string, requested?: PackageName | null): { package: PackageName; modules: ModuleName[] } {
  const pkg: PackageName = requested ?? (businessType === "hotel" || businessType === "restaurant" ? "hotel" : "retail");
  const modules = [...PACKAGE_INFO[pkg].modules];
  return { package: pkg, modules: !requested && businessType === "restaurant" ? modules.filter((m) => m !== "rooms") : modules };
}

/** Which module a request needs, from the router it reached (null = core, always allowed). */
export function moduleForRequest(baseUrl: string, path: string, method = "GET"): ModuleName | null {
  if (baseUrl === "/api/purchases" || baseUrl === "/api/suppliers") return "purchasing";
  if (baseUrl === "/api/quotations" || baseUrl === "/api/invoices") return "documents";
  if (baseUrl === "/api/layby") return "layby";
  if (baseUrl === "/api/loyalty") return "loyalty";
  if (baseUrl === "/api/etims") return "etims";
  if (baseUrl === "/api/pharmacy") return "pharmacy";
  if (baseUrl === "/api/payroll") return "payroll";
  if (baseUrl === "/api/credit") return "credit";
  if (baseUrl === "/api/price-levels") return "pricelevels";
  if (baseUrl === "/api/units") return "units";
  if (baseUrl === "/api/liquor") return "liquor";
  if (baseUrl === "/api/hardware") return "hardware";
  if (baseUrl === "/api/beauty") return "beauty";
  if (baseUrl === "/api/memberships") return "memberships";
  if (baseUrl === "/api/promotions" || baseUrl === "/api/stocktakes" || baseUrl === "/api/expiry" || baseUrl === "/api/packs" || baseUrl === "/api/supplier-returns") return "supermarket";
  if (baseUrl === "/api/expenses") return "expenses";
  if (baseUrl === "/api/shifts") return "shifts";
  if (baseUrl === "/api/employees" || baseUrl === "/api/roles") return "employees";
  // The branch list is core (every till needs to know its branch); everything that adds to or manages branches is the module.
  if (baseUrl === "/api/branches") return method === "GET" && path === "/" ? null : "branches";
  if (baseUrl === "/api/integrations" && (path === "/mpesa/statement" || path.startsWith("/mpesa/statement/"))) return "mpesa";
  if (baseUrl === "/api/hotel") return path === "/stays" || path.startsWith("/stays/") || path === "/calendar" || path === "/reservations" || path.startsWith("/reservations/") ? "rooms" : "tables";
  return null;
}

/** Charging a bill to a room is a table feature too: it needs Tables & Orders and Rooms. */
export function moduleError(res: Response, label: string) {
  return res.status(403).json({ success: false, message: `${label} is not included in this business's package. Contact support to add it.` });
}
export type { NextFunction };
