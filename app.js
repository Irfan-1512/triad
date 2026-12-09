/**
 * Triad frontend orchestration, validation, and accessible UI controller.
 */

const ENDPOINT = "/.netlify/functions/agent";
const MAX_AUDIT_ROUNDS = 2;
const PULL_THRESHOLD_PX = 70;
const REQUEST_TIMEOUT_MS = 35_000;
const LOADER_DURATION_MS = 1_500;
const MIN_BUDGET_INR = 1_000;
const MAX_BUDGET_INR = 10_000_000;
const MIN_GUESTS = 1;
const MAX_GUESTS = 10_000;
const MIN_PER_GUEST_INR = 150;
const TIGHT_PER_GUEST_INR = 400;
const MIN_CONTINGENCY_RATIO = 0.1;
const MAX_CODE_FINDINGS = 8;
const SECTIONS = ["schedule", "budget", "checklist"];

const $ = (id) => document.getElementById(id);

/**
 * Create a DOM element with optional class name and text content.
 * @param {string} tag
 * @param {string} [className]
 * @param {string|number} [text]
 * @returns {HTMLElement}
 */
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

const fmt = (n) => Math.round(n).toLocaleString("en-IN");
const rs = (n) => "₹" + fmt(n);
const iso = (daysOffset) =>
  new Date(Date.now() - new Date().getTimezoneOffset() * 6e4 + daysOffset * 864e5)
    .toISOString()
    .slice(0, 10);

const today = iso(0);
const et = $("et");
const eo = $("eo");
const dt = $("dt");
const bd = $("bd");
const gs = $("gs");
const demo = $("demo");
const go = $("go");
const outBox = $("out");
const hint = $("hint");
const ring = $("ring");
const snd = $("snd");
const loaderEl = $("loader");
const live = $("live");

let busy = false;
let hasRun = false;
let soundOn = true;
let actx = null;
let cur = null;
let plan = null;
const saved = {};
const gates = {};
const calm = matchMedia("(prefers-reduced-motion:reduce)").matches;

dt.min = today;

/* Example presets */
[
  ["Birthday party", 40, 60_000, 21],
  ["Wedding", 300, 1_500_000, 75]
].forEach(([type, guests, budget, offsetDays]) => {
  const btn = el("button", "idea jelly", `${type} · ${guests} guests · ${rs(budget)}`);
  btn.type = "button";
  btn.onclick = () => {
    et.value = type;
    gs.value = guests;
    bd.value = budget;
    dt.value = iso(offsetDays);
    sync();
    location.hash = "#app";
  };
  $("ideas").appendChild(btn);
});

/* Initial loader */
const markReady = () => document.body.classList.add("ready");
let seen = false;
try { seen = Boolean(sessionStorage.getItem("seen")); } catch {}

if (seen || calm) {
  loaderEl.remove();
  markReady();
} else {
  const start = Date.now();
  addEventListener("load", () =>
    setTimeout(() => {
      loaderEl.classList.add("done");
      markReady();
      setTimeout(() => loaderEl.remove(), 500);
    }, Math.max(0, LOADER_DURATION_MS - (Date.now() - start)))
  );
  try { sessionStorage.setItem("seen", "1"); } catch {}
}

/**
 * Play a subtle Web Audio UI chime when sound is enabled.
 * @param {number} freq
 * @param {number} [duration=0.08]
 * @param {number} [volume=0.05]
 */
function tone(freq, duration = 0.08, volume = 0.05) {
  if (!soundOn) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === "suspended") actx.resume();
    const osc = actx.createOscillator();
    const gain = actx.createGain();
    osc.frequency.value = freq;
    gain.gain.value = volume;
    gain.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + duration);
    osc.connect(gain);
    gain.connect(actx.destination);
    osc.start();
    osc.stop(actx.currentTime + duration);
  } catch {}
}

snd.onclick = () => {
  soundOn = !soundOn;
  snd.textContent = soundOn ? "Sound on" : "Sound off";
  snd.setAttribute("aria-pressed", String(soundOn));
};

/* Cached jelly scroll with IntersectionObserver (animates only visible cards) */
const jellyCards = Array.from(document.querySelectorAll(".jelly"));
const visibleJellies = new Set();

if ("IntersectionObserver" in window && jellyCards.length) {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          visibleJellies.add(entry.target);
        } else {
          visibleJellies.delete(entry.target);
          entry.target.style.transform = "";
        }
      }
    },
    { rootMargin: "80px 0px" }
  );
  for (const card of jellyCards) observer.observe(card);
} else {
  for (const card of jellyCards) visibleJellies.add(card);
}

let lastY = scrollY;
let spd = 0;
let pos = 0;
let vel = 0;
let looping = false;

function jelly() {
  const y = scrollY;
  spd += (y - lastY - spd) * 0.2;
  lastY = y;
  const target = Math.max(-10, Math.min(10, spd * 0.4));
  vel += (target - pos) * 0.15;
  vel *= 0.78;
  pos += vel;

  if (Math.abs(pos) > 0.01 || Math.abs(vel) > 0.01 || Math.abs(spd) > 0.05) {
    const tf = `skewY(${pos.toFixed(2)}deg) scaleY(${(1 + Math.abs(pos) / 120).toFixed(3)})`;
    for (const card of visibleJellies) card.style.transform = tf;
    requestAnimationFrame(jelly);
  } else {
    looping = false;
    for (const card of visibleJellies) card.style.transform = "";
  }
}

if (!calm) {
  addEventListener(
    "scroll",
    () => {
      if (!looping && visibleJellies.size) {
        looping = true;
        requestAnimationFrame(jelly);
      }
    },
    { passive: true }
  );
}

/* Hash router */
function show() {
  const v = location.hash === "#app" ? "app" : "home";
  if (cur) saved[cur] = scrollY;
  $("home").hidden = v !== "home";
  $("app").hidden = v !== "app";
  ["home", "app"].forEach((name) => {
    const link = $("n-" + name);
    if (name === v) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  document.title = v === "app" ? "Plan – Triad" : "Triad – AI event planner";
  cur = v;
  sync();
  scrollTo(0, saved[v] || 0);
  $(v).focus({ preventScroll: true });
}
addEventListener("hashchange", show);

/* Form validation */
$("f").addEventListener("submit", (e) => e.preventDefault());

function vals() {
  return {
    type: et.value === "Other" ? eo.value.trim() : et.value,
    d: dt.value,
    b: Number(bd.value),
    g: Number(gs.value)
  };
}

/**
 * Validate user form values and return an error map keyed by field ID.
 * @returns {Record<string, string>}
 */
function problems() {
  const { type, d, b, g } = vals();
  const errs = {};
  if (!type) errs.eo = "Describe your event type, for example: Naming ceremony.";
  if (!d) errs.dt = "Pick the event date.";
  else if (d < today) errs.dt = "That date is in the past. Pick today or a later date.";
  if (!bd.value) errs.bd = "Enter your total budget in ₹.";
  else if (!(b >= MIN_BUDGET_INR && b <= MAX_BUDGET_INR)) {
    errs.bd = `Budget must be between ${rs(MIN_BUDGET_INR)} and ${rs(MAX_BUDGET_INR)}.`;
  }
  if (!gs.value) errs.gs = "Enter the number of guests.";
  else if (!Number.isInteger(g) || g < MIN_GUESTS || g > MAX_GUESTS) {
    errs.gs = `Guests must be a whole number from ${MIN_GUESTS} to ${fmt(MAX_GUESTS)}.`;
  }
  if (!errs.bd && !errs.gs && b / g < MIN_PER_GUEST_INR) {
    errs.bd = `${rs(b / g)} per guest is too low for even a basic meal. Raise the budget or reduce guests.`;
  }
  return errs;
}

function sync() {
  eo.parentNode.hidden = et.value !== "Other";
  if (cur !== "app") {
    go.disabled = false;
    go.textContent = "Plan my event";
    return;
  }
  const errs = problems();
  [
    ["dt", dt],
    ["bd", bd],
    ["gs", gs],
    ["eo", eo]
  ].forEach(([key, input]) => {
    const msg = (input.value && errs[key]) || "";
    $("e-" + key).textContent = msg;
    input.setAttribute("aria-invalid", String(Boolean(msg)));
  });

  const first = Object.values(errs)[0];
  const { b, g } = vals();
  go.disabled = Boolean(first) || busy;
  go.textContent = busy ? "Planning…" : "Plan my event";
  hint.textContent = busy
    ? "Agents are working. Follow progress in the pipeline below."
    : first
      ? "Plan my event is off: " + first
      : b / g < TIGHT_PER_GUEST_INR
        ? `Tight budget: ${rs(b / g)} per guest. The agents will plan a lean event.`
        : hasRun
          ? "Tip: pull down at the top of the page to re-run the plan."
          : "";
}

[et, eo, dt, bd, gs].forEach((input) => input.addEventListener("input", sync));

/* Agent pipeline cards */
const NAME = { mastermind: "Mastermind", workhorse: "Workhorse", advocate: "Devil's Advocate" };
const ST = { waiting: "Waiting", working: "Working", done: "Done", back: "Sent back", failed: "Failed" };

function setA(key, status, round) {
  const card = $("a-" + key);
  card.dataset.s = status;
  card.querySelector(".st").textContent = ST[status];
  if (round) card.querySelector(".rd").textContent = "Round " + round;
  card.querySelector(".bar").hidden = status !== "working";
  if (status !== "failed") {
    card.querySelector(".em").hidden = true;
    card.querySelector(".retry").hidden = true;
  }
  live.textContent = `${NAME[key]}: ${ST[status]}${round ? `, round ${round}` : ""}`;
}

function issues(key, round, list, title) {
  const ul = $("a-" + key).querySelector(".iss");
  ul.appendChild(el("li", "h", title || "Round " + round));
  list.forEach((item) =>
    ul.appendChild(
      el(
        "li",
        "",
        `${item.src ? "[auto-check] " : ""}${item.section}: ${item.problem}${item.fix ? " → Fix: " + item.fix : ""}`
      )
    )
  );
}

function gate(key, msg) {
  const card = $("a-" + key);
  if (!gates[key]) {
    gates[key] = new Promise((resolve) => {
      const btn = card.querySelector(".retry");
      btn.hidden = false;
      btn.onclick = () => {
        gates[key] = null;
        btn.hidden = true;
        resolve();
      };
    });
  }
  setA(key, "failed");
  const errEl = card.querySelector(".em");
  errEl.hidden = false;
  errEl.textContent = msg + " Press Retry.";
  return gates[key];
}

function log(from, to, msg) {
  const li = el("li");
  const t = new Date().toLocaleTimeString("en-GB");
  li.append(
    el("span", "l-" + from, `[${t}] ${NAME[from] || from} → ${NAME[to] || to}: `),
    document.createTextNode(msg)
  );
  $("log").appendChild(li);
  $("lc").textContent = String($("log").children.length);
}

/* Response schema validators */
const vMM = (d) => {
  const a = d && d.assignments;
  if (!a || !a.schedule || !a.budget || !a.checklist) {
    throw new Error("Mastermind returned an incomplete plan.");
  }
  return d;
};

const vWork = {
  schedule: (d) => {
    const a = d && (Array.isArray(d.schedule) ? d.schedule : null);
    if (!a || !a.length) throw new Error("Schedule was empty.");
    return a.map((x) => {
      const m = /(\d{1,2}):(\d{2})/.exec(String(x.time || ""));
      return {
        time: m ? m[1].padStart(2, "0") + ":" + m[2] : String(x.time || ""),
        title: String(x.title || x.activity || ""),
        duration_min: Number(x.duration_min) || 0,
        owner: String(x.owner || "")
      };
    });
  },
  budget: (d) => {
    const b = d && (d.budget && !Array.isArray(d.budget) ? d.budget : d);
    const items = b && b.items;
    if (!Array.isArray(items) || !items.length) throw new Error("Budget had no items.");
    return {
      total: Number(b.total) || 0,
      contingency: Number(b.contingency) || 0,
      items: items.map((i) => ({
        category: String(i.category || ""),
        amount: Number(i.amount) || 0,
        percent: Number(i.percent) || 0,
        note: String(i.note || "")
      }))
    };
  },
  checklist: (d) => {
    const a = d && Array.isArray(d.checklist) ? d.checklist : null;
    if (!a || !a.length) throw new Error("Checklist was empty.");
    return a.map((x) => ({
      task: String(x.task || ""),
      days_before: Math.round(Number(x.days_before)) || 0,
      priority: ["High", "Medium", "Low"].includes(x.priority) ? x.priority : "Medium"
    }));
  }
};

const vAdv = (d) => {
  if (!d || typeof d.approved !== "boolean") throw new Error("Auditor reply was malformed.");
  return {
    approved: d.approved,
    issues: (Array.isArray(d.issues) ? d.issues : [])
      .filter((i) => i && SECTIONS.includes(i.section))
      .map((i) => ({
        section: i.section,
        problem: String(i.problem || "").slice(0, 300),
        fix: String(i.fix || "").slice(0, 300)
      }))
  };
};

/**
 * Invoke a backend agent with one automatic retry before surfacing a Retry button.
 */
async function call(agent, input, validator) {
  let err;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent, input, demo: demo.checked }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error((data && data.error) || `Server error ${res.status}.`);
      return validator(data && data.data);
    } catch (e) {
      err = e.name === "TimeoutError" ? new Error("The request took too long.") : e;
      log("system", agent, "Call failed: " + err.message + (attempt ? "" : " Retrying once."));
    }
  }
  throw err;
}

async function ask(key, agent, input, validator) {
  for (;;) {
    try {
      return await call(agent, input, validator);
    } catch (e) {
      await gate(key, e.message);
      setA(key, "working");
    }
  }
}

/* Deterministic code checks prior to Devil's Advocate */
const mins = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};
const hm = (m) =>
  String(Math.floor(m / 60) % 24).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");

/**
 * Audit generated schedule, budget, and checklist math and constraints.
 */
function check(p, inp) {
  const findings = [];
  const add = (section, problem, fix) => findings.push({ section, problem, fix, src: "code" });
  const b = p.budget;
  const sum = b.items.reduce((acc, i) => acc + i.amount, 0);
  const pctSum = b.items.reduce((acc, i) => acc + i.percent, 0);

  if (Math.abs(sum - b.total) > 1) {
    add("budget", `Items sum to ${rs(sum)} but total is ${rs(b.total)}`, `Adjust items so they sum exactly to ${rs(inp.budgetINR)}`);
  }
  if (Math.abs(b.total - inp.budgetINR) > 1) {
    add("budget", `Total ${rs(b.total)} differs from budget ${rs(inp.budgetINR)}`, `Set total to exactly ${rs(inp.budgetINR)}`);
  }
  if (Math.abs(pctSum - 100) > 1) {
    add("budget", `Percentages sum to ${pctSum.toFixed(1)}, not 100`, "Recalculate each percent from its amount");
  }
  if (b.contingency < inp.budgetINR * MIN_CONTINGENCY_RATIO - 1) {
    add("budget", `Contingency ${rs(b.contingency)} is under 10%`, `Reserve at least ${rs(inp.budgetINR * MIN_CONTINGENCY_RATIO)}`);
  }
  if (b.items.some((i) => !i.category || i.amount <= 0)) {
    add("budget", "A budget line is empty or zero", "Give every line a category and amount");
  }

  let prevEnd = -1;
  p.schedule.forEach((s, idx) => {
    const start = mins(s.time);
    if (Number.isNaN(start)) {
      add("schedule", `Row ${idx + 1} has invalid time "${s.time}"`, "Use 24h HH:MM");
    } else {
      if (start < prevEnd) {
        add("schedule", `"${s.title}" at ${s.time} starts before the previous item ends`, "Fix ordering and overlaps");
      }
      prevEnd = start + s.duration_min;
    }
    if (!s.title || !(s.duration_min > 0)) {
      add("schedule", `Row ${idx + 1} is missing a title or duration`, "Fill every field");
    }
  });

  p.checklist.forEach((c) => {
    if (!c.task) add("checklist", "A checklist task is empty", "Remove or fill it");
    if (c.days_before > inp.daysUntilEvent) {
      add(
        "checklist",
        `"${c.task}" is due ${c.days_before} days before but the event is in ${inp.daysUntilEvent}`,
        `Use at most ${inp.daysUntilEvent} days before`
      );
    }
  });

  return findings.slice(0, MAX_CODE_FINDINGS);
}

/* Main 3-agent orchestration loop */
function resetUI() {
  ["mastermind", "workhorse", "advocate"].forEach((key) => {
    const card = $("a-" + key);
    setA(key, "waiting");
    card.querySelector(".rd").textContent = "";
    card.querySelector(".iss").replaceChildren();
  });
  $("log").replaceChildren();
  $("lc").textContent = "0";
  $("res").hidden = true;
  $("empty").hidden = false;
  $("empty").textContent = "Planning in progress. Your plan will appear here.";
  plan = null;
}

async function run() {
  if (busy || Object.keys(problems()).length) return;
  busy = true;
  outBox.setAttribute("aria-busy", "true");
  sync();
  ring.classList.add("spin");
  resetUI();
  $("pipe").scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });

  const { type, d, b, g } = vals();
  const inp = {
    eventType: type,
    date: d,
    budgetINR: b,
    guests: g,
    daysUntilEvent: Math.round((Date.parse(d) - Date.parse(today)) / 864e5),
    budgetPerGuestINR: Math.round(b / g)
  };
  if (b / g < TIGHT_PER_GUEST_INR) inp.tightBudget = true;

  try {
    setA("mastermind", "working", 1);
    log("system", "mastermind", `${type}, ${d}, ${rs(b)}, ${g} guests`);
    const mm = await ask("mastermind", "mastermind", inp, vMM);
    setA("mastermind", "done");
    tone(660, 0.2, 0.06);
    log("mastermind", "workhorse", SECTIONS.map((s) => `${s}: ${(mm.assignments[s] && mm.assignments[s].goal) || ""}`).join(" | "));

    setA("workhorse", "working", 1);
    const first = [];
    for (const s of SECTIONS) {
      first.push(await ask("workhorse", "workhorse", { event: inp, section: s, assignment: mm.assignments[s] }, vWork[s]));
    }
    const p = {};
    SECTIONS.forEach((s, i) => { p[s] = first[i]; });

    if (demo.checked && p.budget.items[0]) {
      const bump = Math.max(100, Math.round((p.budget.total * 0.08) / 100) * 100);
      p.budget.items[0].amount += bump;
      log("system", "workhorse", `Demo mode: first budget pass was given a deliberate arithmetic error (+${rs(bump)}).`);
    }
    setA("workhorse", "done");
    tone(520, 0.2, 0.06);

    let remaining = [];
    for (let r = 1; ; r++) {
      const sum = p.budget.items.reduce((acc, i) => acc + i.amount, 0);
      log(
        "workhorse",
        "advocate",
        `Draft ${r}: ${p.schedule.length} schedule rows, ${p.budget.items.length} budget lines (sum ${rs(sum)} vs total ${rs(p.budget.total)}), ${p.checklist.length} tasks`
      );
      setA("advocate", "working", r);
      const findings = check(p, inp);
      log("system", "advocate", `${findings.length} automated finding(s)`);
      const adv = await ask("advocate", "advocate", { event: inp, outputs: p, codeFindings: findings }, vAdv);

      const list = [
        ...findings,
        ...adv.issues.filter((i) => !findings.some((f) => f.section === i.section && f.problem === i.problem))
      ];
      if (!list.length && adv.approved) {
        issues("advocate", r, [], `Round ${r}: approved ✓`);
        setA("advocate", "done");
        tone(440, 0.25, 0.06);
        log("advocate", "user", `Approved in round ${r}`);
        break;
      }
      if (!list.length) {
        list.push({
          section: "budget",
          problem: "Auditor flagged a general quality concern.",
          fix: "Review all numbers and constraints carefully."
        });
      }
      issues("advocate", r, list);
      if (r > MAX_AUDIT_ROUNDS) {
        remaining = list;
        setA("advocate", "done");
        tone(440, 0.25, 0.06);
        log("advocate", "user", `Round limit reached. Showing best version with ${list.length} open note(s).`);
        break;
      }
      const secs = [...new Set(list.map((i) => i.section))];
      setA("advocate", "back", r);
      tone(260, 0.25, 0.06);
      log("advocate", "workhorse", `Rejected. Sent back: ${secs.join(", ")} — ${list.map((i) => i.problem).join("; ")}`);
      issues("workhorse", r + 1, [], `Round ${r + 1}: fixing ${secs.join(", ")}`);
      setA("workhorse", "working", r + 1);
      const fixed = [];
      for (const s of secs) {
        fixed.push(
          await ask(
            "workhorse",
            "workhorse",
            { event: inp, section: s, assignment: mm.assignments[s], previous: p[s], fixes: list.filter((i) => i.section === s) },
            vWork[s]
          )
        );
      }
      secs.forEach((s, i) => { p[s] = fixed[i]; });
      setA("workhorse", "done");
      tone(520, 0.2, 0.06);
    }

    plan = { inp, p, remaining };
    render();
    hasRun = true;
    tone(784, 0.3, 0.06);
    live.textContent = "Plan ready." + (remaining.length ? " Some notes remain." : "");
    $("plan-heading").focus({ preventScroll: false });
  } catch (e) {
    live.textContent = "Something went wrong: " + e.message;
  } finally {
    busy = false;
    outBox.setAttribute("aria-busy", "false");
    ring.classList.remove("spin");
    sync();
  }
}

go.addEventListener("click", () => {
  if (cur === "home") {
    tone(440, 0.1);
    location.hash = "#app";
  } else {
    run();
  }
});

/* Results tabs & rendering */
function tab(name) {
  SECTIONS.forEach((s) => {
    $("t-" + s).setAttribute("aria-selected", String(s === name));
    $("p-" + s).hidden = s !== name;
  });
}
SECTIONS.forEach((s) => { $("t-" + s).onclick = () => tab(s); });

function render() {
  const { p, remaining } = plan;
  $("empty").hidden = true;
  $("res").hidden = false;

  const notesEl = $("notes");
  notesEl.hidden = !remaining.length;
  notesEl.replaceChildren();
  if (remaining.length) {
    notesEl.appendChild(el("strong", "", "Open notes from Devil's Advocate"));
    const ul = el("ul");
    remaining.forEach((i) => ul.appendChild(el("li", "", `${i.section}: ${i.problem}`)));
    notesEl.appendChild(ul);
  }

  const tl = el("ol", "tl");
  p.schedule.forEach((s) => {
    const li = el("li");
    const t = el("time", "", s.time + (mins(s.time) >= 0 ? " – " + hm(mins(s.time) + s.duration_min) : ""));
    li.append(t, el("span", "", s.title), el("small", "", s.owner ? ` · ${s.owner} · ${s.duration_min} min` : ""));
    tl.appendChild(li);
  });
  $("p-schedule").replaceChildren(tl);

  const B = p.budget;
  const bar = el("div", "sb");
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", "Budget split: " + B.items.map((i) => `${i.category} ${i.percent}%`).join(", "));

  const tb = el("table");
  tb.innerHTML = "<thead><tr><th>Category</th><th>₹</th><th>%</th><th>Note</th></tr></thead>";
  const tbd = el("tbody");
  B.items.forEach((i, k) => {
    const color = `hsl(${(k * 47 + 200) % 360} 70% 60%)`;
    const seg = el("i");
    seg.style.cssText = `width:${Math.max(i.percent, 0.5)}%;background:${color}`;
    seg.title = i.category;
    bar.appendChild(seg);

    const tr = el("tr");
    const catTd = el("td");
    const swatch = el("span", "sw");
    swatch.style.background = color;
    catTd.append(swatch, document.createTextNode(i.category));
    tr.append(catTd, el("td", "", rs(i.amount)), el("td", "", String(i.percent)), el("td", "mut", i.note));
    tbd.appendChild(tr);
  });
  tb.appendChild(tbd);
  const tw = el("div", "tw");
  tw.appendChild(tb);
  $("p-budget").replaceChildren(bar, tw, el("p", "mut", `Total ${rs(B.total)} · Contingency ${rs(B.contingency)}`));

  const box = el("div");
  [...p.checklist]
    .sort((a, b) => b.days_before - a.days_before)
    .forEach((c) => {
      const lb = el("label", "ck");
      const cb = el("input");
      cb.type = "checkbox";
      let due = "event day";
      if (c.days_before === 1) due = "1 day before";
      else if (c.days_before > 1) due = `${c.days_before} days before`;
      lb.append(cb, el("span", "", `${c.task} — ${due} (${c.priority})`));
      box.appendChild(lb);
    });
  $("p-checklist").replaceChildren(box);
}

$("copy").onclick = async () => {
  if (!plan) return;
  const { p, inp } = plan;
  const text = [
    `EVENT: ${inp.eventType}, ${inp.date}, ${rs(inp.budgetINR)}, ${inp.guests} guests`,
    "",
    "SCHEDULE",
    ...p.schedule.map((s) => `${s.time} (${s.duration_min} min) ${s.title} — ${s.owner}`),
    "",
    `BUDGET (total ${rs(p.budget.total)})`,
    ...p.budget.items.map((i) => `${i.category}: ${rs(i.amount)} (${i.percent}%) ${i.note}`),
    "",
    "CHECKLIST",
    ...p.checklist.map((c) => {
    let due = "event day";
    if (c.days_before === 1) due = "1 day before";
    else if (c.days_before > 1) due = `${c.days_before} days before`;
    return `[ ] ${c.task} — ${due} (${c.priority})`;
    })
  ].join("\n");

  try {
    await navigator.clipboard.writeText(text);
    live.textContent = "Plan copied.";
    $("copy").textContent = "Copied ✓";
    setTimeout(() => { $("copy").textContent = "Copy plan"; }, 2000);
  } catch {
    live.textContent = "Copy failed. Select the text manually.";
  }
};

/* Pull to refresh */
let y0 = null;
let rdy = false;
let last = 0;

addEventListener(
  "touchstart",
  (e) => {
    if (cur === "app" && scrollY === 0 && hasRun && !busy) {
      y0 = e.touches[0].clientY;
      outBox.style.transition = "none";
    }
  },
  { passive: true }
);

addEventListener(
  "touchmove",
  (e) => {
    if (y0 === null) return;
    const d = Math.max(0, (e.touches[0].clientY - y0) * 0.5);
    outBox.style.transform = `scaleY(${1 + d / 300})`;
    ring.style.opacity = String(Math.min(1, d / PULL_THRESHOLD_PX));
    ring.style.transform = `rotate(${d * 4}deg)`;
    const step = Math.floor(d / 12);
    if (step !== last) {
      last = step;
      if (step > 0) tone(300 + step * 40, 0.04, 0.03);
    }
    if (d >= PULL_THRESHOLD_PX && !rdy) {
      rdy = true;
      tone(700, 0.12, 0.06);
    }
    if (d < PULL_THRESHOLD_PX) rdy = false;
  },
  { passive: true }
);

addEventListener("touchend", () => {
  if (y0 === null) return;
  y0 = null;
  outBox.style.transition = "";
  outBox.style.transform = "";
  ring.style.opacity = "";
  ring.style.transform = "";
  const fire = rdy;
  rdy = false;
  last = 0;
  if (fire) run();
});

/* Pointer highlight for liquid glass surfaces */
const GLASS_SEL = "header,.card,input,select,#snd,.idea,#go";
function moveHighlight(e) {
  const target = e.target.closest && e.target.closest(GLASS_SEL);
  if (!target) return;
  const r = target.getBoundingClientRect();
  if (!r.width || !r.height) return;
  target.style.setProperty("--mx", `${((e.clientX - r.left) / r.width) * 100}%`);
  target.style.setProperty("--my", `${((e.clientY - r.top) / r.height) * 100}%`);
}
addEventListener("pointermove", moveHighlight, { passive: true });
addEventListener("pointerdown", moveHighlight, { passive: true });

show();