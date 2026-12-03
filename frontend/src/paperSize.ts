/**
 * Receipt paper, remembered per device (each till has its own printer): A4 / normal page, 80 mm or 58 mm thermal roll.
 * The page size cannot be switched with a CSS class, so a <style> element is added just before printing, and only when what is
 * being printed is a receipt (marked "thermal-ok"). Quotations, invoices and stock lists keep the normal page.
 */
export type Paper = "a4" | "80" | "58";
const KEY = "pos_receipt_paper";

export function getPaper(): Paper {
  try { const v = localStorage.getItem(KEY); return v === "80" || v === "58" ? v : "a4"; } catch { return "a4"; }
}
export function setPaper(p: Paper) { try { localStorage.setItem(KEY, p); } catch { /* private window: not remembered */ } }

function css(p: Exclude<Paper, "a4">): string {
  const w = p === "80" ? 72 : 52; // printable width in mm, leaving the printer's own margins
  return `@media print {
    @page { size: ${p}mm auto; margin: 3mm; }
    html, body { width: ${w}mm !important; }
    .sale-receipt-print-area { width: ${w}mm !important; font-size: ${p === "80" ? 11 : 10}px !important; line-height: 1.25 !important; }
    .sale-receipt-print-area h1 { font-size: 14px !important; }
    .sale-receipt-print-area table { width: 100% !important; font-size: inherit !important; }
    .sale-receipt-print-area th, .sale-receipt-print-area td { padding: 2px 1px !important; }
    .sale-receipt-customer { display: block !important; }
  }`;
}

export function installPaperPrinting() {
  const id = "receipt-paper-style";
  window.addEventListener("beforeprint", () => {
    document.getElementById(id)?.remove();
    const p = getPaper();
    if (p === "a4" || !document.querySelector(".sale-receipt-print-area.thermal-ok")) return;
    const el = document.createElement("style");
    el.id = id;
    el.textContent = css(p);
    document.head.appendChild(el);
  });
  window.addEventListener("afterprint", () => document.getElementById(id)?.remove());
}
