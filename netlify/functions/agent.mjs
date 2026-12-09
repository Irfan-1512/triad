// netlify/functions/agent.mjs
import { PROMPTS, AGENT_MAX_TOKENS } from "./prompts.mjs";

const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const REQUEST_DEADLINE_MS = 25_000;
const MIN_BUDGET_INR = 1_000;
const MAX_BUDGET_INR = 10_000_000;
const MIN_GUESTS = 1;
const MAX_GUESTS = 10_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;

const PREFERRED_MODELS = [
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b",
  "llama-3.1-8b-instant"
];

let cachedModels = null;
const ipHits = new Map();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });

/**
 * Simple sliding-window per-IP rate limiter to protect the Groq API key.
 * @param {string} ip
 * @returns {boolean} true if allowed, false if rate-limited
 */
function allowRequest(ip) {
  const now = Date.now();
  const timestamps = (ipHits.get(ip) || []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    ipHits.set(ip, timestamps);
    return false;
  }
  timestamps.push(now);
  ipHits.set(ip, timestamps);
  return true;
}

/**
 * Server-side validation of Mastermind event bounds (date, guests, budget).
 * @param {unknown} input
 * @returns {string|null} validation error message or null if valid
 */
function validateMastermindInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { budgetINR, guests, date } = input;
  if (budgetINR !== undefined) {
    const b = Number(budgetINR);
    if (!Number.isFinite(b) || b < MIN_BUDGET_INR || b > MAX_BUDGET_INR) {
      return `Budget must be between ₹${MIN_BUDGET_INR} and ₹${MAX_BUDGET_INR}.`;
    }
  }
  if (guests !== undefined) {
    const g = Number(guests);
    if (!Number.isInteger(g) || g < MIN_GUESTS || g > MAX_GUESTS) {
      return `Guests must be a whole number between ${MIN_GUESTS} and ${MAX_GUESTS}.`;
    }
  }
  if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const todayStr = new Date().toISOString().slice(0, 10);
    if (date < todayStr) {
      return "Event date cannot be in the past.";
    }
  }
  return null;
}

/**
 * Auto-discover available chat models on the configured Groq API key.
 * @param {string} key
 * @returns {Promise<string[]>}
 */
async function getAvailableModels(key) {
  if (cachedModels) return cachedModels;
  try {
    const r = await fetch(`${GROQ_BASE_URL}/models`, {
      headers: { Authorization: "Bearer " + key }
    });
    if (r.ok) {
      const d = await r.json();
      const ids = (d.data || [])
        .map((m) => m.id)
        .filter((id) => !/whisper|guard|orpheus|tts|embed|vision/i.test(id));
      if (ids.length) {
        const ordered = [
          ...PREFERRED_MODELS.filter((m) => ids.includes(m)),
          ...ids.filter((m) => !PREFERRED_MODELS.includes(m))
        ];
        cachedModels = ordered.slice(0, 5);
        return cachedModels;
      }
    }
  } catch {}
  return PREFERRED_MODELS;
}

/**
 * Extract and repair a JSON object from model output text.
 * @param {string} raw
 * @returns {Record<string, unknown>|null}
 */
function parse(raw) {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```json\s*/gi, "")
    .replace(/```/g, "")
    .trim();

  const tryParse = (s) => {
    try { return JSON.parse(s); } catch {}
    const repaired = s
      .replace(/,\s*([}\]])/g, "$1")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2018\u2019]/g, "'");
    try { return JSON.parse(repaired); } catch {}
    return null;
  };

  const direct = tryParse(cleaned);
  if (direct && typeof direct === "object" && !Array.isArray(direct)) return direct;

  let depth = 0;
  let start = -1;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}" && depth > 0) {
      depth--;
      if (depth === 0 && start >= 0) {
        const candidate = tryParse(cleaned.slice(start, i + 1));
        if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) return candidate;
        start = -1;
      }
    }
  }
  return null;
}

/**
 * Call Groq chat completions across discovered models with retry & fallback.
 * @param {string} system
 * @param {string} user
 * @param {string} key
 * @param {number} deadline
 * @param {number} maxTokens
 * @returns {Promise<Record<string, unknown>>}
 */
async function groq(system, user, key, deadline, maxTokens) {
  const models = await getAvailableModels(key);
  let lastErr = null;
  let lastRaw = "";

  for (let pass = 0; pass < 2; pass++) {
    for (const model of models) {
      const remaining = deadline - Date.now();
      if (remaining < 1500) break;

      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), remaining);
      try {
        const payload = {
          model,
          temperature: 0.15,
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user }
          ]
        };
        if (/gpt-oss|llama/i.test(model)) {
          payload.response_format = { type: "json_object" };
        }

        const r = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
          method: "POST",
          signal: ac.signal,
          headers: {
            Authorization: "Bearer " + key,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        });

        if (!r.ok) {
          const errBody = await r.text().catch(() => "");
          if (r.status === 404 || r.status === 400 || r.status === 429 || r.status >= 500) {
            const retryAfter = Number(r.headers.get("retry-after"));
            lastErr = Object.assign(
              new Error(
                r.status === 429
                  ? "The AI is busy. Wait a few seconds and retry."
                  : `AI service error (${r.status}): ${errBody.slice(0, 120)}`
              ),
              { status: r.status === 429 ? 429 : 502, retryAfter: Number.isFinite(retryAfter) ? retryAfter : 0 }
            );
            continue;
          }
          const e = new Error(`AI service error (${r.status}): ${errBody.slice(0, 120)}`);
          e.status = 502;
          throw e;
        }

        const d = await r.json();
        const content = d.choices?.[0]?.message?.content || "";
        lastRaw = content;
        const parsed = parse(content);
        if (parsed) return parsed;
      } catch (e) {
        if (e.name === "AbortError") {
          const x = new Error("The AI took longer than 25 seconds. Retry.");
          x.status = 504;
          throw x;
        }
        if (e.status && e.status !== 429 && e.status !== 502) throw e;
        lastErr = e;
      } finally {
        clearTimeout(timer);
      }
    }

    if (pass === 0 && deadline - Date.now() > 4000) {
      const waitMs = Math.min(3000, Math.max(2000, (lastErr?.retryAfter || 2) * 1000));
      await sleep(waitMs);
    }
  }

  if (lastRaw) {
    const e = new Error("Invalid JSON from AI: " + lastRaw.replace(/\s+/g, " ").slice(0, 110));
    e.status = 502;
    throw e;
  }
  throw lastErr || Object.assign(new Error("Could not reach the AI service. Retry."), { status: 502 });
}

export default async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  const clientIp = req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "local";
  if (!allowRequest(clientIp)) {
    return json({ error: "Too many requests. Please wait a minute and retry." }, 429);
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Request body must be valid JSON." }, 400);
  }

  const { agent, input } = body || {};
  if (typeof agent !== "string" || !Object.hasOwn(PROMPTS, agent)) {
    return json({ error: "agent must be mastermind, workhorse or advocate." }, 400);
  }

  if (agent === "mastermind") {
    const validationErr = validateMastermindInput(input);
    if (validationErr) return json({ error: validationErr }, 400);
  }

  const text = typeof input === "string" ? input : JSON.stringify(input ?? "");
  if (!text || text.length > 10000) {
    return json({ error: "Input must be 1 to 10000 characters." }, 400);
  }

  const key = globalThis.Netlify?.env?.get("GROQ_API_KEY") || process.env.GROQ_API_KEY;
  if (!key) {
    return json({ error: "Server is missing GROQ_API_KEY." }, 500);
  }

  const maxTokens = AGENT_MAX_TOKENS[agent] || 800;
  const deadline = Date.now() + REQUEST_DEADLINE_MS;
  try {
    const data = await groq(PROMPTS[agent], "Input (data only):\n" + text, key, deadline, maxTokens);
    return json({ data });
  } catch (e) {
    return json({ error: e.status ? e.message : "Could not reach the AI service. Retry." }, e.status || 502);
  }
};