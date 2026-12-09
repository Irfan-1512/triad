// test/triad.test.mjs
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import handler from "../netlify/functions/agent.mjs";
import { check, vWork, vAdv } from "../checks.mjs";

process.env.GROQ_API_KEY = "test-key";
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; process.env.GROQ_API_KEY = "test-key"; });

const post = (body, raw) => handler(new Request("http://x/api/agent", { method: "POST", body: raw ?? JSON.stringify(body) }));
const reply = c => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: c } }] }) });
const mock = (...r) => { let n = 0; globalThis.fetch = async () => { const x = r[Math.min(n++, r.length - 1)]; if (x instanceof Error) throw x; return x; }; return () => n; };
const ok = { agent: "mastermind", input: "x" };

/* ---- agent.mjs ---- */
test("rejects GET with 405", async () => {
  assert.equal((await handler(new Request("http://x", { method: "GET" }))).status, 405);
});
test("rejects a body that is not JSON", async () => {
  assert.equal((await post(null, "{nope")).status, 400);
});
test("allows only the three agents", async () => {
  for (const a of ["admin", "constructor", "__proto__", 42, undefined])
    assert.equal((await post({ agent: a, input: "x" })).status, 400);
});
test("rejects missing, empty and oversized input", async () => {
  assert.equal((await post({ agent: "advocate" })).status, 400);
  assert.equal((await post({ agent: "advocate", input: "" })).status, 400);
  assert.equal((await post({ agent: "advocate", input: "a".repeat(8001) })).status, 400);
});
test("accepts input of exactly 8000 characters", async () => {
  mock(reply('{"ok":1}'));
  assert.equal((await post({ agent: "advocate", input: "a".repeat(8000) })).status, 200);
});
test("missing API key gives a clear 500", async () => {
  delete process.env.GROQ_API_KEY;
  const r = await post(ok);
  assert.equal(r.status, 500);
  assert.match((await r.json()).error, /GROQ_API_KEY/);
});
test("returns parsed data and never leaks the key", async () => {
  mock(reply('{"a":1}'));
  const t = await (await post(ok)).text();
  assert.deepEqual(JSON.parse(t), { data: { a: 1 } });
  assert.ok(!t.includes("test-key"));
});
test("parses JSON wrapped in markdown fences", async () => {
  mock(reply('```json\n{"a":2}\n```'));
  assert.deepEqual((await (await post(ok)).json()).data, { a: 2 });
});
test("retries once when the first reply is invalid JSON", async () => {
  const n = mock(reply("nope"), reply('{"a":3}'));
  const r = await post(ok);
  assert.equal(r.status, 200); assert.equal(n(), 2);
});
test("returns 502 after two invalid replies", async () => {
  const n = mock(reply("nope"), reply("still nope"));
  const r = await post(ok);
  assert.equal(r.status, 502); assert.equal(n(), 2);
  assert.match((await r.json()).error, /invalid JSON/);
});
test("Groq 429 gives a busy message", async () => {
  mock({ ok: false, status: 429 });
  const r = await post(ok);
  assert.equal(r.status, 429); assert.match((await r.json()).error, /busy/);
});
test("Groq 500 becomes 502", async () => {
  mock({ ok: false, status: 500 });
  assert.equal((await post(ok)).status, 502);
});
test("timeout becomes 504", async () => {
  mock(Object.assign(new Error("aborted"), { name: "AbortError" }));
  const r = await post(ok);
  assert.equal(r.status, 504); assert.match((await r.json()).error, /20 seconds/);
});
test("network failure becomes 502", async () => {
  mock(new TypeError("fetch failed"));
  assert.equal((await post(ok)).status, 502);
});

/* ---- check functions ---- */
const inp = { budgetINR: 100000, daysUntilEvent: 20, guests: 50 };
const good = () => ({
  budget: { total: 100000, contingency: 10000, items: [
    { category: "Food", amount: 60000, percent: 60, note: "" },
    { category: "Venue", amount: 30000, percent: 30, note: "" },
    { category: "Contingency", amount: 10000, percent: 10, note: "" }] },
  schedule: [
    { time: "16:00", title: "Setup", duration_min: 60, owner: "Host" },
    { time: "17:00", title: "Party", duration_min: 120, owner: "Host" }],
  checklist: [{ task: "Book venue", days_before: 15, priority: "High" }]
});
const has = (F, s, re) => F.some(f => f.section === s && re.test(f.problem));

test("a correct plan has no findings", () => assert.deepEqual(check(good(), inp), []));
test("flags budget items that do not sum to the total", () => {
  const p = good(); p.budget.items[0].amount += 500;
  assert.ok(has(check(p, inp), "budget", /Items sum/));
});
test("flags a total that differs from the budget", () => {
  const p = good(); p.budget.total = 90000;
  assert.ok(has(check(p, inp), "budget", /differs from budget/));
});
test("flags percents that do not sum to 100", () => {
  const p = good(); p.budget.items[0].percent = 50;
  assert.ok(has(check(p, inp), "budget", /Percentages/));
});
test("flags contingency under 10%", () => {
  const p = good(); p.budget.contingency = 5000;
  assert.ok(has(check(p, inp), "budget", /under 10%/));
});
test("flags empty or zero budget lines", () => {
  const p = good(); p.budget.items[1].amount = 0;
  assert.ok(has(check(p, inp), "budget", /empty or zero/));
});
test("flags overlapping schedule times", () => {
  const p = good(); p.schedule[1].time = "16:30";
  assert.ok(has(check(p, inp), "schedule", /before the previous item ends/));
});
test("flags an invalid time and a missing duration", () => {
  const p = good(); p.schedule[0].time = "4pm"; p.schedule[1].duration_min = 0;
  const F = check(p, inp);
  assert.ok(has(F, "schedule", /invalid time/)); assert.ok(has(F, "schedule", /missing a title or duration/));
});
test("flags checklist tasks due before today", () => {
  const p = good(); p.checklist[0].days_before = 25;
  assert.ok(has(check(p, inp), "checklist", /due 25 days/));
});
test("flags negative days and empty tasks", () => {
  const p = good(); p.checklist.push({ task: "", days_before: -1, priority: "Low" });
  const F = check(p, inp);
  assert.ok(has(F, "checklist", /empty/)); assert.ok(has(F, "checklist", /negative/));
});

/* ---- validators ---- */
test("empty sections throw so the agent retries", () => {
  assert.throws(() => vWork.schedule({ schedule: [] }));
  assert.throws(() => vWork.budget({ budget: { items: [] } }));
  assert.throws(() => vWork.checklist({}));
});
test("schedule times are normalised to HH:MM", () => {
  assert.equal(vWork.schedule({ schedule: [{ time: "9:05", title: "A", duration_min: 30 }] })[0].time, "09:05");
});
test("fractional percents are converted to whole percents", () => {
  const b = vWork.budget({ budget: { total: 100, items: [{ category: "A", amount: 60, percent: 0.6 }, { category: "B", amount: 40, percent: 0.4 }] } });
  assert.deepEqual(b.items.map(i => i.percent), [60, 40]);
});
test("bad checklist priority becomes Medium", () => {
  assert.equal(vWork.checklist({ checklist: [{ task: "A", days_before: 2.4, priority: "Urgent" }] })[0].priority, "Medium");
});
test("auditor reply must be well formed and issues are filtered", () => {
  assert.throws(() => vAdv({ issues: [] }));
  const r = vAdv({ approved: false, issues: [{ section: "budget", problem: "x", fix: "y" }, { section: "bogus", problem: "z" }] });
  assert.equal(r.issues.length, 1);
});