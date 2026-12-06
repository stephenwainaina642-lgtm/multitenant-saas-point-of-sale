import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import crypto from "node:crypto";
import { query, resetData } from "../support/db.js";
import { loadTestConfig } from "../support/env.js";
import { startServer, waitForHealth, type RunningServer } from "../support/server.js";
import { addEmployee, registerTenant, type Tenant } from "../support/seed.js";
import { statutory } from "../../src/payroll/statutory.js";

const cfg = loadTestConfig();
const KEY = crypto.randomBytes(32).toString("base64");
const PORT = cfg.apiPort + 30;
const FAKE = cfg.apiPort + 31;
const BASE = `http://localhost:${PORT}/api`;
const GOOD_KEY = "B2cConsumerKey12345";
const GOOD_SECRET = "B2cConsumerSecret-6789";
const PIN = "135790";

// ---- a fake Safaricom for B2C ----
const sent: any[] = [];
let fake: http.Server;
function startFake() {
  fake = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const send = (code: number, o: object) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      const body = raw ? JSON.parse(raw) : {};
      if (req.url?.startsWith("/oauth/v1/generate")) {
        const [k, s] = Buffer.from((req.headers.authorization ?? "").replace("Basic ", ""), "base64").toString().split(":");
        return k === GOOD_KEY && s === GOOD_SECRET ? send(200, { access_token: "tok", expires_in: "3599" }) : send(400, {});
      }
      if (req.url === "/mpesa/b2c/v3/paymentrequest") {
        if (body.PartyB === "254711000003") return req.socket.destroy(); // lost after sending
        if (body.PartyB === "254711000002") return send(400, { errorMessage: "Invalid PartyB" });
        sent.push(body);
        return send(200, { ConversationID: `AG_${sent.length}`, OriginatorConversationID: body.OriginatorConversationID, ResponseCode: "0", ResponseDescription: "Accept the service request successfully." });
      }
      send(404, {});
    });
  });
  return new Promise<void>((r) => fake.listen(FAKE, r));
}

async function call(method: string, path: string, t: Tenant | null, body?: unknown) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "X-Auth-Mode": "bearer" };
  if (t) { headers.Authorization = `Bearer ${t.token}`; headers["X-Business-ID"] = t.businessPublicId; }
  const res = await fetch(`${BASE}${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
}
const resultBody = (orig: string, code: number, receipt = "SGL1ABC23") => ({
  Result: { ResultType: 0, ResultCode: code, ResultDesc: code === 0 ? "The service request is processed successfully." : "The balance is insufficient", OriginatorConversationID: orig, ConversationID: "AG_x", TransactionID: receipt,
    ...(code === 0 && { ResultParameters: { ResultParameter: [{ Key: "TransactionAmount", Value: 1 }, { Key: "TransactionReceipt", Value: receipt }] } }) },
});

describe("statutory deductions", () => {
  it("matches the published worked example for KSh 100,000", () => {
    const s = statutory(100_000);
    expect(s.nssf).toBe(6000);
    expect(s.shif).toBe(2750);
    expect(s.housingLevy).toBe(1500);
    expect(s.taxable).toBe(89750);
    expect(s.paye).toBe(19308.35);
  });
  it("caps NSSF, floors SHIF, and never goes negative", () => {
    expect(statutory(500_000).nssf).toBe(6480);
    expect(statutory(5_000).shif).toBe(300);
    expect(statutory(20_000).paye).toBe(0); // relief wipes out a small tax
    expect(statutory(0).total).toBe(0);
  });
});

describe("Payroll and M-PESA salary payouts", () => {
  let server: RunningServer;
  let owner: Tenant, other: Tenant, manager: Tenant;
  let runId = "";
  let items: any[] = [];
  const run = async () => (await call("GET", `/payroll/runs/${runId}`, owner)).body.data;

  beforeAll(async () => {
    await resetData();
    await startFake();
    server = startServer(PORT, { INTEGRATIONS_TEST_PROVIDER_BASE_URL: `http://localhost:${FAKE}`, INTEGRATIONS_ENCRYPTION_KEY: KEY, PUBLIC_API_URL: `https://pay.example.test` });
    await waitForHealth(`http://localhost:${PORT}/api/health`, 40_000, server);
    owner = await registerTenant("Payroll Hotel");
    other = await registerTenant("Other Hotel");
    manager = await addEmployee(owner, "Manager");
  }, 120_000);
  afterAll(async () => { await server?.stop(); await new Promise((r) => fake?.close(r)); });

  it("is refused without the module, and for everyone but the owner", async () => {
    expect((await call("GET", "/payroll/employees", owner)).status).toBe(403);
    await query(`update businesses set modules = array_append(modules, 'payroll') where id in ($1, $2)`, [owner.businessId, other.businessId]);
    expect((await call("GET", "/payroll/employees", owner)).status).toBe(200);
    expect((await call("GET", "/payroll/employees", manager)).status).toBe(403);
    expect((await call("GET", "/payroll/employees", null)).status).toBe(401);
  });

  it("keeps employees per business and validates them", async () => {
    expect((await call("POST", "/payroll/employees", owner, { name: "", monthlySalary: 100 })).status).toBe(400);
    expect((await call("POST", "/payroll/employees", owner, { name: "X", monthlySalary: 100, phone: "123" })).status).toBe(400);
    for (const [name, salary, phone] of [["Amina", 100000, "0712345678"], ["Brian", 40000, "+254 722 000 111"], ["Cate", 30000, "0711000002"], ["Dan", 25000, "0711000003"], ["Eve", 20000, ""]] as const) {
      const r = await call("POST", "/payroll/employees", owner, { name, monthlySalary: salary, phone });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    const mine = (await call("GET", "/payroll/employees", owner)).body.data;
    expect(mine).toHaveLength(5);
    expect(mine.find((e: any) => e.name === "Brian").phone).toBe("254722000111");
    expect((await call("GET", "/payroll/employees", other)).body.data).toHaveLength(0);
    const other1 = (await call("PUT", `/payroll/employees/${mine[0].id}`, other, { name: "Hack" }));
    expect(other1.status).toBe(404);
  });

  it("builds a draft with deductions, lets lines be edited, one live payroll per month", async () => {
    expect((await call("POST", "/payroll/runs", owner, { period: "2027-13" })).status).toBe(400);
    const r = await call("POST", "/payroll/runs", owner, { period: "2027-01" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    runId = r.body.data.id;
    expect((await call("POST", "/payroll/runs", owner, { period: "2027-01" })).status).toBe(409);
    const d = await run();
    expect(d.status).toBe("draft");
    items = d.items;
    const amina = items.find((i: any) => i.name === "Amina");
    expect(amina.paye).toBe(19308.35);
    expect(amina.net).toBe(Math.round(100000 - 6000 - 2750 - 1500 - 19308.35));
    const e = await call("PUT", `/payroll/runs/${runId}/items/${amina.id}`, owner, { advances: 5000 });
    expect(e.status).toBe(200);
    expect((await run()).items.find((i: any) => i.name === "Amina").net).toBe(amina.net - 5000);
    expect((await call("PUT", `/payroll/runs/${runId}/items/${amina.id}`, owner, { advances: 999999 })).status).toBe(400);
    expect((await call("GET", `/payroll/runs/${runId}`, other)).status).toBe(404);
  });

  it("will not pay or approve without a PIN, and locks after five wrong tries", async () => {
    expect((await call("POST", `/payroll/runs/${runId}/approve`, owner, { pin: PIN })).status).toBe(409); // no PIN set yet
    expect((await call("PUT", "/payroll/pin", owner, { pin: "12" })).status).toBe(400);
    expect((await call("PUT", "/payroll/pin", owner, { pin: PIN })).status).toBe(200);
    expect((await call("PUT", "/payroll/pin", owner, { pin: "999999" })).status).toBe(403); // changing needs the current one
    for (let i = 0; i < 4; i++) expect((await call("POST", `/payroll/runs/${runId}/approve`, owner, { pin: "000000" })).status).toBe(403); // the wrong change above was the first of five
    expect((await call("POST", `/payroll/runs/${runId}/approve`, owner, { pin: PIN })).status).toBe(429); // locked even for the right PIN
    await query(`update payroll_settings set pin_locked_until = null where business_id = $1`, [owner.businessId]);
  });

  it("approves with the PIN and refuses paying while payouts are off", async () => {
    expect((await call("POST", `/payroll/runs/${runId}/approve`, owner, { pin: PIN })).status).toBe(200);
    expect((await call("PUT", `/payroll/runs/${runId}/items/${items[0].id}`, owner, { advances: 1 })).status).toBe(409);
    const p = await call("POST", `/payroll/runs/${runId}/pay`, owner, { pin: PIN });
    expect(p.status).toBe(409);
    expect(p.body.message).toMatch(/switched off/i);
    expect(sent).toHaveLength(0);
  });

  it("stores credentials encrypted, tests them, and needs the PIN to change settings", async () => {
    const bad = await call("PUT", "/payroll/settings", owner, { shortcode: "600000", initiator: "salary.api", consumerKey: GOOD_KEY, consumerSecret: GOOD_SECRET, securityCredential: "ENCRYPTED==", dailyLimit: 200000, perPaymentLimit: 150000 });
    expect(bad.status).toBe(403); // no PIN
    const ok = await call("PUT", "/payroll/settings", owner, { pin: PIN, environment: "sandbox", shortcode: "600000", initiator: "salary.api", consumerKey: GOOD_KEY, consumerSecret: GOOD_SECRET, securityCredential: "ENCRYPTED==", dailyLimit: 200000, perPaymentLimit: 150000 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const [row] = await query<{ secrets: string }>(`select secrets::text from payroll_settings where business_id = $1`, [owner.businessId]);
    expect(row!.secrets).not.toContain(GOOD_SECRET);
    expect(row!.secrets).not.toContain("ENCRYPTED==");
    const s = (await call("GET", "/payroll/settings", owner)).body.data;
    expect(s.hasConsumerSecret).toBe(true);
    expect(JSON.stringify(s)).not.toContain(GOOD_SECRET);
    expect(s.enabled).toBe(false); // changed credentials are never live until switched on on purpose
    expect(s.resultUrl).toMatch(/^https:\/\/pay\.example\.test\/api\/payroll\/callbacks\/b2c\/result\/[0-9a-f]{48}$/);
    expect((await call("POST", "/payroll/settings/test", owner)).status).toBe(200);
    expect((await call("PUT", "/payroll/settings", owner, { pin: PIN, perPaymentLimit: 500000 })).status).toBe(400); // above daily limit
    expect((await call("PUT", "/payroll/settings", owner, { pin: PIN, enabled: true })).status).toBe(200);
  });

  it("pays salaries once each, skips what it must, and never double-sends", async () => {
    const p = await call("POST", `/payroll/runs/${runId}/pay`, owner, { pin: PIN });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.data.sent).toBe(2);                       // Amina and Brian
    expect(p.body.data.skipped.map((s: any) => s.name)).toEqual(["Eve"]); // no phone
    expect(p.body.data.failed.map((s: any) => s.name).sort()).toEqual(["Cate", "Dan"]);
    const b = sent.find((x) => x.PartyB === "254712345678");
    expect(b.Amount).toBe(items.find((i: any) => i.name === "Amina").net - 5000);
    expect(b.PartyA).toBe("600000");
    expect(b.CommandID).toBe("SalaryPayment");
    expect(b.ResultURL).toMatch(/\/api\/payroll\/callbacks\/b2c\/result\//);
    const d = await run();
    const st = (n: string) => d.items.find((i: any) => i.name === n);
    expect(st("Amina").payStatus).toBe("processing");
    expect(st("Cate").payStatus).toBe("failed");
    expect(st("Dan").payStatus).toBe("unknown");

    const before = sent.length;
    const again = await call("POST", `/payroll/runs/${runId}/pay`, owner, { pin: PIN });
    expect(again.body.data.sent).toBe(0);   // processing and unknown lines are never re-sent
    expect(sent.length).toBe(before + 0);
  });

  it("settles a payout from Safaricom's callback, only once, and only for lines awaiting a result", async () => {
    const [it] = await query<{ originator_id: string }>(`select originator_id from payroll_items where employee_name = 'Amina'`);
    const [tok] = await query<{ callback_token: string }>(`select callback_token from payroll_settings where business_id = $1`, [owner.businessId]);
    const url = `${BASE}/payroll/callbacks/b2c/result/${tok!.callback_token}`;
    const post = (u: string, b: object) => fetch(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    expect((await post(`${BASE}/payroll/callbacks/b2c/result/${"a".repeat(48)}`, resultBody(it!.originator_id, 0))).status).toBe(200);
    expect((await run()).items.find((i: any) => i.name === "Amina").payStatus).toBe("processing"); // wrong token changes nothing
    expect((await post(url, resultBody(it!.originator_id, 0, "SGL9XYZ99"))).status).toBe(200);
    let amina = (await run()).items.find((i: any) => i.name === "Amina");
    expect(amina.payStatus).toBe("paid");
    expect(amina.receipt).toBe("SGL9XYZ99");
    await post(url, resultBody(it!.originator_id, 2001)); // a late contradicting result cannot undo a paid line
    amina = (await run()).items.find((i: any) => i.name === "Amina");
    expect(amina.payStatus).toBe("paid");

    const [bi] = await query<{ originator_id: string }>(`select originator_id from payroll_items where employee_name = 'Brian'`);
    await post(url, resultBody(bi!.originator_id, 2001));
    const brian = (await run()).items.find((i: any) => i.name === "Brian");
    expect(brian.payStatus).toBe("failed");
    expect(brian.failureReason).toMatch(/insufficient/i);
  });

  it("retries only confirmed failures, and an unclear line needs the owner's own decision with the PIN", async () => {
    const before = sent.length;
    const r = await call("POST", `/payroll/runs/${runId}/pay`, owner, { pin: PIN });
    expect(r.body.data.sent).toBe(1);        // Brian (failed) again; Cate fails again at Safaricom; Dan stays unknown
    expect(sent.length).toBe(before + 1);
    const d = await run();
    const dan = d.items.find((i: any) => i.name === "Dan");
    expect(dan.payStatus).toBe("unknown");
    expect((await call("POST", `/payroll/runs/${runId}/items/${dan.id}/mark`, owner, { paid: true, pin: "111111" })).status).toBe(403);
    expect((await call("POST", `/payroll/runs/${runId}/items/${dan.id}/mark`, owner, { paid: true, pin: PIN, receipt: "CASH-1" })).status).toBe(200);
    expect((await run()).items.find((i: any) => i.name === "Dan").payStatus).toBe("paid");
    expect((await call("POST", `/payroll/runs/${runId}`.concat("/cancel"), owner)).status).toBe(409); // money has moved
  });

  it("enforces the per-payment and daily limits", async () => {
    await call("PUT", "/payroll/settings", owner, { pin: PIN, dailyLimit: 100000, perPaymentLimit: 10 });
    const r = await call("POST", "/payroll/runs", owner, { period: "2027-02" });
    const id2 = r.body.data.id;
    expect((await call("POST", `/payroll/runs/${id2}/approve`, owner, { pin: PIN })).status).toBe(200);
    await call("PUT", "/payroll/settings", owner, { pin: PIN, enabled: true });
    const before = sent.length;
    const p = await call("POST", `/payroll/runs/${id2}/pay`, owner, { pin: PIN });
    expect(p.body.data.sent).toBe(0);
    expect(p.body.data.skipped.some((s: any) => /per-payment limit/.test(s.reason))).toBe(true);
    expect(sent.length).toBe(before);
    // daily: allow big payments but a small day total
    await call("PUT", "/payroll/settings", owner, { pin: PIN, perPaymentLimit: 100000, dailyLimit: 100000 });
    const q = await call("POST", `/payroll/runs/${id2}/pay`, owner, { pin: PIN });
    expect(q.body.data.skipped.some((s: any) => /today's limit/.test(s.reason))).toBe(true);
  });

  it("writes an audit trail and cancels an untouched payroll", async () => {
    const logs = await query<{ action: string }>(`select action from audit_logs where business_id = $1 and entity = 'payroll'`, [owner.businessId]);
    const actions = logs.map((l) => l.action);
    for (const a of ["payroll.run.create", "payroll.run.approve", "payroll.run.pay", "payroll.settings", "payroll.item.mark_paid"]) expect(actions, a).toContain(a);
    const r = await call("POST", "/payroll/runs", owner, { period: "2027-03" });
    expect((await call("POST", `/payroll/runs/${r.body.data.id}/cancel`, owner)).status).toBe(200);
    expect((await call("POST", "/payroll/runs", owner, { period: "2027-03" })).status).toBe(201); // a cancelled month can be redone
  });
});
