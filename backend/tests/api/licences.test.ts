import { describe, it, expect, beforeAll, afterAll } from "vitest";
import bcrypt from "bcryptjs";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";
import { encryptSecret, newTotpSecret, stepAt, totpAt } from "../../src/platform/totp.js";
import { generateKeyPair, licenceState, signLicence, verifyFile, type LicencePayload } from "../../src/lib/licence.js";

process.env.JWT_SECRET = loadTestConfig().jwtSecret;
const cfg = loadTestConfig();
const PORT = cfg.apiPort + 13;
const BASE = `http://localhost:${PORT}/api`;
const PW = "Platform-Admin-Pass-1";
const H = { "Content-Type": "application/json", "X-Requested-With": "nexapos", Origin: "http://localhost:5173", "X-Auth-Mode": "bearer" };
const DAY = 86_400_000;
async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const res = await fetch(`${BASE}${path}`, { method, headers: { ...H, ...extra }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
}

const keys = generateKeyPair();
const other = generateKeyPair();
const DEVICE = "A1B2-C3D4-E5F6-0718-ABCD";
const payload = (over: Partial<LicencePayload> = {}, now = Date.now()): LicencePayload => ({
  v: 1, licenceId: "11111111-2222-3333-4444-555555555555", customer: "Mama Njeri Mart", plan: "Local Business", kind: "perpetual", deviceId: DEVICE, modules: ["purchasing"],
  limits: { employees: 10, branches: 1, terminals: 3 }, issuedAt: new Date(now).toISOString(), termEndsAt: null, maintenanceUntil: null,
  validUntil: new Date(now + 30 * DAY).toISOString(), graceDays: 14, ...over,
});

describe("licence files (signing and checking, no server)", () => {
  it("accepts a genuine file, and refuses an edited payload, a swapped signature, another key, and rubbish", () => {
    const f = signLicence(payload(), keys.privateKey);
    expect(verifyFile(f, keys.publicKey)?.customer).toBe("Mama Njeri Mart");
    const edited = Buffer.from(JSON.stringify(payload({ limits: { employees: null, branches: null, terminals: null } }))).toString("base64url");
    expect(verifyFile({ payload: edited, signature: f.signature }, keys.publicKey)).toBeNull();
    const g = signLicence(payload({ customer: "Someone Else" }), keys.privateKey);
    expect(verifyFile({ payload: f.payload, signature: g.signature }, keys.publicKey)).toBeNull();
    expect(verifyFile(f, other.publicKey)).toBeNull(); // signed by a different key: a forged licence
    expect(verifyFile(null, keys.publicKey)).toBeNull();
    expect(verifyFile({ payload: "x", signature: "y" }, keys.publicKey)).toBeNull();
    expect(verifyFile({ payload: f.payload }, keys.publicKey)).toBeNull();
  });

  it("works through its life: valid, check-in due (still works), overdue (read-only), and a term that ends", () => {
    const t0 = Date.now();
    const p = payload({}, t0);
    expect(licenceState(p, DEVICE, new Date(t0 + 10 * DAY))).toMatchObject({ state: "valid", restricted: false, daysLeft: 20 });
    expect(licenceState(p, DEVICE, new Date(t0 + 35 * DAY))).toMatchObject({ state: "check_in_due", restricted: false });
    expect(licenceState(p, DEVICE, new Date(t0 + 45 * DAY))).toMatchObject({ state: "check_in_overdue", restricted: true });
    const term = payload({ kind: "term", termEndsAt: new Date(t0 + 5 * DAY).toISOString() }, t0);
    expect(licenceState(term, DEVICE, new Date(t0 + 4 * DAY)).restricted).toBe(false);
    expect(licenceState(term, DEVICE, new Date(t0 + 6 * DAY))).toMatchObject({ state: "expired", restricted: true });
  });

  it("is bound to one device, and reports whether maintenance is still included", () => {
    const t0 = Date.now();
    expect(licenceState(payload({}, t0), "ZZZZ-ZZZZ-ZZZZ-ZZZZ-0000", new Date(t0))).toMatchObject({ state: "wrong_device", restricted: true });
    expect(licenceState(payload({ maintenanceUntil: new Date(t0 + DAY).toISOString() }, t0), DEVICE, new Date(t0)).maintenanceActive).toBe(true);
    expect(licenceState(payload({ maintenanceUntil: new Date(t0 - DAY).toISOString() }, t0), DEVICE, new Date(t0)).maintenanceActive).toBe(false);
  });
});

describe("issuing, checking in, revoking and re-binding licences", () => {
  let server: RunningServer;
  let admin: Record<string, string>;
  let noKey: RunningServer;
  let issued: { id: string; file: { payload: string; signature: string } };

  beforeAll(async () => {
    await resetData();
    const secret = newTotpSecret();
    await query(`insert into platform_admins(name, email, password_hash, totp_secret_enc) values ('Boss', 'boss@nexa.test', $1, $2)`, [await bcrypt.hash(PW, 4), encryptSecret(secret)]);
    server = startServer(PORT, { LICENSE_SIGNING_KEY: keys.privateKey, LICENCE_CHECKIN_LIMIT: "1000" });
    await waitForHealth(`${BASE}/health`, 30_000, server);
    const login = await call("POST", "/platform/login", { email: "boss@nexa.test", password: PW, code: totpAt(secret, stepAt(Date.now())) });
    expect(login.status, JSON.stringify(login.body)).toBe(200);
    admin = { Authorization: `Bearer ${login.body.data.token}` };
  }, 90_000);
  afterAll(async () => { await server?.stop(); await noKey?.stop(); });

  it("shows the public key (never the private one) and refuses everything without an admin", async () => {
    const s = await call("GET", "/platform/licence-signing", undefined, admin);
    expect(s.body.data).toEqual({ configured: true, publicKey: keys.publicKey });
    expect(JSON.stringify(s.body)).not.toContain(keys.privateKey);
    for (const [m, p] of [["GET", "/platform/licences"], ["POST", "/platform/licences"], ["GET", "/platform/licence-signing"]] as const) expect((await call(m, p, m === "POST" ? {} : undefined)).status).toBe(401);
  });

  it("issues a signed file that the installer can verify, with limits and modules from the plan", async () => {
    const plan = (await call("POST", "/platform/plans", { name: "Local Biz", oneTimePrice: 95000, maxEmployees: 10, maxBranches: 1, modules: ["purchasing", "documents"] }, admin)).body.data;
    expect((await call("POST", "/platform/licences", { customerName: "Mama Njeri Mart", deviceId: "short" }, admin)).status).toBe(400);
    expect((await call("POST", "/platform/licences", { customerName: "X", deviceId: DEVICE, kind: "term" }, admin)).status).toBe(400); // a term needs an end date
    const r = await call("POST", "/platform/licences", { customerName: "Mama Njeri Mart", deviceId: DEVICE, planId: plan.id, maxTerminals: 3, deviceLabel: "Shop counter PC" }, admin);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    issued = { id: r.body.data.licence.id, file: r.body.data.file };
    const p = verifyFile(issued.file, keys.publicKey)!;
    expect(p).toMatchObject({ customer: "Mama Njeri Mart", plan: "Local Biz", deviceId: DEVICE, modules: ["purchasing", "documents"], limits: { employees: 10, branches: 1, terminals: 3 }, kind: "perpetual" });
    expect(licenceState(p, DEVICE).state).toBe("valid");
    expect(licenceState(p, "0000-0000-0000-0000-0000").state).toBe("wrong_device");
  });

  it("is sold by module: the file carries exactly the chosen modules, and changing them keeps it strict", async () => {
    const DEV2 = "AAAA-BBBB-CCCC-DDDD-0002";
    const r = await call("POST", "/platform/licences", { customerName: "Supermart Ltd", deviceId: DEV2, modules: ["supermarket", "expenses"], maxEmployees: 8, maxBranches: 2 }, admin);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const p = verifyFile(r.body.data.file, keys.publicKey)!;
    expect(p).toMatchObject({ customer: "Supermart Ltd", modules: ["supermarket", "expenses"], strictModules: true, limits: { employees: 8, branches: 2, terminals: null } });
    expect(r.body.data.licence).toMatchObject({ modules: ["supermarket", "expenses"], strictModules: true });
    expect((await call("POST", "/platform/licences", { customerName: "Bad", deviceId: "AAAA-BBBB-CCCC-DDDD-0003", modules: ["nope"] }, admin)).status).toBe(400);
    const up = await call("PUT", `/platform/licences/${r.body.data.licence.id}`, { modules: ["supermarket", "expenses", "shifts"] }, admin);
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(verifyFile(up.body.data.file, keys.publicKey)).toMatchObject({ modules: ["supermarket", "expenses", "shifts"], strictModules: true });
    const checkIn = await call("POST", "/licences/check-in", { licenceId: r.body.data.licence.id, deviceId: DEV2 });
    expect(verifyFile(checkIn.body.data.file, keys.publicKey)).toMatchObject({ strictModules: true, modules: ["supermarket", "expenses", "shifts"] });
    // every licence issued from now on is strict, plan-based ones too
    expect(verifyFile(issued.file, keys.publicKey)!.strictModules).toBe(true);
    const list = (await call("GET", "/platform/licences", undefined, admin)).body.data as { id: string; strictModules: boolean }[];
    expect(list.every((l) => l.strictModules)).toBe(true);
    await call("POST", `/platform/licences/${r.body.data.licence.id}/revoke`, { reason: "test cleanup" }, admin);
  });

  it("allows one active licence per device", async () => {
    const r = await call("POST", "/platform/licences", { customerName: "Copycat", deviceId: DEVICE }, admin);
    expect(r.status).toBe(409);
  });

  it("a connected install renews its file; unknown licences and wrong devices get the same answer", async () => {
    const ok = await call("POST", "/licences/check-in", { licenceId: issued.id, deviceId: DEVICE });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data.status).toBe("active");
    const renewed = verifyFile(ok.body.data.file, keys.publicKey)!;
    expect(new Date(renewed.validUntil).getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
    const unknown = await call("POST", "/licences/check-in", { licenceId: "99999999-2222-3333-4444-555555555555", deviceId: DEVICE });
    const wrong = await call("POST", "/licences/check-in", { licenceId: issued.id, deviceId: "ZZZZ-ZZZZ-ZZZZ-ZZZZ-0000" });
    const junk = await call("POST", "/licences/check-in", { licenceId: "nope", deviceId: 5 });
    expect([unknown.status, wrong.status, junk.status]).toEqual([404, 404, 404]);
    expect(unknown.body.message).toBe(wrong.body.message);
    const d = (await call("GET", `/platform/licences/${issued.id}`, undefined, admin)).body.data;
    expect(d.checkInCount).toBe(1);
    expect(d.events.map((e: any) => e.event)).toEqual(expect.arrayContaining(["issued", "checked_in", "check_in_refused"]));
  });

  it("changing the terms gives a new signed file; the old file still carries the old terms", async () => {
    const r = await call("PUT", `/platform/licences/${issued.id}`, { maxTerminals: 5, maintenanceUntil: new Date(Date.now() + 365 * DAY).toISOString() }, admin);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const p = verifyFile(r.body.data.file, keys.publicKey)!;
    expect(p.limits.terminals).toBe(5);
    expect(licenceState(p, DEVICE).maintenanceActive).toBe(true);
    expect(verifyFile(issued.file, keys.publicKey)!.limits.terminals).toBe(3);
    expect((await call("PUT", `/platform/licences/${issued.id}`, {}, admin)).status).toBe(400);
    expect((await call("PUT", `/platform/licences/${issued.id}`, { termEndsAt: new Date().toISOString() }, admin)).status).toBe(400); // perpetual has no end date
  });

  it("re-binds to a new computer: the old device stops checking in, the new one works", async () => {
    const NEW = "NEW0-DEV1-CE00-1234-WXYZ";
    expect((await call("POST", `/platform/licences/${issued.id}/rebind`, { deviceId: NEW }, admin)).status).toBe(400); // a reason is required
    const r = await call("POST", `/platform/licences/${issued.id}/rebind`, { deviceId: NEW, reason: "Counter PC was replaced" }, admin);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(verifyFile(r.body.data.file, keys.publicKey)!.deviceId).toBe(NEW);
    expect((await call("POST", "/licences/check-in", { licenceId: issued.id, deviceId: DEVICE })).status).toBe(404);
    expect((await call("POST", "/licences/check-in", { licenceId: issued.id, deviceId: NEW })).status).toBe(200);
    // the old device code is free again for a different licence
    expect((await call("POST", "/platform/licences", { customerName: "Next Customer", deviceId: DEVICE }, admin)).status).toBe(201);
    issued.file = r.body.data.file;
  });

  it("revoking needs a reason, tells a connected install, and stops new files", async () => {
    const NEW = "NEW0-DEV1-CE00-1234-WXYZ";
    expect((await call("POST", `/platform/licences/${issued.id}/revoke`, {}, admin)).status).toBe(400);
    expect((await call("POST", `/platform/licences/${issued.id}/revoke`, { reason: "Chargeback on the licence fee" }, admin)).body.data.status).toBe("revoked");
    const ci = await call("POST", "/licences/check-in", { licenceId: issued.id, deviceId: NEW });
    expect(ci.body.data).toMatchObject({ status: "revoked" });
    expect(ci.body.data.file).toBeUndefined();
    expect((await call("GET", `/platform/licences/${issued.id}/file`, undefined, admin)).status).toBe(409);
    expect((await call("POST", `/platform/licences/${issued.id}/revoke`, { reason: "again" }, admin)).status).toBe(409);
    expect((await call("PUT", `/platform/licences/${issued.id}`, { maxTerminals: 9 }, admin)).status).toBe(409);
    const audit = JSON.stringify((await call("GET", "/platform/audit", undefined, admin)).body.data);
    expect(audit).toContain("licence.issue");
    expect(audit).toContain("licence.revoke");
  });

  it("without a signing key, nothing can be issued and the screen says so", async () => {
    noKey = startServer(PORT + 1, {});
    await waitForHealth(`http://localhost:${PORT + 1}/api/health`, 30_000, noKey);
    const secret = (await query<{ totp_secret_enc: string }>(`select totp_secret_enc from platform_admins limit 1`))[0]!;
    expect(secret).toBeTruthy();
    // a fresh login is not needed: the token is valid on any server with the same JWT secret
    const via = async (m: string, p: string, b?: unknown) => { const res = await fetch(`http://localhost:${PORT + 1}/api${p}`, { method: m, headers: { ...H, ...admin }, ...(b !== undefined && { body: JSON.stringify(b) }) }); return { status: res.status, body: (await res.json()) as any }; };
    expect((await via("GET", "/platform/licence-signing")).body.data).toEqual({ configured: false, publicKey: null });
    const r = await via("POST", "/platform/licences", { customerName: "No Key", deviceId: "FFFF-FFFF-FFFF-FFFF-0001" });
    expect(r.status).toBe(409);
    expect(await query(`select 1 from platform_licences where customer_name = 'No Key'`)).toHaveLength(0);
  });
});
