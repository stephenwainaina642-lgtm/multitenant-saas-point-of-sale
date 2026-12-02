/**
 * Central, validated runtime configuration. Secrets are never defaulted:
 * a missing JWT_SECRET stops the server at startup instead of failing per request.
 */
export type AppConfig = {
  port: number;
  /** Offline install on a shop network: plain http, same-origin tills, serves the web screens itself (LOCAL_SERVER=1). */
  localServer: boolean;
  /** Folder with the built web app to serve (STATIC_DIR). Only used by the offline install. */
  staticDir: string | null;
  nodeEnv: string;
  isProduction: boolean;
  jwtSecret: string;
  jwtExpiresIn: string;
  corsOrigins: string[];
  /** Number of reverse proxies in front of the app (0 = none). Render alone is 1; behind a Vercel pass-through it is 2. */
  trustProxy: number;
  loginRateLimitMax: number;
  registerRateLimitMax: number;
  /** Anyone may open a business (OPEN_REGISTRATION=1). Off by default: sign-up is by invitation only. */
  openRegistration: boolean;
  /** Failed sign-ins allowed per email address per 15 minutes, from any network. */
  accountLoginFailuresMax: number;
  /** Public address of the web app, used in password-reset links. */
  appUrl: string | null;
  /** Present only when outgoing e-mail is fully configured. */
  /** E-mail over HTTPS (port 443). Needed on hosts such as Render's free plan, which block every SMTP port. Takes priority over smtp. */
  brevo: { apiKey: string; apiUrl: string; from: string } | null;
  smtp: { host: string; port: number; secure: boolean; user: string | null; pass: string | null; from: string } | null;
};

const DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV || "development";
  const isProduction = nodeEnv === "production";

  const jwtSecret = env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error("JWT_SECRET is not set. Add it to backend/.env before starting the server.");
  }
  if (isProduction && jwtSecret.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters in production.");
  }

  const configured = (env.CORS_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  const smtpHost = (env.SMTP_HOST ?? "").trim();
  const mailFrom = (env.MAIL_FROM ?? "").trim();
  const appUrl = (env.APP_URL ?? "").trim().replace(/\/+$/, "");
  const brevoKey = (env.BREVO_API_KEY ?? "").trim();
  if ((smtpHost || brevoKey) && (!mailFrom || !appUrl)) {
    throw new Error("SMTP_HOST or BREVO_API_KEY is set, so MAIL_FROM and APP_URL must be set too (password-reset e-mails need them).");
  }
  if (appUrl && !/^https?:\/\//.test(appUrl)) throw new Error("APP_URL must start with http:// or https://");

  return {
    port: Number(env.PORT) || 5000,
    localServer: env.LOCAL_SERVER === "1",
    staticDir: (env.STATIC_DIR ?? "").trim() || null,
    nodeEnv,
    isProduction,
    jwtSecret,
    jwtExpiresIn: env.JWT_EXPIRES_IN || "12h",
    // Production must list its origins explicitly; development defaults to Vite.
    corsOrigins: configured.length > 0 ? configured : isProduction ? [] : DEV_ORIGINS,
    trustProxy: /^[1-9]$/.test((env.TRUST_PROXY ?? "").trim()) ? Number(env.TRUST_PROXY) : 0,
    loginRateLimitMax: Number(env.LOGIN_RATE_LIMIT_MAX) || 10,
    registerRateLimitMax: Number(env.REGISTER_RATE_LIMIT_MAX) || 10,
    openRegistration: env.OPEN_REGISTRATION === "1",
    accountLoginFailuresMax: Number(env.ACCOUNT_LOGIN_FAILURES_MAX) || 10,
    appUrl: appUrl || null,
    brevo: brevoKey && mailFrom && appUrl ? { apiKey: brevoKey, apiUrl: (env.BREVO_API_URL ?? "").trim() || "https://api.brevo.com/v3/smtp/email", from: mailFrom } : null,
    smtp: smtpHost && mailFrom && appUrl
      ? {
          host: smtpHost,
          port: Number(env.SMTP_PORT) || 587,
          secure: env.SMTP_SECURE === "1",
          user: env.SMTP_USER || null,
          pass: env.SMTP_PASS || null,
          from: mailFrom,
        }
      : null,
  };
}
