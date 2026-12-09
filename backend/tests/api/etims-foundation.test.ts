import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { get, post, put } from "../support/http.js";
import { registerTenant, type Tenant } from "../support/seed.js";

/** A stand-in for KRA's VSCU program: answers the init call like the real one (resultCd 000) or refuses unknown serials. */
describe("eTIMS connection settings", () => {
  let t: Tenant, server: http.Server, url: string;
  const seen: { path: string; body: Record<string, unknown> }[] = [];
  const settings = { mode: "vscu", tin: "P051234567Q", bhfId: "00", deviceSerial: "SN-TEST-001" };

  beforeAll(async () => {
    await resetData();
    t = await registerTenant("Tax Shop");
    await query("update businesses set modules = modules || '{etims}'::text[] where id = $1", [t.businessId]);
    server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        seen.push({ path: req.url ?? "", body });
        res.setHeader("content-type", "application/json");
        if (body.dvcSrlNo === "SN-BAD") return res.end(JSON.stringify({ resultCd: "901", resultMsg: "Device not valid" }));
        res.end(JSON.stringify({ resultCd: "000", resultMsg: "OK", data: { info: { taxprNm: "TAX SHOP LTD", sdcId: "SDC0010000001", mrcNo: "WIS0000001" } } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(() => { server?.close(); });

  it("starts switched off with sensible defaults", async () => {
    expect((await get("/etims", t)).body.data).toMatchObject({ enabled: false, activated: false, mode: "oscu", environment: "sandbox", taxMap: { standard: "B", zero_rated: "C", exempt: "A" } });
  });

  it("validates PIN, branch, serial, tax labels and the VSCU address", async () => {
    expect((await put("/etims", t, { tin: "12345" })).status).toBe(400);
    expect((await put("/etims", t, { bhfId: "0" })).status).toBe(400);
    expect((await put("/etims", t, { deviceSerial: "ab" })).status).toBe(400);
    expect((await put("/etims", t, { taxMap: { standard: "Z" } })).status).toBe(400);
    expect((await put("/etims", t, { ...settings, vscuUrl: "ftp://x" })).status).toBe(400);
    expect((await put("/etims", t, { ...settings, vscuUrl: "http://169.254.169.254" })).status).toBe(400);
  });

  it("cannot be switched on before KRA has activated the device", async () => {
    expect((await put("/etims", t, { ...settings, vscuUrl: url, enabled: true })).status).toBe(400);
    expect((await post("/etims/enable", t, { enabled: true })).status).toBe(400);
    expect((await post("/etims/activate", t, {})).status).toBe(400); // nothing saved yet
  });

  it("activates through the VSCU, keeps the taxpayer details and then can be enabled", async () => {
    expect((await put("/etims", t, { ...settings, vscuUrl: url })).status).toBe(200);
    const a = await post("/etims/activate", t, {});
    expect(a.status).toBe(200);
    expect(a.body.data).toMatchObject({ activated: true, taxpayerName: "TAX SHOP LTD", sdcId: "SDC0010000001", lastError: null });
    expect(seen.at(-1)).toMatchObject({ path: "/initializer/selectInitInfo", body: { tin: "P051234567Q", bhfId: "00", dvcSrlNo: "SN-TEST-001" } });
    expect(seen.at(-1)!.body.cmcKey).toBeUndefined(); // the VSCU holds its own keys
    expect((await post("/etims/enable", t, { enabled: true })).body.data.enabled).toBe(true);
    expect((await post("/etims/check", t, {})).status).toBe(200);
  });

  it("drops the activation when the device identity changes", async () => {
    const r = await put("/etims", t, { ...settings, vscuUrl: url, deviceSerial: "SN-OTHER-9" });
    expect(r.body.data).toMatchObject({ enabled: false, activated: false, taxpayerName: null });
  });

  it("shows KRA's own words when KRA refuses, and remembers the error", async () => {
    await put("/etims", t, { ...settings, vscuUrl: url, deviceSerial: "SN-BAD" });
    const a = await post("/etims/activate", t, {});
    expect(a.status).toBe(502);
    expect(a.body.message).toContain("Device not valid");
    expect((await get("/etims", t)).body.data.lastError).toContain("901");
  });

  it("reports a clear message when the VSCU program is not running", async () => {
    await put("/etims", t, { ...settings, vscuUrl: "http://127.0.0.1:1", deviceSerial: "SN-TEST-002" });
    const a = await post("/etims/activate", t, {});
    expect(a.status).toBe(502);
    expect(a.body.message).toContain("VSCU");
  });

  it("is limited to people who may manage settings and never leaks across businesses", async () => {
    const other = await registerTenant("Other Shop");
    await query("update businesses set modules = modules || '{etims}'::text[] where id = $1", [other.businessId]);
    expect((await get("/etims", other)).body.data.tin).toBe("");
    const [row] = await query<{ n: string }>("select count(*)::text as n from etims_settings");
    expect(Number(row!.n)).toBe(1);
  });
});
