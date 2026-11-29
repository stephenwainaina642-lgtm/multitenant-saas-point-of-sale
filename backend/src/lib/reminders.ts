/**
 * Which renewal reminder (if any) is due for a subscription right now. Pure, so the timing is easy to test.
 *
 * Only the MOST RECENT threshold that has passed is returned, so if the scheduler was down for a week the customer
 * gets one relevant reminder, not a burst of old ones.
 */
export const REMINDER_KINDS = ["renewal_14d", "renewal_7d", "renewal_3d", "renewal_1d", "renewal_due", "overdue_1d", "overdue_3d", "before_suspension"] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];
const DAY = 86_400_000;

export function dueReminder(sub: { currentPeriodEnd: Date | null; graceDays: number; status: string }, now: Date): ReminderKind | null {
  const end = sub.currentPeriodEnd;
  if (!end) return null; // no renewal date (one-time licence, or never paid)
  if (!["trial", "active", "past_due", "grace"].includes(sub.status)) return null; // suspended, cancelled, expired, waiting: no automatic nagging
  const untilEnd = end.getTime() - now.getTime();
  if (untilEnd >= 0) {
    const days = Math.ceil(untilEnd / DAY);
    if (days > 14) return null;
    if (days > 7) return "renewal_14d";
    if (days > 3) return "renewal_7d";
    if (days > 1) return "renewal_3d";
    if (days === 1) return "renewal_1d";
    return "renewal_due"; // ends within the next day
  }
  const over = now.getTime() - end.getTime();
  const graceEnds = end.getTime() + sub.graceDays * DAY;
  if (now.getTime() > graceEnds) return null; // already restricted: the owner has the banner and the renewal page
  if (sub.graceDays >= 1 && graceEnds - now.getTime() <= DAY) return "before_suspension";
  if (over >= 3 * DAY) return "overdue_3d";
  if (over >= DAY) return "overdue_1d";
  return "renewal_due";
}

export const PLACEHOLDERS = ["customer", "business", "package", "term", "date", "amount", "days", "grace_end", "link"] as const;

export const DEFAULT_TEMPLATES: Record<ReminderKind, { subject: string; body: string }> = {
  renewal_14d: { subject: "Your nexaPOS {term} renews in 2 weeks", body: "Hello {customer},\n\nYour nexaPOS {package} {term} for {business} is due for renewal on {date}. Amount due: {amount}.\n\nRenew securely: {link}\n(Sign in, open Settings > Subscription and choose Pay by M-Pesa.)\n\nThank you for using nexaPOS." },
  renewal_7d: { subject: "Your nexaPOS {term} renews in 7 days", body: "Hello {customer},\n\nA reminder that your nexaPOS {package} {term} for {business} is due on {date}. Amount due: {amount}.\n\nRenew securely: {link}\n\nThank you for using nexaPOS." },
  renewal_3d: { subject: "Your nexaPOS {term} renews in 3 days", body: "Hello {customer},\n\nYour nexaPOS {package} {term} for {business} is due on {date} ({days} days from now). Amount due: {amount}.\n\nRenew securely: {link}\n\nThank you for using nexaPOS." },
  renewal_1d: { subject: "Your nexaPOS {term} renews tomorrow", body: "Hello {customer},\n\nYour nexaPOS {package} {term} for {business} is due tomorrow, {date}. Amount due: {amount}.\n\nRenew securely: {link}\n\nThank you for using nexaPOS." },
  renewal_due: { subject: "Your nexaPOS {term} is due today", body: "Hello {customer},\n\nYour nexaPOS {package} {term} for {business} is due now ({date}). Amount due: {amount}.\n\nRenew securely: {link}\n\nYour business keeps working for a few days after the due date, but please renew soon." },
  overdue_1d: { subject: "Your nexaPOS payment is overdue", body: "Hello {customer},\n\nYour nexaPOS {package} {term} for {business} was due on {date} and has not been paid. Amount due: {amount}.\n\nPay now: {link}\n\nEverything still works until {grace_end}." },
  overdue_3d: { subject: "Your nexaPOS payment is 3 days overdue", body: "Hello {customer},\n\nYour nexaPOS {package} {term} for {business} was due on {date}. Amount due: {amount}.\n\nPay now: {link}\n\nEverything still works until {grace_end}, after which changes will be switched off (your data is always kept)." },
  before_suspension: { subject: "Final reminder: nexaPOS changes switch off tomorrow", body: "Hello {customer},\n\nThis is the final reminder for {business}. Your nexaPOS {package} {term} was due on {date} and the grace period ends on {grace_end}. After that, adding or changing records will be switched off until you renew. Your data is never deleted and you can still view and export it.\n\nAmount due: {amount}\nPay now: {link}" },
};

/** Fills {placeholders}. Unknown ones are left as they are, and values are plain text (this is a text e-mail). */
export function renderTemplate(text: string, vars: Record<string, string>): string {
  return text.replace(/\{([a-z_]+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k]! : m));
}
