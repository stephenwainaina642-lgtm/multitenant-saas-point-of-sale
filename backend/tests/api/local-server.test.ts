import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetData } from "../support/db.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";
import { registerTenant, PASSWORD } from "../support/seed.js";

const PORT = 5967;
const base = `http://127.0.0.1:${PORT}`;
let srv: RunningServer;
let dir: string;
let shop: Awaited<ReturnType<typeof registerTenant>>;

describe("offline install: the server also serves the web app over plain http", () => {
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexa-static-"));
    fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>nexaPOS test shell</title>");
    fs.mkdirSync(path.join(dir, "assets"));
    fs.writeFileSync(path.join(dir, "assets", "app.js"), "console.log('app')");
    await resetData();
    // Production mode, as the installed app runs, but with the local-server switch.
    srv = startServer(PORT, { NODE_ENV: "production", LOCAL_SERVER: "1", LICENCE_DIR: path.join(dir, "licence"), STATIC_DIR: dir, JWT_SECRET: "local-server-test-secret-0123456789abcdef", OPEN_REGISTRATION: "1" });
    await waitForHealth(`${base}/api/health`, 20_000, srv);
    // register through the API of this server (bearer mode keeps the helper simple)
    shop = await registerTenant("Local Shop");
  }, 90_000);
  afterAll(async () => { await srv?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  it("hands out the web app at / and at deep links, but keeps /api for the API", async () => {
    const root = await fetch(`${base}/`);
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("nexaPOS test shell");
    const deep = await fetch(`${base}/sales/history`);
    expect(deep.status).toBe(200);
    expect(await deep.text()).toContain("nexaPOS test shell");
    expect((await fetch(`${base}/assets/app.js`)).headers.get("content-type")).toMatch(/javascript/);
    const missingApi = await fetch(`${base}/api/does-not-exist`);
    expect(missingApi.status).toBe(404);
    expect(missingApi.headers.get("content-type")).toMatch(/json/);
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });

  it("does not force https (no HSTS, no upgrade-insecure-requests)", async () => {
    const res = await fetch(`${base}/`);
    expect(res.headers.get("strict-transport-security")).toBeNull();
    expect(res.headers.get("content-security-policy") ?? "").not.toMatch(/upgrade-insecure-requests/);
    expect(res.headers.get("content-security-policy") ?? "").toMatch(/default-src 'self'/);
  });

  it("the session cookie works over http, and a till on the same address may change data", async () => {
    const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: shop.email, password: PASSWORD }) });
    expect(login.status).toBe(200);
    const c = login.headers.getSetCookie().find((x) => x.startsWith("nexa_session="))!;
    expect(c).toMatch(/HttpOnly/i);
    expect(c).not.toMatch(/;\s*Secure/i);
    const cookie = c.split(";")[0]!;
    const change = (origin: string) => fetch(`${base}/api/categories`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie, "x-requested-with": "nexapos", origin, "x-business-id": String(shop.businessId) },
      body: JSON.stringify({ name: `Cat ${Math.random()}` }),
    });
    // The till's page came from this server's own address (any address the PC has on the network).
    expect((await change(`http://127.0.0.1:${PORT}`)).status).not.toBe(403);
    // A page from some other site is still refused.
    expect((await change("http://evil.example")).status).toBe(403);
  });
});

describe("offline shop server: sign-up closes once the first business exists", () => {
  const P2 = 5969; const b2 = `http://127.0.0.1:${P2}`;
  let s2: RunningServer;
  const reg = async (n: string) => (await fetch(`${b2}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json", "x-auth-mode": "bearer" },
    body: JSON.stringify({ name: "O", email: `${n}-${Date.now()}@nexa-test.example`, password: PASSWORD, businessName: `Shop ${n}`, businessType: "retail" }) })).status;
  const open = async () => (await (await fetch(`${b2}/api/auth/signup-mode`)).json()).data.open as boolean;
  beforeAll(async () => {
    await resetData();
    s2 = startServer(P2, { NODE_ENV: "production", LOCAL_SERVER: "1", LICENCE_DIR: path.join(os.tmpdir(), "nexa-lic-p2"), JWT_SECRET: "local-server-test-secret-0123456789abcdef", OPEN_REGISTRATION: "1" });
    await waitForHealth(`${b2}/api/health`, 20_000, s2);
  }, 60_000);
  afterAll(async () => { await s2?.stop(); });

  it("lets the owner create the first business, then refuses everyone else", async () => {
    expect(await open()).toBe(true);
    expect(await reg("first")).toBe(201);
    expect(await open()).toBe(false);
    expect(await reg("second")).toBe(403);
  });
});
