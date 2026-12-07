import { describe, it, expect, beforeAll } from "vitest";
import { resetData } from "../support/db.js";
import { api, post } from "../support/http.js";
import { registerTenant, type Tenant } from "../support/seed.js";
import { stepAt, totpAt } from "../../src/platform/totp.js";

describe("two-factor sign-in", () => {
  let t: Tenant, secret = "", codes: string[] = [];
  const login = (code?: string) => post("/auth/login", undefined, { email: t.email, password: t.password, ...(code && { code }) });
  const sess = () => ({ token: t.token });
  const now = (offset = 0) => totpAt(secret, stepAt(Date.now()) + offset);

  beforeAll(async () => { await resetData(); t = await registerTenant("Two Factor Shop"); }, 60_000);

  it("is off by default, and sign-in works with the password alone", async () => {
    expect((await api("GET", "/auth/2fa", { session: sess() })).body.data).toEqual({ enabled: false, recoveryLeft: 0 });
    expect((await login()).status).toBe(200);
  });

  it("setup needs the password; a wrong first code does not switch it on", async () => {
    expect((await post("/auth/2fa/setup", sess(), { password: "wrong-password" })).status).toBe(400);
    const r = await post("/auth/2fa/setup", sess(), { password: t.password });
    expect(r.status).toBe(200);
    secret = r.body.data.secret;
    expect(r.body.data.uri).toContain("otpauth://totp/nexaPOS:");
    expect((await post("/auth/2fa/enable", sess(), { code: "000000" })).status).toBe(400);
    expect((await login()).body.data.token).toBeTruthy(); // still not enforced
  });

  it("a right code switches it on and returns recovery codes once", async () => {
    const r = await post("/auth/2fa/enable", sess(), { code: now() });
    expect(r.status).toBe(200);
    codes = r.body.data.recoveryCodes;
    expect(codes).toHaveLength(10);
    expect((await api("GET", "/auth/2fa", { session: sess() })).body.data).toEqual({ enabled: true, recoveryLeft: 10 });
  });

  it("the password alone no longer signs in; no session is issued", async () => {
    const r = await login();
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ twoFactorRequired: true });
    expect(r.body.data.token).toBeUndefined();
  });

  it("a wrong code is refused; the right code works once, and a replay is refused", async () => {
    expect((await login("123456")).status).toBe(401);
    const good = now(1); // the next 30 s step, accepted as clock drift, and later than the one used to enable
    const ok = await login(good);
    expect(ok.status).toBe(200);
    expect(ok.body.data.token).toBeTruthy();
    expect((await login(good)).status).toBe(401);
  });

  it("a recovery code works once", async () => {
    const r = await login(codes[0]!.toLowerCase());
    expect(r.status).toBe(200);
    expect(r.body.data.token).toBeTruthy();
    expect((await login(codes[0]!)).status).toBe(401);
    expect((await api("GET", "/auth/2fa", { session: sess() })).body.data.recoveryLeft).toBe(9);
  });

  it("turning it off needs the password and a code", async () => {
    expect((await post("/auth/2fa/disable", sess(), { password: t.password, code: "111111" })).status).toBe(401);
    expect((await post("/auth/2fa/disable", sess(), { password: "nope", code: codes[1] })).status).toBe(400);
    expect((await post("/auth/2fa/disable", sess(), { password: t.password, code: codes[1] })).status).toBe(200);
    expect((await login()).body.data.token).toBeTruthy();
  });
});
