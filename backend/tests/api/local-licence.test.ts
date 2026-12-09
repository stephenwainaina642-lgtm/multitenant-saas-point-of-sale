import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetData } from "../support/db.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";
import { registerTenant, PASSWORD } from "../support/seed.js";
import { generateKeyPair, signLicence, type LicencePayload } from "../../src/lib/licence.js";
import { evaluateLocal, checkInNow, localMayProceed, type LocalConfig } from "../../src/lib/local-licence.js";

const DAY = 86_400_000;
const keys = generateKeyPair();
const other = generateKeyPair();
const DEVICE = "AAAA-BBBB-CCCC-DDDD";
const now = new Date("2026-12-01T09:00:00Z");
const lic = (over: Partial<LicencePayload> = {}): LicencePayload => ({
  v: 1, licenceId: "11111111-2222-3333-4444-555555555555", customer: "Shop", plan: "Local Starter", kind: "perpetual", deviceId: DEVICE, modules: [], limits: { employees: 3, branches: 1, terminals: 1 },
  issuedAt: now.toISOString(), termEndsAt: null, maintenanceUntil: null, validUntil: new Date(now.getTime() + 30 * DAY).toISOString(), graceDays: 14, ...over });
const input = (file: unknown, persisted = { firstSeen: now.toISOString() } as any, publicKey: string | null = keys.publicKey) => ({ publicKey, file, deviceId: DEVICE, persisted, trialDays: 14 });
const at = (d: number) => new Date(now.getTime() + d * DAY);

describe("which state an offline install is in (pure)", () => {
  it("is not enforced without a public key in the installer", () => {
    const r = evaluateLocal(input(null, {}, null), now).status;
    expect(r.state).toBe("not_enforced"); expect(r.restricted).toBe(false);
  });
  it("runs a trial from the first start, then turns read-only", () => {
    expect(evaluateLocal(input(null), now).status).toMatchObject({ state: "trial", restricted: false, daysLeft: 14 });
    expect(evaluateLocal(input(null), at(13)).status).toMatchObject({ state: "trial", restricted: false });
    expect(evaluateLocal(input(null), at(15)).status).toMatchObject({ state: "trial_ended", restricted: true });
  });
  it("a genuine licence for this computer is valid, with its limits", () => {
    const r = evaluateLocal(input(signLicence(lic(), keys.privateKey)), now).status;
    expect(r).toMatchObject({ state: "valid", restricted: false, plan: "Local Starter", limits: { employees: 3, branches: 1, terminals: 1 } });
  });
  it("refuses forged, edited and other-key licences", () => {
    const good = signLicence(lic(), keys.privateKey);
    expect(evaluateLocal(input(signLicence(lic(), other.privateKey)), now).status.state).toBe("invalid");
    const edited = { ...good, payload: Buffer.from(JSON.stringify({ ...lic(), limits: { employees: null, branches: null, terminals: null } })).toString("base64url") };
    expect(evaluateLocal(input(edited), now).status).toMatchObject({ state: "invalid", restricted: true });
    expect(evaluateLocal(input({ nonsense: 1 }), now).status.state).toBe("invalid");
  });
  it("a licence made for another computer does not work here", () => {
    expect(evaluateLocal(input(signLicence(lic({ deviceId: "ZZZZ-ZZZZ-ZZZZ-ZZZZ" }), keys.privateKey)), now).status).toMatchObject({ state: "wrong_device", restricted: true });
  });
  it("follows the offline window, grace days and term end", () => {
    const f = signLicence(lic(), keys.privateKey);
    expect(evaluateLocal(input(f), at(31)).status).toMatchObject({ state: "check_in_due", restricted: false });
    expect(evaluateLocal(input(f), at(45)).status).toMatchObject({ state: "check_in_overdue", restricted: true });
    expect(evaluateLocal(input(signLicence(lic({ kind: "term", termEndsAt: at(5).toISOString() }), keys.privateKey)), at(6)).status).toMatchObject({ state: "expired", restricted: true });
  });
  it("a withdrawn licence is read-only, until a different licence is installed", () => {
    const f = signLicence(lic(), keys.privateKey);
    const persisted = { firstSeen: now.toISOString(), revokedLicenceIds: [lic().licenceId] };
    expect(evaluateLocal(input(f, persisted), now).status).toMatchObject({ state: "revoked", restricted: true });
    const fresh = signLicence(lic({ licenceId: "99999999-2222-3333-4444-555555555555" }), keys.privateKey);
    expect(evaluateLocal(input(fresh, persisted), now).status.state).toBe("valid");
  });
  it("notices a clock set back by more than a day", () => {
    const persisted = { firstSeen: now.toISOString(), lastSeen: at(10).toISOString() };
    expect(evaluateLocal(input(signLicence(lic(), keys.privateKey), persisted), now).status).toMatchObject({ state: "clock_tampered", restricted: true });
    expect(evaluateLocal(input(signLicence(lic(), keys.privateKey), { ...persisted, lastSeen: new Date(now.getTime() + 3600_000).toISOString() }), now).status.state).toBe("valid");
  });
  it("read-only still allows reading, signing in/out and installing a licence, and nothing else", () => {
    expect(localMayProceed("GET", "/api/sales")).toBe(true);
    expect(localMayProceed("POST", "/api/auth/login")).toBe(true);
    expect(localMayProceed("POST", "/api/local-licence")).toBe(true);
    expect(localMayProceed("POST", "/api/sales")).toBe(false);
    expect(localMayProceed("DELETE", "/api/products/1")).toBe(false);
  });
});

describe("check-in", () => {
  let dir: string; let c: LocalConfig;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexa-lic-"));
    c = { publicKey: keys.publicKey, dir, deviceId: DEVICE, trialDays: 14, checkInUrl: "https://example.test/api/licences/check-in" };
    fs.writeFileSync(path.join(dir, "licence.json"), JSON.stringify(signLicence(lic({ validUntil: at(-1).toISOString() }), keys.privateKey)));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("stores a fresh genuine file", async () => {
    const fresh = signLicence(lic({ validUntil: at(30).toISOString() }), keys.privateKey);
    expect((await checkInNow(c, reply(200, { success: true, data: { status: "active", file: fresh } }))).ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "licence.json"), "utf8")).payload).toBe(fresh.payload);
  });
  it("ignores a file signed with another key, or for another licence, and changes nothing", async () => {
    const before = fs.readFileSync(path.join(dir, "licence.json"), "utf8");
    expect((await checkInNow(c, reply(200, { data: { status: "active", file: signLicence(lic(), other.privateKey) } }))).ok).toBe(false);
    expect((await checkInNow(c, reply(200, { data: { status: "active", file: signLicence(lic({ licenceId: "aaaaaaaa-2222-3333-4444-555555555555" }), keys.privateKey) } }))).ok).toBe(false);
    expect(fs.readFileSync(path.join(dir, "licence.json"), "utf8")).toBe(before);
  });
  it("does not break when the internet is down", async () => {
    const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    expect(await checkInNow(c, down)).toMatchObject({ ok: false });
  });
  it("remembers a withdrawal", async () => {
    const r = await checkInNow(c, reply(200, { data: { status: "revoked", message: "withdrawn" } }));
    expect(r.ok).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "licence-state.json"), "utf8")).revokedLicenceIds).toContain(lic().licenceId);
  });
});

describe("the running offline server", () => {
  const PORT = 5968; const base = `http://127.0.0.1:${PORT}`;
  let srv: RunningServer; let dir: string; let shop: Awaited<ReturnType<typeof registerTenant>>;
  const jfetch = async (p: string, init: RequestInit & { token?: string; biz?: string } = {}) => {
    const r = await fetch(`${base}${p}`, { ...init, headers: { "content-type": "application/json", "x-auth-mode": "bearer", ...(init.token && { authorization: `Bearer ${init.token}` }), ...(init.biz && { "x-business-id": init.biz }) } });
    let body: any = {}; try { body = await r.json(); } catch { /* none */ }
    return { status: r.status, body };
  };
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexa-licdir-"));
    await resetData();
    srv = startServer(PORT, { NODE_ENV: "production", LOCAL_SERVER: "1", JWT_SECRET: "local-licence-test-secret-0123456789abcdef", OPEN_REGISTRATION: "1", LICENCE_PUBLIC_KEY: keys.publicKey, LICENCE_DIR: dir, DEVICE_ID: DEVICE, LICENCE_TRIAL_DAYS: "14" });
    await waitForHealth(`${base}/api/health`, 20_000, srv);
    shop = await registerTenant("Licence Shop");
  }, 90_000);
  afterAll(async () => { await srv?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const login = async () => (await jfetch("/api/auth/login", { method: "POST", body: JSON.stringify({ email: shop.email, password: PASSWORD }) })).body.data.token as string;
  const newBranch = (token: string, name: string) => jfetch("/api/branches", { method: "POST", token, biz: shop.businessPublicId, body: JSON.stringify({ name }) });
  const state = async () => (await jfetch("/api/local-licence")).body.data;

  it("starts in a trial and shows the device code to send to nexaPOS", async () => {
    const s = await state();
    expect(s).toMatchObject({ state: "trial", restricted: false, deviceId: DEVICE, enforced: true });
    expect(typeof s.daysLeft).toBe("number");
  });
  it("refuses a forged licence and one for another computer", async () => {
    const forged = await jfetch("/api/local-licence", { method: "POST", body: JSON.stringify({ file: signLicence(lic(), other.privateKey) }) });
    expect(forged.status).toBe(400);
    const wrong = await jfetch("/api/local-licence", { method: "POST", body: JSON.stringify({ file: signLicence(lic({ deviceId: "ZZZZ-ZZZZ-ZZZZ-ZZZZ" }), keys.privateKey) }) });
    expect(wrong.status).toBe(400); expect(wrong.body.message).toContain(DEVICE);
    expect((await state()).state).toBe("trial");
  });
  it("a genuine licence for this computer is accepted and its branch limit is enforced", async () => {
    const ok = await jfetch("/api/local-licence", { method: "POST", body: JSON.stringify({ file: signLicence(lic(), keys.privateKey) }) });
    expect(ok.status).toBe(200); expect(ok.body.data).toMatchObject({ state: "valid", plan: "Local Starter" });
    const t = await login();
    const first = await newBranch(t, "Second place");
    expect(first.status).toBe(403); expect(first.body.message).toMatch(/Local Starter plan allows 1 branch/);
  });
  it("after the trial and with a withdrawn licence the install is read-only but readable and can still sign in", async () => {
    // withdraw it through the state file, as a check-in would
    fs.writeFileSync(path.join(dir, "licence-state.json"), JSON.stringify({ firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString(), revokedLicenceIds: [lic().licenceId] }));
    await new Promise((r) => setTimeout(r, 10_500)); // the server re-reads its licence files every 10 seconds
    expect((await state()).state).toBe("revoked");
    const t = await login(); // signing in still works
    expect(t).toBeTruthy();
    expect((await jfetch("/api/branches", { token: t, biz: shop.businessPublicId })).status).toBe(200); // reading works
    const blocked = await jfetch("/api/categories", { method: "POST", token: t, biz: shop.businessPublicId, body: JSON.stringify({ name: "Nope" }) });
    expect(blocked.status).toBe(402); expect(blocked.body.code).toBe("LICENCE_RESTRICTED");
    // a different, genuine licence lifts it
    const fresh = signLicence(lic({ licenceId: "99999999-2222-3333-4444-555555555555" }), keys.privateKey);
    expect((await jfetch("/api/local-licence", { method: "POST", body: JSON.stringify({ file: fresh }) })).body.data.state).toBe("valid");
    const allowed = await jfetch("/api/categories", { method: "POST", token: t, biz: shop.businessPublicId, body: JSON.stringify({ name: "Yes" }) });
    expect(allowed.status).not.toBe(402);
  }, 60_000);
});

describe("terminal and module limits from the licence", () => {
  const PORT = 5967; const base = `http://127.0.0.1:${PORT}`;
  let srv: RunningServer; let dir: string; let shop: Awaited<ReturnType<typeof registerTenant>>; let token = "";
  const call = async (p: string, init: { method?: string; till?: string; body?: string } = {}) => {
    const r = await fetch(`${base}${p}`, { method: init.method, body: init.body, headers: { "content-type": "application/json", "x-auth-mode": "bearer", authorization: `Bearer ${token}`, "x-business-id": shop.businessPublicId, ...(init.till && { "x-till-id": init.till }) } });
    let body: any = {}; try { body = await r.json(); } catch { /* none */ }
    return { status: r.status, body };
  };
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexa-licdir-"));
    await resetData();
    srv = startServer(PORT, { NODE_ENV: "production", LOCAL_SERVER: "1", JWT_SECRET: "local-licence-test-secret-0123456789abcdef", OPEN_REGISTRATION: "1", LICENCE_PUBLIC_KEY: keys.publicKey, LICENCE_DIR: dir, DEVICE_ID: DEVICE, LICENCE_TRIAL_DAYS: "14" });
    await waitForHealth(`${base}/api/health`, 20_000, srv);
    shop = await registerTenant("Limits Shop");
    token = (await (await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json", "x-auth-mode": "bearer" }, body: JSON.stringify({ email: shop.email, password: PASSWORD }) })).json() as any).data.token;
    const file = signLicence(lic({ modules: ["purchasing"], limits: { employees: 5, branches: 3, terminals: 2 } }), keys.privateKey);
    const r = await fetch(`${base}/api/local-licence`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file }) });
    expect(r.status).toBe(200);
  }, 90_000);
  afterAll(async () => { await srv?.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  it("lets as many tills work as the licence allows and refuses an extra one", async () => {
    expect((await call("/api/branches", { till: "till-aaaaaaaa" })).status).toBe(200);
    expect((await call("/api/branches", { till: "till-bbbbbbbb" })).status).toBe(200);
    const third = await call("/api/branches", { till: "till-cccccccc" });
    expect(third.status).toBe(403); expect(third.body.code).toBe("TERMINAL_LIMIT"); expect(third.body.message).toMatch(/allows 2 tills/);
    expect((await call("/api/branches", { till: "till-aaaaaaaa" })).status).toBe(200); // a till already in keeps working
  });
  it("still lets a refused till see the licence page and the health check", async () => {
    expect((await fetch(`${base}/api/local-licence`, { headers: { "x-till-id": "till-cccccccc" } })).status).toBe(200);
    expect((await fetch(`${base}/api/health`, { headers: { "x-till-id": "till-cccccccc" } })).status).toBe(200);
  });
  it("calls without a till id (callbacks, scripts) are not counted or refused", async () => {
    expect((await call("/api/branches")).status).toBe(200);
  });
  it("only the modules in the licence work; the rest are refused", async () => {
    expect((await call("/api/suppliers", { till: "till-aaaaaaaa" })).status).toBe(200);            // purchasing: in the licence
    const docs = await call("/api/quotations", { till: "till-aaaaaaaa" });                          // documents: not in the licence
    expect(docs.status).toBe(403); expect(docs.body.message).toMatch(/not included/);
  });
  it("an older licence keeps the features that used to be core; a licence sold by module gets exactly its list", async () => {
    expect((await call("/api/expenses", { till: "till-aaaaaaaa" })).status).toBe(200); // older licence: expenses was core, so still on
    expect((await call("/api/employees", { till: "till-aaaaaaaa" })).status).toBe(200);
    const strict = signLicence(lic({ modules: ["purchasing", "expenses"], strictModules: true, limits: { employees: 5, branches: 3, terminals: 2 } }), keys.privateKey);
    expect((await fetch(`${base}/api/local-licence`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file: strict }) })).status).toBe(200);
    expect((await call("/api/expenses", { till: "till-aaaaaaaa" })).status).toBe(200);   // listed
    const emp = await call("/api/employees", { till: "till-aaaaaaaa" });                  // not listed
    expect(emp.status).toBe(403); expect(emp.body.message).toMatch(/Staff & roles is not included/);
    const sh = await call("/api/shifts/current", { till: "till-aaaaaaaa" });
    expect(sh.status).toBe(403); expect(sh.body.message).toMatch(/Shifts & cash-up/);
    expect((await call("/api/branches", { till: "till-aaaaaaaa" })).status).toBe(200);    // the branch list stays open
  });
});
