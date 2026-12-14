import { describe, it, expect, beforeAll } from "vitest";
import { query, resetData } from "../support/db.js";
import { post } from "../support/http.js";
import { addEmployee, registerTenant, type Tenant } from "../support/seed.js";

type Reply = { title: string; answer: string; suggestions: string[]; source: string; rows?: unknown[] };
const chat = async (t: Tenant, message: unknown, extra: Record<string, unknown> = {}) => post("/assistant/chat", t, { message, ...extra });

describe("the help assistant inside the app", () => {
  let owner: Tenant, cashier: Tenant;

  beforeAll(async () => {
    await resetData();
    delete process.env.GEMINI_API_KEY; delete process.env.ANTHROPIC_API_KEY;
    owner = await registerTenant("Help Shop");
    await query(`update businesses set modules = $2::text[] where id = $1`, [owner.businessId, ["tables", "expenses", "shifts"]]);
    cashier = await addEmployee(owner, "Cashier");
  }, 60_000);

  it("explains a procedure in numbered steps, with no AI key at all", async () => {
    const r = await chat(owner, "How do I close the day?");
    expect(r.status).toBe(200);
    const d = r.body.data as Reply;
    expect(d.source).toBe("guide");
    expect(d.title).toBe("Close the day with a Z report");
    expect(d.answer).toMatch(/^1\. /);
    expect(d.answer).toContain("Close day (Z report)");
    expect(d.suggestions.length).toBeGreaterThan(0);
  });

  it("finds the right topic from different wording", async () => {
    expect(((await chat(owner, "how can I put a customer's order on a table and send it to the kitchen")).body.data as Reply).title).toBe("Take an order at a table and bill it");
    expect(((await chat(owner, "where do I record money I spent on rent")).body.data as Reply).title).toBe("Record an expense");
    expect(((await chat(owner, "someone wants their food wrapped to take away")).body.data as Reply).title).toBe("Takeaway and packed food");
  });

  it("only teaches the features this business has", async () => {
    const r = (await chat(owner, "how do I sell tots from a bottle")).body.data as Reply;
    expect(r.title).not.toBe("Sell tots from a bottle");
    const withLiquor = await registerTenant("Bar");
    await query(`update businesses set modules = $2::text[] where id = $1`, [withLiquor.businessId, ["liquor"]]);
    expect(((await chat(withLiquor, "how do I sell tots from a bottle")).body.data as Reply).title).toBe("Sell tots from a bottle");
  });

  it("says plainly when it has no guide for something", async () => {
    const r = (await chat(owner, "how do I launch a rocket to the moon")).body.data as Reply;
    expect(r.title).toBe("I could not find that");
    expect(r.answer).toContain("I don't have a guide for that yet");
  });

  it("the owner still gets numbers for a plain question about the shop", async () => {
    const r = (await chat(owner, "how much did I sell today")).body.data as Reply;
    expect(r.source).toBe("data");
    expect(r.title).toMatch(/Sales/);
  });

  it("a cashier can ask how to do things but is never shown the shop's numbers", async () => {
    const how = (await chat(cashier, "how do I make a sale")).body.data as Reply;
    expect(how.source).toBe("guide");
    expect(how.title).toBe("Make a sale at the till");
    const nums = (await chat(cashier, "how much did I sell today")).body.data as Reply;
    expect(nums.source).toBe("guide");
    expect(nums.rows).toBeUndefined();
  });

  it("rejects an empty or over-long question, and needs a sign-in", async () => {
    expect((await chat(owner, "   ")).status).toBe(400);
    expect((await chat(owner, "x".repeat(301))).status).toBe(400);
    expect((await post("/assistant/chat", undefined, { message: "hello" })).status).toBe(401);
  });

  it("can start a fresh conversation", async () => {
    const r = await chat(owner, "", { reset: true });
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ reset: true });
  });
});
