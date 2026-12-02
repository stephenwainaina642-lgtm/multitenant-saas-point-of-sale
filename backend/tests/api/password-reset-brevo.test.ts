import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";
import { registerTenant, PASSWORD } from "../support/seed.js";

const cfg = loadTestConfig();
type Got = { headers: http.IncomingHttpHeaders; body: any };

/** Brevo is reached over HTTPS (port 443), which free hosts allow when they block SMTP. A local stand-in plays Brevo here. */
describe("password reset e-mail through Brevo's HTTPS API", () => {
  const got: Got[] = [];
  let status = 201;
  let brevo: http.Server; let srv: RunningServer; let base: string; let email: string;
  const call = async (path: string, body: unknown, method = "POST") => {
    const r = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, ...(method === "POST" && { body: JSON.stringify(body) }) });
    return { status: r.status, body: (await r.json()) as any };
  };
  const settle = () => new Promise((r) => setTimeout(r, 1500));

  beforeAll(async () => {
    await resetData();
    brevo = http.createServer((req, res) => {
      let d = ""; req.on("data", (c) => (d += c));
      req.on("end", () => { got.push({ headers: req.headers, body: JSON.parse(d) }); res.statusCode = status; res.setHeader("content-type", "application/json"); res.end(status === 201 ? '{"messageId":"x"}' : '{"message":"Sender not verified"}'); });
    });
    await new Promise<void>((r) => brevo.listen(0, "127.0.0.1", r));
    const port = cfg.apiPort + 21;
    srv = startServer(port, { BREVO_API_KEY: "xkeysib-test-key", BREVO_API_URL: `http://127.0.0.1:${(brevo.address() as AddressInfo).port}/v3/smtp/email`, MAIL_FROM: "nexaPOS <no-reply@nexa.test>", APP_URL: "http://app.nexa.test" });
    base = `http://127.0.0.1:${port}/api`;
    await waitForHealth(`${base}/health`, 40_000, srv);
    email = (await registerTenant("Brevo Shop")).email;
  }, 90_000);
  afterAll(async () => { await srv?.stop(); await new Promise((r) => brevo?.close(() => r(null))); });

  it("reports that e-mail is set up", async () => {
    expect((await call("/auth/capabilities", null, "GET")).body.data.passwordResetEmail).toBe(true);
  });
  it("sends the reset link through the API with the key, sender, recipient and a working link", async () => {
    expect((await call("/auth/forgot-password", { email })).status).toBe(200);
    await settle();
    expect(got).toHaveLength(1);
    const m = got[0]!;
    expect(m.headers["api-key"]).toBe("xkeysib-test-key");
    expect(m.body.sender).toEqual({ name: "nexaPOS", email: "no-reply@nexa.test" });
    expect(m.body.to).toEqual([{ email }]);
    expect(m.body.subject).toMatch(/Reset your nexaPOS password/);
    const token = /http:\/\/app\.nexa\.test\/#reset-password=([0-9a-f]{64})/.exec(m.body.textContent)?.[1];
    expect(token).toBeTruthy();
    const r = await call("/auth/reset-password", { token, newPassword: "Fresh-Pass-2026!" });
    expect(r.status).toBe(200);
    expect((await call("/auth/login", { email, password: "Fresh-Pass-2026!" })).status).toBe(200);
    expect((await call("/auth/login", { email, password: PASSWORD })).status).toBe(401);
  });
  it("an unknown address gets the same reply and nothing is sent", async () => {
    const before = got.length;
    const r = await call("/auth/forgot-password", { email: "nobody@nowhere.example" });
    expect(r.status).toBe(200);
    await settle();
    expect(got.length).toBe(before);
  });
  it("when Brevo refuses, the page still answers the same and the server stays up", async () => {
    status = 400;
    const r = await call("/auth/forgot-password", { email: "notanemail" });
    expect(r.status).toBe(400); // not an address at all
    const ok = await call("/auth/forgot-password", { email });
    expect(ok.status).toBe(200);
    await settle();
    expect((await call("/health", null, "GET")).status).toBe(200);
  });
});
