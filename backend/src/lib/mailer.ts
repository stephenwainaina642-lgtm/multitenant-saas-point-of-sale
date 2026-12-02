import nodemailer from "nodemailer";
import type { AppConfig } from "./config.js";

export type Mail = { to: string; subject: string; text: string };

/** "nexaPOS <no-reply@x.com>" or a bare address, as the name and address Brevo wants. */
function parseFrom(from: string): { name?: string; email: string } {
  const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^<>\s]+)>\s*$/.exec(from);
  return m ? { ...(m[1] ? { name: m[1].trim() } : {}), email: m[2]! } : { email: from.trim() };
}

/** Sends real e-mail: over HTTPS through Brevo when BREVO_API_KEY is set (works where SMTP is blocked), else through the SMTP server. Returns null when e-mail is not set up. */
export function createMailer(config: Pick<AppConfig, "smtp" | "brevo">): ((mail: Mail) => Promise<void>) | null {
  const brevo = config.brevo;
  if (brevo) {
    const sender = parseFrom(brevo.from);
    return async (mail) => {
      const res = await fetch(brevo.apiUrl, {
        method: "POST",
        headers: { "api-key": brevo.apiKey, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ sender, to: [{ email: mail.to }], subject: mail.subject, textContent: mail.text }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        throw new Error(`Brevo refused the e-mail (${res.status}): ${detail}`);
      }
    };
  }
  const smtp = config.smtp;
  if (!smtp) return null;
  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    ...(smtp.user && { auth: { user: smtp.user, pass: smtp.pass ?? "" } }),
    connectionTimeout: 10_000,
    socketTimeout: 15_000,
  });
  return async (mail) => {
    await transport.sendMail({ from: smtp.from, to: mail.to, subject: mail.subject, text: mail.text });
  };
}
