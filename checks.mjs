// checks.mjs
export const SECS = ["schedule", "budget", "checklist"];
export const fmt = n => Math.round(n).toLocaleString("en-IN");
export const rs = n => "₹" + fmt(n);
export const mins = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t); return m ? +m[1] * 60 + +m[2] : NaN; };
export const hm = m => String(Math.floor(m / 60) % 24).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");

export const vMM = d => {
  const a = d && d.assignments;
  if (!a || !a.schedule || !a.budget || !a.checklist) throw new Error("Mastermind returned an incomplete plan.");
  return d;
};

export const vWork = {
  schedule: d => {
    const a = d && Array.isArray(d.schedule) ? d.schedule : null;
    if (!a || !a.length) throw new Error("Schedule was empty.");
    return a.map(x => {
      const m = /(\d{1,2}):(\d{2})/.exec(String(x.time || ""));
      return { time: m ? m[1].padStart(2, "0") + ":" + m[2] : String(x.time || ""), title: String(x.title || x.activity || ""), duration_min: +x.duration_min || 0, owner: String(x.owner || "") };
    });
  },
  budget: d => {
    const b = d && (d.budget && !Array.isArray(d.budget) ? d.budget : d);
    const it = b && b.items;
    if (!Array.isArray(it) || !it.length) throw new Error("Budget had no items.");
    const items = it.map(i => ({ category: String(i.category || ""), amount: +i.amount || 0, percent: +i.percent || 0, note: String(i.note || "") }));
    const s = items.reduce((a, i) => a + i.percent, 0);
    if (s > 0 && s <= 1.5) items.forEach(i => (i.percent = +(i.percent * 100).toFixed(1)));
    return { total: +b.total || 0, contingency: +b.contingency || 0, items };
  },
  checklist: d => {
    const a = d && Array.isArray(d.checklist) ? d.checklist : null;
    if (!a || !a.length) throw new Error("Checklist was empty.");
    return a.map(x => ({ task: String(x.task || ""), days_before: Math.round(+x.days_before) || 0, priority: ["High", "Medium", "Low"].includes(x.priority) ? x.priority : "Medium" }));
  }
};

export const vAdv = d => {
  if (!d || typeof d.approved !== "boolean") throw new Error("Auditor reply was malformed.");
  return {
    approved: d.approved,
    issues: (Array.isArray(d.issues) ? d.issues : []).filter(i => i && SECS.includes(i.section))
      .map(i => ({ section: i.section, problem: String(i.problem || "").slice(0, 300), fix: String(i.fix || "").slice(0, 300) }))
  };
};

/* code checks run before the Devil's Advocate */
export function check(p, inp) {
  const F = [], add = (section, problem, fix) => F.push({ section, problem, fix, src: "code" });
  const b = p.budget, sum = b.items.reduce((a, i) => a + i.amount, 0), ps = b.items.reduce((a, i) => a + i.percent, 0);
  const cont = b.contingency || b.items.filter(i => /conting/i.test(i.category)).reduce((a, i) => a + i.amount, 0);
  if (Math.abs(sum - b.total) > 1) add("budget", "Items sum to " + rs(sum) + " but total is " + rs(b.total), "Adjust items so they sum exactly to " + rs(inp.budgetINR));
  if (Math.abs(b.total - inp.budgetINR) > 1) add("budget", "Total " + rs(b.total) + " differs from budget " + rs(inp.budgetINR), "Set total to exactly " + rs(inp.budgetINR));
  if (Math.abs(ps - 100) > 1) add("budget", "Percentages sum to " + ps.toFixed(1) + ", not 100", "Recalculate each percent from its amount");
  if (cont < inp.budgetINR * .1 - 1) add("budget", "Contingency " + rs(cont) + " is under 10%", "Reserve at least " + rs(inp.budgetINR * .1));
  if (b.items.some(i => !i.category || i.amount <= 0)) add("budget", "A budget line is empty or zero", "Give every line a category and amount");
  let prev = -1;
  p.schedule.forEach((s, i) => {
    const st = mins(s.time);
    if (isNaN(st)) add("schedule", "Row " + (i + 1) + " has invalid time \"" + s.time + "\"", "Use 24h HH:MM");
    else { if (st < prev) add("schedule", "\"" + s.title + "\" at " + s.time + " starts before the previous item ends", "Fix ordering and overlaps"); prev = st + s.duration_min; }
    if (!s.title || !(s.duration_min > 0)) add("schedule", "Row " + (i + 1) + " is missing a title or duration", "Fill every field");
  });
  p.checklist.forEach(c => {
    if (!c.task) add("checklist", "A checklist task is empty", "Remove or fill it");
    if (c.days_before > inp.daysUntilEvent) add("checklist", "\"" + c.task + "\" is due " + c.days_before + " days before but the event is in " + inp.daysUntilEvent, "Use at most " + inp.daysUntilEvent + " days before");
    if (c.days_before < 0) add("checklist", "\"" + c.task + "\" has negative days_before", "Use 0 or more");
  });
  return F.slice(0, 8);
}