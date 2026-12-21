# Krikbuzz Live — Project Context

Last updated: 2026-12-21

## What we are building
A mobile-first, real-time cricket match centre: live scoreboard and ball-by-ball feed over WebSocket, one line of AI commentary per ball, next-over predictions with a live leaderboard, match-scoped fan chat with AI moderation, and "Ask the match" grounded in stored data. Context: Full Stack Developer Round 2 build challenge (AccioJob, India AI Open). Scoring: 50 percent project (automated tests on the live link) plus 50 percent a 20-minute AI-led walkthrough of the code, ranked within the level.

## Rules of the challenge (from the portal)
- Solo, 5 days, any stack, any AI tool, but the owner must understand every line shipped.
- Public GitHub repo created after 21 Dec 12 AM, commits across the days, no secrets in the repo or its history.
- Live link must work without us and stay up until 31 Jan.
- README.md (setup, `.env.example`, test logins, feature status, AI usage log) and ARCHITECTURE.md (diagram, data model, trade-offs) at the repo root.
- Required endpoints and names kept exactly (see API_CONTRACT.md).
- Mandatory items count only if they work on the live link.
- Walkthrough will ask: how a reconnecting fan gets missed balls, how the AI is stopped from inventing stats, what breaks first at 100,000 fans.

## Deadline
Submission **Sun 27 Dec 2026, 23:59 IST**; links lock once submitted. Internal freeze 14:00, target submit 18:00.

## Constraints and decisions that shape everything
- Backend: TypeScript on Node (owner can explain it). Postgres. React PWA.
- Budget: no card and no credits, so free tiers only: Render free + Supabase free + external pings (DECISION D18). Free-tier risks are tracked in DEPLOYMENT_GUIDE.md.
- AI: NVIDIA, Google AI Studio, OpenRouter free models; commentary batched and viewer-gated (D9).
- Bonus targets: G2 summary, voice Ask, PWA offline scorecard, wicket push; G1 skipped (free host cannot run two instances).

## Roles
- Product owner and final decision maker: the user.
- Technical lead and planner: maintains these docs, writes milestone prompts, reviews results.
- Implementation engineer: inspects the code, implements, tests, reports, and may propose better designs, which are judged on merit (DECISION_LOG.md, "Change process").

## Source-of-truth rule
Docs live in `docs/` (and `ARCHITECTURE.md` at the root). If code and docs disagree, fix whichever is wrong in the same change.

| File | Purpose |
|---|---|
| `ARCHITECTURE.md` (root) | System design, data model, data flow, trade-offs |
| docs/TECH_STACK.md | Technology choices and free-tier facts |
| docs/API_CONTRACT.md | Required and own endpoints, message shapes |
| docs/REQUIREMENTS_CHECKLIST.md | Weights, requirements, acceptance tests, status |
| docs/TESTING_STRATEGY.md | Test layers, evaluator-scenario simulations |
| docs/DEPLOYMENT_GUIDE.md | Hosting, limits, release and verification |
| docs/DECISION_LOG.md | Decisions and open questions |
| docs/DEVELOPMENT_LOG.md | Schedule, risks, progress |
| docs/WALKTHROUGH_NOTES.md | Material for the walkthrough |
| docs/prompts/ | Milestone prompts, kept for the record |

## Glossary
- **Ball / delivery**: one bowl, legal or not. **Legal ball**: counts toward the over (not a wide or no-ball).
- **Seq**: per-match strictly increasing ball number.
- **Round**: counter that increments after each pair of innings in the demo loop.
- **Over index**: zero-based index of the over being bowled; overs string `4.3` means 4 overs plus 3 legal balls.
- **Bucket**: runs-in-over range `0-5`, `6-10`, `11+`.
