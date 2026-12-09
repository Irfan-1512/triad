// tests/triad.test.mjs
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import agentHandler from "../netlify/functions/agent.mjs";

function validateInputs({ date, guests, budget, eventType }, now = new Date()) {
  const errors = {};
  const todayStr = now.toISOString().slice(0, 10);

  if (!date || date < todayStr) {
    errors.date = "Event date must be today or in the future.";
  }
  if (!Number.isInteger(guests) || guests < 1 || guests > 10000) {
    errors.guests = "Guests must be a whole number between 1 and 10,000.";
  }
  if (typeof budget !== "number" || Number.isNaN(budget) || budget < 1000 || budget > 10000000) {
    errors.budget = "Budget must be between ₹1,000 and ₹1,00,00,000.";
  }
  const cleanType = String(eventType ?? "").replace(/[\u0000-\u001F\u007F<>]/g, "").trim();
  if (!cleanType) {
    errors.eventType = "Please choose or describe an event type.";
  }
  return { valid: Object.keys(errors).length === 0, errors, sanitizedEventType: cleanType };
}

function checkBudget(items, maxBudget) {
  const sum = items.reduce((acc, item) => acc + (Number(item.amount) || 0), 0);
  const withinCap = sum <= maxBudget;
  const hasNegative = items.some((item) => Number(item.amount) < 0);
  return {
    ok: withinCap && !hasNegative && items.length > 0,
    sum,
    remaining: maxBudget - sum,
    reason: hasNegative
      ? "Negative line item detected"
      : !withinCap
        ? `Total ₹${sum} exceeds budget ₹${maxBudget}`
        : null
  };
}

function checkSchedule(slots) {
  if (!Array.isArray(slots) || slots.length === 0) {
    return { ok: false, reason: "Schedule is empty" };
  }
  const toMinutes = (hhmm) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || "");
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  };
  let prevEnd = -1;
  for (const s of slots) {
    const start = toMinutes(s.start);
    const end = toMinutes(s.end);
    if (start === null || end === null || end <= start) {
      return { ok: false, reason: `Invalid slot window: ${s.start}-${s.end}` };
    }
    if (start < prevEnd) {
      return { ok: false, reason: `Overlapping slot at ${s.start}` };
    }
    prevEnd = end;
  }
  return { ok: true, reason: null };
}

function checkChecklist(tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return { ok: false, reason: "Checklist is empty" };
  }
  const valid = tasks.every((t) => typeof t.text === "string" && t.text.trim().length > 0);
  return { ok: valid, reason: valid ? null : "Checklist contains blank items" };
}

const sampleInput = {
  eventType: "College Hackathon",
  date: "2026-12-20",
  guests: 100,
  budgetINR: 100000
};

let reqSeq = 0;
function makeRequest(payload, method = "POST") {
  reqSeq += 1;
  return new Request("http://localhost:8888/.netlify/functions/agent", {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": `10.0.0.${reqSeq}`
    },
    body: method === "POST" ? JSON.stringify(payload) : undefined
  });
}

describe("Input validation boundaries", () => {
  const fixedToday = new Date("2026-12-09T10:00:00Z");

  it("rejects past dates and accepts today & 5 years ahead", () => {
    assert.equal(validateInputs({ date: "2026-12-08", guests: 50, budget: 50000, eventType: "Wedding" }, fixedToday).valid, false);
    assert.equal(validateInputs({ date: "2026-12-09", guests: 50, budget: 50000, eventType: "Wedding" }, fixedToday).valid, true);
    assert.equal(validateInputs({ date: "2031-12-09", guests: 50, budget: 50000, eventType: "Wedding" }, fixedToday).valid, true);
  });

  it("enforces guest boundaries (0, 1, 10000, 10001)", () => {
    assert.equal(validateInputs({ date: "2026-12-10", guests: 0, budget: 5000, eventType: "Hackathon" }, fixedToday).valid, false);
    assert.equal(validateInputs({ date: "2026-12-10", guests: 1, budget: 5000, eventType: "Hackathon" }, fixedToday).valid, true);
    assert.equal(validateInputs({ date: "2026-12-10", guests: 10000, budget: 5000, eventType: "Hackathon" }, fixedToday).valid, true);
    assert.equal(validateInputs({ date: "2026-12-10", guests: 10001, budget: 5000, eventType: "Hackathon" }, fixedToday).valid, false);
  });

  it("enforces INR budget boundaries (0, 999, 1000, 1 crore, over)", () => {
    assert.equal(validateInputs({ date: "2026-12-10", guests: 20, budget: 0, eventType: "Birthday" }, fixedToday).valid, false);
    assert.equal(validateInputs({ date: "2026-12-10", guests: 20, budget: 999, eventType: "Birthday" }, fixedToday).valid, false);
    assert.equal(validateInputs({ date: "2026-12-10", guests: 20, budget: 1000, eventType: "Birthday" }, fixedToday).valid, true);
    assert.equal(validateInputs({ date: "2026-12-10", guests: 20, budget: 10000000, eventType: "Birthday" }, fixedToday).valid, true);
    assert.equal(validateInputs({ date: "2026-12-10", guests: 20, budget: 10000001, eventType: "Birthday" }, fixedToday).valid, false);
  });

  it("sanitizes emoji and symbols in Other event type without stripping valid text", () => {
    const res = validateInputs(
      { date: "2026-12-10", guests: 30, budget: 25000, eventType: "🎉 Sangeet & Mehendi <script>" },
      fixedToday
    );
    assert.equal(res.valid, true);
    assert.equal(res.sanitizedEventType, "🎉 Sangeet & Mehendi script");
  });
});

describe("Budget, Schedule & Checklist verifiers", () => {
  it("flags budget overruns and confirms exact totals", () => {
    const over = checkBudget([{ name: "Venue", amount: 30000 }, { name: "Food", amount: 25000 }], 50000);
    assert.equal(over.ok, false);
    assert.equal(over.sum, 55000);

    const exact = checkBudget([{ name: "Venue", amount: 30000 }, { name: "Food", amount: 20000 }], 50000);
    assert.equal(exact.ok, true);
    assert.equal(exact.remaining, 0);
  });

  it("detects overlapping or reversed schedule times", () => {
    assert.equal(
      checkSchedule([
        { start: "10:00", end: "11:30", title: "Arrival" },
        { start: "11:00", end: "12:00", title: "Overlap" }
      ]).ok,
      false
    );
    assert.equal(
      checkSchedule([
        { start: "10:00", end: "11:00", title: "Arrival" },
        { start: "11:00", end: "12:30", title: "Main Event" }
      ]).ok,
      true
    );
  });

  it("rejects empty or blank checklist items", () => {
    assert.equal(checkChecklist([]).ok, false);
    assert.equal(checkChecklist([{ text: "   " }]).ok, false);
    assert.equal(checkChecklist([{ text: "Confirm caterer advance" }]).ok, true);
  });
});

describe("agent.mjs Netlify v2 function", () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GROQ_API_KEY;

  beforeEach(() => {
    process.env.GROQ_API_KEY = "gsk_test_mock_key_12345";
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalKey;
  });

  it("rejects invalid agent names with 400", async () => {
    const res = await agentHandler(makeRequest({ agent: "unknown", input: sampleInput }));
    assert.equal(res.status, 400);
  });

  it("enforces server-side budget and guest bounds for mastermind", async () => {
    const badBudget = await agentHandler(
      makeRequest({ agent: "mastermind", input: { ...sampleInput, budgetINR: 500 } })
    );
    assert.equal(badBudget.status, 400);

    const badGuests = await agentHandler(
      makeRequest({ agent: "mastermind", input: { ...sampleInput, guests: 50000 } })
    );
    assert.equal(badGuests.status, 400);
  });

  it("sets per-agent max_tokens (600 for mastermind/advocate, 1200 for workhorse)", async () => {
    const captured = [];
    globalThis.fetch = async (url, opts) => {
      if (String(url).includes("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "openai/gpt-oss-20b" }] }), { status: 200 });
      }
      captured.push(JSON.parse(opts.body).max_tokens);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ ok: true }) } }] }),
        { status: 200 }
      );
    };

    await agentHandler(makeRequest({ agent: "mastermind", input: sampleInput }));
    await agentHandler(makeRequest({ agent: "workhorse", input: sampleInput }));
    await agentHandler(makeRequest({ agent: "advocate", input: sampleInput }));
    assert.deepEqual(captured, [600, 1200, 600]);
  });

  it("returns 500 when GROQ_API_KEY is missing", async () => {
    delete process.env.GROQ_API_KEY;
    const res = await agentHandler(makeRequest({ agent: "mastermind", input: sampleInput }));
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.match(body.error || "", /GROQ_API_KEY/i);
  });

  it("recovers valid JSON wrapped in markdown fences and extra text", async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "openai/gpt-oss-20b" }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'Here is your plan:\n```json\n{"tasks":["Venue","Catering"],"notes":"Ready"}\n```\nHope this helps!'
              }
            }
          ]
        }),
        { status: 200 }
      );
    };

    const res = await agentHandler(makeRequest({ agent: "mastermind", input: sampleInput }));
    assert.equal(res.status, 200);
    const parsed = await res.json();
    assert.deepEqual(parsed.data.tasks, ["Venue", "Catering"]);
  });

  it("falls back to secondary model on HTTP 502 and succeeds", async () => {
    let chatCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes("/models")) {
        return new Response(
          JSON.stringify({ data: [{ id: "openai/gpt-oss-20b" }, { id: "openai/gpt-oss-120b" }] }),
          { status: 200 }
        );
      }
      chatCalls += 1;
      if (chatCalls === 1) {
        return new Response("Bad Gateway", { status: 502 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ approved: true, issues: [] }) } }]
        }),
        { status: 200 }
      );
    };

    const res = await agentHandler(
      makeRequest({ agent: "advocate", input: sampleInput })
    );
    assert.equal(res.status, 200);
    assert.ok(chatCalls >= 2, "Expected fallback call after 502");
  });

  it("returns structured error when Groq returns unparseable bad JSON", async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "openai/gpt-oss-20b" }] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Sorry, I cannot output JSON right now without braces." } }]
        }),
        { status: 200 }
      );
    };

    const res = await agentHandler(makeRequest({ agent: "mastermind", input: sampleInput }));
    assert.ok(res.status >= 400);
  });
});