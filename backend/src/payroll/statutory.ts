/**
 * Kenyan statutory payroll deductions, monthly. Rates as published for 2026 (KRA PAYE brochure and NSSF/SHIF/Housing Levy notices).
 * They change by law: have an accountant confirm them before relying on a payslip. Amounts are in cents internally.
 *  - NSSF (employee): 6% of pay up to the upper earnings limit of KSh 108,000 (max 6,480).
 *  - SHIF: 2.75% of gross, minimum KSh 300.
 *  - Affordable Housing Levy (employee): 1.5% of gross.
 *  - NSSF, SHIF and the housing levy are deducted before PAYE. PAYE bands: 10% to 24,000; 25% to 32,333; 30% to 500,000;
 *    32.5% to 800,000; 35% above. Personal relief KSh 2,400 a month.
 */
export const RATES = { nssfRate: 0.06, nssfUpper: 108_000, shifRate: 0.0275, shifMin: 300, housingRate: 0.015, relief: 2_400 };
const BANDS: [number, number][] = [[24_000, 0.1], [32_333, 0.25], [500_000, 0.3], [800_000, 0.325], [Infinity, 0.35]];
const r2 = (n: number) => Math.round(n * 100) / 100;

export function statutory(gross: number) {
  if (!(gross > 0)) return { nssf: 0, shif: 0, housingLevy: 0, taxable: 0, paye: 0, total: 0 };
  const nssf = r2(RATES.nssfRate * Math.min(gross, RATES.nssfUpper));
  const shif = r2(Math.max(RATES.shifMin, RATES.shifRate * gross));
  const housingLevy = r2(RATES.housingRate * gross);
  const taxable = Math.max(0, r2(gross - nssf - shif - housingLevy));
  let tax = 0, floor = 0;
  for (const [top, rate] of BANDS) {
    if (taxable > floor) tax += (Math.min(taxable, top) - floor) * rate;
    floor = top;
  }
  const paye = Math.max(0, r2(tax - RATES.relief));
  return { nssf, shif, housingLevy, taxable, paye, total: r2(nssf + shif + housingLevy + paye) };
}
