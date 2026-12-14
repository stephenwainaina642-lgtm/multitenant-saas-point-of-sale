/** The receipt logo is kept on this device only (per business), shrunk so it prints quickly on a thermal printer. */
const key = () => `receipt_logo_${sessionStorage.getItem("pos_business_id") ?? ""}`;

export function getReceiptLogo(): string | null {
  try { return localStorage.getItem(key()); } catch { return null; }
}

export function clearReceiptLogo() {
  try { localStorage.removeItem(key()); } catch { /* nothing to clear */ }
  window.dispatchEvent(new Event("receipt-logo"));
}

export async function saveReceiptLogo(file: File): Promise<void> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error("Choose a PNG, JPG or WebP picture.");
  if (file.size > 4_000_000) throw new Error("That picture is too large. Choose one under 4 MB.");
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("That picture could not be opened.")); i.src = url; });
    const scale = Math.min(1, 320 / img.width, 160 / img.height);
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
    const g = c.getContext("2d");
    if (!g) throw new Error("This browser cannot prepare the picture.");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL("image/png");
    try { localStorage.setItem(key(), data); } catch { throw new Error("This device has no space to keep the logo."); }
    window.dispatchEvent(new Event("receipt-logo"));
  } finally { URL.revokeObjectURL(url); }
}
