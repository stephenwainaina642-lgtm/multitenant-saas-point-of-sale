/** The switchable modules, in the order the platform team sees them. One list for every super admin screen. */
export const MODULE_LABEL: Record<string, string> = {
  tables: "Tables & orders", rooms: "Rooms & stays", purchasing: "Suppliers & purchases", documents: "Quotations & invoices", layby: "Lay-by",
  loyalty: "Loyalty points", etims: "KRA eTIMS", pharmacy: "Pharmacy", assistant: "AI voice assistant", payroll: "Payroll & salary payouts",
  supermarket: "Supermarket pack", expenses: "Expenses", shifts: "Shifts & cash-up", branches: "Multiple branches", mpesa: "M-PESA statement", employees: "Staff & roles", credit: "Credit control", pricelevels: "Price levels", units: "Selling units", liquor: "Wines & spirits pack", hardware: "Hardware pack", beauty: "Beauty pack", memberships: "Memberships & passes",
};
export const MODULE_KEYS = Object.keys(MODULE_LABEL);
