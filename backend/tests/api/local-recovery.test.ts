import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetData } from "../support/db.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";

const PORT = 5970; const base = `http://127.0.0.1:${PORT}`;
const PW1 = "First-Password-123"; const PW2 = "Second-Password-456"; const PW3 = "Third-Password-789";
let srv: RunningServer; let dir: string;
let code1 = ""; let token = ""; let bizId = "";

const call = async (p: string, init: { method?: string; body?: unknown; token?: string; biz?: string } = {}) => {
  const r = await fetch(`${base}${p}`, { method: init.method ?? (init.body ? "POST" : "GET"),
    headers: { "content-type": "application/json", "x-auth-mode": "bearer", ...(init.token && { authorization: `Bearer ${init.token}` }), ...(init.biz && { "x-business-id": init.biz }) },
    body: init.body ? JSON.stringify(init.body) : undefined });
  let body: any = {}; try { body = await r.json(); } catch { /* none */ }
  return { status: r.status, body };
};
const login = (pw: string) => call("/api/auth/login", { body: { email: "owner@recovery.example", password: pw } });

describe("offline shop server: owner recovery code", () => {
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexa-rec-"));
    await resetData();
    srv = startServer(PORT, { NODE_ENV: "production", LOCAL_SERVER: "1", LICENCE_DIR: dir, JWT_SECRET: "local-recovery-test-secret-0123456789abcdef", OPEN_REGISTRATION: "1" });
    await waitForHealth(`${base}/api/health`, 20_000, srv);
  }, 90_000);
  afterAll(async () => { await srv?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  it("is not set up before the first sign-up, and sign-up returns the code once", async () => {
    expect((await call("/api/local-recovery")).body.data).toMatchObject({ local: true, configured: false });
    const r = await call("/api/auth/register", { body: { name: "Owner", email: "owner@recovery.example", password: PW1, businessName: "Recovery Shop", businessType: "retail" } });
    expect(r.status).toBe(201);
    code1 = r.body.data.recoveryCode; token = r.body.data.token;
    bizId = r.body.data.businesses[0].id;
    expect(code1).toMatch(/^[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}$/);
    expect((await call("/api/local-recovery")).body.data.configured).toBe(true);
  });
  it("keeps only a hash, never the code", () => {
    const raw = fs.readFileSync(path.join(dir, "recovery.json"), "utf8");
    expect(raw).not.toContain(code1); expect(raw).not.toContain(code1.replace(/-/g, ""));
    expect(JSON.parse(raw)).toMatchObject({ failures: 0 });
  });
  it("a wrong code changes nothing", async () => {
    const r = await call("/api/local-recovery/reset", { body: { code: "AAAA-AAAA-AAAA-AAAA", newPassword: PW2 } });
    expect(r.status).toBe(400);
    expect((await login(PW1)).status).toBe(200);
  });
  it("the right code sets the new password, ends old sessions, and replaces the code", async () => {
    // Sessions are cut off by whole seconds: wait out the second the sign-up token was issued in, or the old token can survive the reset by chance.
    await new Promise((r) => setTimeout(r, 1100));
    const lower = code1.toLowerCase().replace(/-/g, " "); // typed carelessly
    const r = await call("/api/local-recovery/reset", { body: { code: lower, newPassword: PW2 } });
    expect(r.status).toBe(200);
    const code2 = r.body.data.newRecoveryCode as string;
    expect(code2).toMatch(/^[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}$/); expect(code2).not.toBe(code1);
    expect((await login(PW1)).status).toBe(401);
    expect((await login(PW2)).status).toBe(200);
    // the earlier session token no longer works
    expect((await call("/api/branches", { token, biz: bizId })).status).toBe(401);
    // the used code is dead
    expect((await call("/api/local-recovery/reset", { body: { code: code1, newPassword: PW3 } })).status).toBe(400);
    code1 = code2;
  });
  it("a weak new password is refused before the code is checked or burnt", async () => {
    expect((await call("/api/local-recovery/reset", { body: { code: code1, newPassword: "short" } })).status).toBe(400);
    expect((await call("/api/local-recovery/reset", { body: { code: code1, newPassword: PW3 } })).status).toBe(200); // still works
    expect((await login(PW3)).status).toBe(200);
  });
  it("the signed-in owner can make a new code, with their password; nobody else can", async () => {
    const t = (await login(PW3)).body.data.token as string;
    expect((await call("/api/local-recovery/new-code", { body: { password: PW3 } })).status).toBe(401);
    expect((await call("/api/local-recovery/new-code", { token: t, biz: bizId, body: { password: "wrong-password-1" } })).status).toBe(400);
    const r = await call("/api/local-recovery/new-code", { token: t, biz: bizId, body: { password: PW3 } });
    expect(r.status).toBe(200);
    const fresh = r.body.data.recoveryCode as string;
    expect((await call("/api/local-recovery/reset", { body: { code: code1, newPassword: PW2 } })).status).toBe(400); // replaced code is dead
    expect((await call("/api/local-recovery/reset", { body: { code: fresh, newPassword: PW2 } })).status).toBe(200);
  });
  it("five wrong codes lock it, even for the right code", async () => {
    for (let i = 0; i < 5; i++) expect((await call("/api/local-recovery/reset", { body: { code: "ZZZZ-ZZZZ-ZZZZ-ZZZ" + i, newPassword: PW1 } })).status).toBe(400);
    const locked = await call("/api/local-recovery/reset", { body: { code: "AAAA-AAAA-AAAA-AAAA", newPassword: PW1 } });
    expect(locked.status).toBe(429);
  });
});
