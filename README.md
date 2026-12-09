# Triad — 3-Agent AI Event Planner

**Live App:** [https://triad-planner.netlify.app](https://triad-planner.netlify.app) · **Source:** [https://github.com/Irfan-1512/triad](https://github.com/Irfan-1512/triad)

Triad is a solo-built, multi-agent AI event planning web app engineered for realistic Indian celebrations, hackathons, and campus events. Instead of trusting a single LLM pass, Triad orchestrates three specialized agents—**Mastermind**, **Workhorse**, and **Devil's Advocate**—in a live visible feedback loop to produce verified schedules, rupee-accurate budgets (`₹`), and actionable checklists.

## Architecture

```text
[User Brief] ─► Mastermind (600 tokens)
                    │  Splits into schedule, budget & checklist constraints
                    ▼
                Workhorse (1200 tokens) ◄──────────────┐
                    │  Builds INR budget, timeline & tasks   │
                    ▼                                        │ Rejects flaws
             Deterministic Code Checks                       │ (max 2 rounds)
                    │  Verifies sum == budgetINR, 10%        │
                    │  contingency, non-overlapping times    │
                    ▼                                        │
            Devil's Advocate (600 tokens) ───────────────────┘
                    │  Approves when zero flaws remain
                    ▼
          [Verified Schedule, Budget & Checklist]
```
