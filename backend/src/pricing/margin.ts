import type { SaleLine } from "../sales/sale-calc.js";
import { AppError } from "../lib/errors.js";

type Q = { $queryRaw: <T>(q: TemplateStringsArray, ...v: unknown[]) => Promise<T> };

const lineCents = (q: bigint, p: bigint) => (q * p + 500n) / 1000n; // quantity in thousandths x price in cents, half up

/**
 * The minimum-margin floor. A business on the Price levels module can set the lowest profit (percent on cost) the till
 * may sell at; a cashier without the "sell below minimum margin" permission is stopped when any line, after its own
 * discount and its share of the sale discount, would fall under it. Lines with no cost price are not checked.
 * When the business charges VAT inside its prices the VAT is taken out first, so the floor is on real income.
 */
export async function enforceMarginFloor(tx: Q, businessId: bigint, lines: SaleLine[], saleDiscount: bigint) {
  const [b] = await tx.$queryRaw<{ floor: string | null; on: boolean }[]>`select min_margin_percent::text as floor, ('pricelevels' = any(modules)) as on from businesses where id = ${businessId}`;
  if (!b?.on || b.floor === null) return;
  const floorBp = BigInt(Math.round(Number(b.floor) * 100));
  const after = lines.map((l) => lineCents(l.quantity, l.unitPrice) - l.discount);
  const base = after.reduce((s, a) => s + (a > 0n ? a : 0n), 0n);
  lines.forEach((l, i) => {
    if (l.costPrice <= 0n) return;
    const share = base > 0n ? (saleDiscount * (after[i]! > 0n ? after[i]! : 0n) + base / 2n) / base : 0n;
    let net = after[i]! - share;
    if (l.rateBps && l.rateBps > 0n && l.taxClass !== "exempt") net = (net * 10000n) / (10000n + l.rateBps);
    const needed = (lineCents(l.quantity, l.costPrice) * (10000n + floorBp) + 5000n) / 10000n;
    if (net < needed) {
      throw new AppError(403, `${l.productName} would sell below the minimum margin of ${Number(b.floor)}%. Ask a manager to approve this price.`);
    }
  });
}
