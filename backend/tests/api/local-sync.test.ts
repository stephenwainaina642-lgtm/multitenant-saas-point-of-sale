import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetData } from "../support/db.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";
import { registerTenant, PASSWORD } from "../support/seed.js";

const PORT = 5975; const base = `http://127.0.0.1:${PORT}`;
const GOOD = "nxs_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4";

describe("offline shop server: cloud sync settings", () => {
  let srv: RunningServer; let dir: string; let shop: Awaited<ReturnType<typeof registerTenant>>; let token: string;
  const jfetch = async (p: string, init: RequestInit & { token?: string; biz?: string } = {}) => {
    const r = await fetch(`${base}${p}`, { ...init, headers: { "content-type": "application/json", "x-auth-mode": "bearer", ...(init.token && { authorization: `Bearer ${init.token}` }), ...(init.biz && { "x-business-id": init.biz }) } });
    let body: any = {}; try { body = await r.json(); } catch { /* none */ }
    return { status: r.status, body };
  };
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexa-syncdir-"));
    await resetData();
    srv = startServer(PORT, { NODE_ENV: "production", LOCAL_SERVER: "1", JWT_SECRET: "local-sync-test-secret-0123456789abcdef", OPEN_REGISTRATION: "1", LICENCE_DIR: dir, DEVICE_ID: "SYNC-TEST-DEVICE-0001" });
    await waitForHealth(`${base}/api/health`, 20_000, srv);
    shop = await registerTenant("Sync Shop");
    token = (await jfetch("/api/auth/login", { method: "POST", body: JSON.stringify({ email: shop.email, password: PASSWORD }) })).body.data.token;
  }, 90_000);
  afterAll(async () => { await srv?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = (p: string, method = "GET", body?: unknown) => jfetch(`/api/local-sync${p}`, { method, token, biz: shop.businessPublicId, ...(body !== undefined && { body: JSON.stringify(body) }) });

  it("needs a signed-in owner", async () => {
    expect((await jfetch("/api/local-sync")).status).toBe(401);
  });
  it("starts not set up, with nothing waiting to be sent for an empty shop", async () => {
    const r = await call("");
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ configured: false, canSync: false, lastOkAt: null });
  });
  it("refuses something that is not a sync token", async () => {
    expect((await call("/token", "PUT", { token: "hello" })).status).toBe(400);
    expect((await call("/token", "PUT", {})).status).toBe(400);
  });
  it("saves a token on this computer only, never shows it back, and can remove it", async () => {
    const r = await call("/token", "PUT", { token: GOOD });
    expect(r.status).toBe(200);
    expect(r.body.data.configured).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain(GOOD);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "sync.json"), "utf8")).token).toBe(GOOD);
    expect(JSON.stringify((await call("")).body)).not.toContain(GOOD);
    const d = await call("/token", "DELETE");
    expect(d.body.data.configured).toBe(false);
    expect(fs.existsSync(path.join(dir, "sync.json"))).toBe(false);
  });
  it("cannot sync now without a token or a cloud address", async () => {
    expect((await call("/run", "POST", {})).status).toBe(400);
    await call("/token", "PUT", { token: GOOD });
    const r = await call("/run", "POST", {});
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/cloud address/);
  });
});
