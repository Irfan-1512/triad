# Triad – AI event planner

Enter event type, date, budget and guests. Three AI agents (Mastermind, Workhorse, Devil's Advocate) build a schedule, budget and checklist. The Devil's Advocate rejects flawed work and the loop is shown live.

## Run locally

1. Install Node 20+ and the Netlify CLI: `npm i -g netlify-cli`
2. Create a file named `.env` in the project root: `GROQ_API_KEY=your_key_here` (free key at console.groq.com)
3. Run `netlify dev` and open http://localhost:8888
   (Do not open index.html directly or use Live Server. The function only exists under `netlify dev`.)

## Test

`npm test` (Node's built-in runner, no packages)

## Deploy to Netlify

1. Push the repo to GitHub (`.env` must be in `.gitignore`).
2. In Netlify: Add new site → Import from Git → pick the repo. No build command, publish directory `.`
3. Site configuration → Environment variables → add `GROQ_API_KEY`.
4. Trigger a redeploy so the function sees the variable.
5. Open the live URL, tick "Show Devil's Advocate in action" and press Plan my event.

## Notes

- The page calls `/.netlify/functions/agent`. The route `/api/agent` also works once deployed.
- Netlify's default function timeout is 10 s. Each call takes a few seconds on Groq. If you see timeouts, raise it in Site configuration → Functions.
- Stack: plain HTML/CSS/vanilla JS, one Netlify function, Groq (`llama-3.3-70b-versatile`). No frameworks.
