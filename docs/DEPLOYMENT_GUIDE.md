# Deployment Guide

Last updated: 2026-12-21. Path chosen: Render free web service plus Supabase free Postgres, both in Singapore, kept awake by external pings. No card, no credits. Required: live link up until 31 Jan and working without us.

## Components
- **App**: one Docker web service on Render (free). Auto-deploy from `main`. Health check path `/api/health`.
- **Database**: Supabase free project, region Singapore. Use the session-mode pooler or direct connection string (not transaction-mode pooling, because we rely on `SELECT ... FOR UPDATE` inside multi-statement transactions). Keep the app pool small.
- **Keep-alive**: at least two independent HTTP pingers hitting `https://<service>/api/health` every 5 minutes: UptimeRobot (free) and a scheduled GitHub Action, optionally cron-job.org as a third. Render's documented rule is that inbound traffic within 15 minutes prevents spin-down.
- **LLM**: keys for Google AI Studio, NVIDIA and OpenRouter set as environment variables.
- **Assets**: the web app is built into the same image and served by the Node service.

## Known free-tier limits and what we do about them
| Limit | Effect | Mitigation |
|---|---|---|
| Sleeps after 15 min with no inbound traffic | Demo stops, first request waits about a minute | Pingers every 5 min; fast boot; simulator resumes from last stored ball |
| 750 instance hours a month | Exactly enough for one service running all month | Run only one Render service for this app |
| Small CPU and 512 MB RAM | Slow password hashing, tight memory | Reads and WS need no token; hashing queued and cost tuned; serialise WS messages once; set Node heap limit below 512 MB |
| Ephemeral disk | Nothing stored locally | Everything in Postgres |
| Bandwidth cap (reported as about 5 GB a month) | WS traffic counts | Small ball messages; no polling loops; no large assets |
| Free services may be restarted by the host | Brief gaps | Resume logic and client reconnects |
| Supabase 500 MB | Database full | 7-day ball retention job, trimmed chat |
| Supabase pauses after a week of inactivity | Not an issue while writes continue every few seconds | Pingers keep the app (and so the writes) running |
| Render may suspend services with unusually high outbound traffic | Database and LLM calls count | Few small queries, batched LLM calls |

Honest residual risks: Render and Supabase can change free terms; pinging a free service is tolerated by the documented rule but disliked by Render staff; a long outage of the pingers lets the service sleep. Mitigations: three pingers, a README note, and a Docker image that moves to any real VM or paid plan quickly if a payment method becomes available.

## Environment variables
See TECH_STACK.md for the list. Set in the Render dashboard; never commit values. `.env.example` lists names with placeholders only. A secret scan runs in CI.

## Release procedure
1. CI green on `main` (typecheck, lint, tests, build, secret scan).
2. Push to `main`; Render builds and deploys. Migrations run on boot and are idempotent.
3. Check `/api/health` returns `{"status":"ok"}` and `/api/health/details` shows database ok, simulator running, last ball age under 3 s.
4. Run the smoke script against the live URL: signup, login, `GET /api/matches`, open WS with `since=0`, receive three balls, post a prediction, post a chat message, ask a question.
5. Record the outcome in DEVELOPMENT_LOG.md.
A deploy restarts the process, so avoid deploying during final verification (27 Dec after 14:00 IST).

## Rollback
Redeploy the previous successful build from the Render dashboard. Migrations are additive; avoid destructive migrations after 25 Dec.

## Before submission
- Open the live link in an incognito window, from a mobile network if possible.
- Confirm all pingers are green and the demo has been running continuously for 24 hours or more.
- Confirm secrets are absent from the repo and its history.
- Confirm test logins in the README work on the live link.
- Put the pinger status pages and database size into DEVELOPMENT_LOG.md for later checks until 31 Jan.
