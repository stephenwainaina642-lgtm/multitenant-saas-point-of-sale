/**
 * Offers (multi-buy, price breaks, percent off) worked out at the till, in whole cents and thousandths so the
 * result matches the server to the cent. An offer becomes part of the sale's discount; the server records the sale
 * with that discount like any other.
 */
export type Offer = { id: string; name: string; kind: "multibuy" | "break" | "percent"; minQty: string; value: string; productId: string; productName?: string; sellingPrice?: string };
export type LineOffer = { offerId: string; name: string; amount: number; productId: string };

const cents = (n: number | string) => BigInt(Math.round(Number(n) * 100));
const milli = (n: number | string) => BigInt(Math.round(Number(n) * 1000));
/** quantity (thousandths) x price (cents) -> cents, rounded half up (same rule as the server). */
const lineCents = (q: bigint, p: bigint) => (q * p + 500n) / 1000n;

/** The saving in cents an offer gives for this quantity at this price (0 when it does not apply). */
export function offerSaving(o: Offer, quantity: number, unitPrice: number): bigint {
  const q = milli(quantity), p = cents(unitPrice), min = milli(o.minQty), v = cents(o.value);
  if (q <= 0n || p <= 0n || q < min) return 0n;
  if (o.kind === "multibuy") {
    const bundles = q / min;
    const normal = lineCents(min, p);
    return normal > v ? bundles * (normal - v) : 0n;
  }
  if (o.kind === "break") {
    const saving = lineCents(q, p) - lineCents(q, v);
    return saving > 0n ? saving : 0n;
  }
  return (lineCents(q, p) * v + 5000n) / 10000n; // percent: value is percent in cents (10.00 -> 1000)
}

/** One offer per product: the one that saves the customer most. Offers never stack. */
export function applyOffers(cart: { product: { id: string; sellingPrice: number | string }; quantity: number }[], offers: Offer[]): LineOffer[] {
  const out: LineOffer[] = [];
  for (const line of cart) {
    let best: { o: Offer; s: bigint } | null = null;
    for (const o of offers) {
      if (o.productId !== line.product.id) continue;
      const s = offerSaving(o, line.quantity, Number(line.product.sellingPrice));
      if (s > 0n && (!best || s > best.s)) best = { o, s };
    }
    if (best) out.push({ offerId: best.o.id, name: best.o.name, amount: Number(best.s) / 100, productId: line.product.id });
  }
  return out;
}

/** A carton, dozen or bale: sold as `units` singles at `price`. The till adds the units and the pack price applies like a multi-buy. */
export type Pack = { id: string; name: string; units: string; price: string; barcode: string | null; productId: string; productName?: string; sellingPrice?: string };
export const packOffers = (packs: Pack[]): Offer[] => packs.map((k) => ({ id: `pack:${k.id}`, name: `${k.name} at KSh ${Number(k.price)}`, kind: "multibuy" as const, minQty: k.units, value: k.price, productId: k.productId }));

export const describeOffer = (o: Pick<Offer, "kind" | "minQty" | "value">) => {
  const q = Number(o.minQty), v = Number(o.value);
  return o.kind === "multibuy" ? `Buy ${q} for KSh ${v}` : o.kind === "percent" ? `${v}% off${q > 1 ? ` from ${q}` : ""}` : `KSh ${v} each from ${q}`;
};

/**
 * What a customer's price level takes off, on top of any offer: per product the customer gets whichever saves them more,
 * the level price or the offer, never both. Returns the extra discount in cents and the name of nothing else; the till
 * adds it to the sale discount, exactly like offers.
 */
export function levelExtraCents(cart: { product: { id: string; sellingPrice: number | string }; quantity: number }[], levelPrices: Record<string, string>, lineOffers: LineOffer[]): bigint {
  let extra = 0n;
  for (const line of cart) {
    const lp = levelPrices[line.product.id];
    if (lp === undefined) continue;
    const retail = cents(line.product.sellingPrice), level = cents(lp);
    if (level >= retail) continue;
    const saving = lineCents(milli(line.quantity), retail) - lineCents(milli(line.quantity), level);
    const offer = lineOffers.filter((o) => o.productId === line.product.id).reduce((t, o) => t + cents(o.amount), 0n);
    if (saving > offer) extra += saving - offer;
  }
  return extra;
}
