# Krikbuzz Live

A live cricket match centre for the phone, built for a five-day full-stack challenge. An endless demo match runs all day: one ball about every 2.5 seconds, sent to every open screen at once.

Built by **Nikhil Mamilla** with AI tools: see [who did what](#who-did-what).

**Live: https://krikbuzz-live-3plp.onrender.com** (free hosting: if it has been asleep, the first load can take a minute; the page says so and carries on by itself)

- **Without an account**: live score, ball-by-ball feed with commentary, full scorecard, and "Ask the match", which answers questions from the stored balls.
- **With an account** (sign up, or use a [test login](#test-logins)): predict the runs in the next over, climb the leaderboard, chat with other fans, and get a notification when a wicket falls.
- **On a phone**: install it from the browser menu. Without a network it still opens and shows the last scorecard it saw, with the time.

How it works and why: [ARCHITECTURE.md](ARCHITECTURE.md), with a diagram. TypeScript throughout: Node 22, Fastify, `ws` and PostgreSQL on the server, React and Tailwind in the browser, checked by the same zod schemas on both sides. Endpoints and message shapes: [docs/API_CONTRACT.md](docs/API_CONTRACT.md).

## Test logins
Public on purpose: evaluators need an admin. The login screen offers both with one tap.

| Role | Email | Password |
|---|---|---|
| admin | `admin@krikbuzz.test` | `KrikAdmin2026!` |
| fan | `fan@krikbuzz.test` | `KrikFan2026!` |

They are created at boot when `SEED_USERS=true`. Signing up always creates a `fan`. A seeded account is left alone on later boots unless its configured password changes; then its password and role are reset.

## Setup
You need Node 22 (see `.nvmrc`), npm 10 or newer, and Docker for a local Postgres (or any Postgres 14+ you can reach).

```bash
git clone https://github.com/NikhilMamilla/Krikbuzz.git && cd Krikbuzz
npm install
cp .env.example .env              # then set the two database URLs below; never commit .env
docker compose up -d db           # local Postgres on localhost:5433
npm run db:migrate                # creates the schema; safe to repeat
npm run dev                       # open http://localhost:5173 (the API is on :3000)
```

In `.env`, for the Docker database (local development values only):
```
DATABASE_URL=postgres://postgres:postgres@localhost:5433/krikbuzz
DATABASE_URL_TEST=postgres://postgres:postgres@localhost:5433/krikbuzz_test
```
Everything else works as it is in `.env.example`; change `JWT_SECRET` anywhere other than your own machine. No AI key is needed: without one, commentary uses template lines, chat moderation uses its rules, and Ask still answers the common questions.

With another Postgres, use a direct or session-mode connection. Transaction-mode pooling is not supported.

To run the production build in Docker:
```bash
docker build -t krikbuzz-live .
docker run -p 3000:3000 -e DATABASE_URL=... -e JWT_SECRET=<32+ characters> -e SEED_USERS=true \
  -e ADMIN_EMAIL=... -e ADMIN_PASSWORD=... -e FAN_EMAIL=... -e FAN_PASSWORD=... krikbuzz-live
```
The image runs as a non-root user, applies migrations on boot and listens on `$PORT`. Inside a container `localhost` is the container itself, so use `host.docker.internal` to reach a database on your machine.

### Environment variables
Every variable is in [.env.example](.env.example) with a comment. The server checks them at start and stops with a clear message if one is wrong.

| Group | Variables |
|---|---|
| Required | `DATABASE_URL`, `JWT_SECRET` (32 or more characters) |
| Server | `NODE_ENV`, `PORT`, `LOG_LEVEL`, `RUN_MIGRATIONS`, `TRUST_PROXY` |
| Database pools | `DB_POOL_MAX` (requests), `DB_WRITER_POOL_MAX` (only the ball writer) |
| Tests | `DATABASE_URL_TEST` (a throwaway database, created if missing) |
| Login | `JWT_EXPIRES_DAYS`, `SCRYPT_*`, `HASH_*`, `AUTH_RATE_*` |
| Test logins | `SEED_USERS`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `FAN_EMAIL`, `FAN_PASSWORD` |
| Match simulator | `SIM_ENABLED`, `SIM_TICK_MS` |
| WebSocket limits | `WS_*` |
| Predictions, chat, Ask | `PREDICTION_RATE_PER_MIN`, `CHAT_RATE_*`, `MODERATION_*`, `ASK_*` |
| AI providers (all optional) | `LLM_PROVIDERS`, and per provider `*_API_KEY`, `*_MODEL`, `*_COMMENTARY_MODEL`, `*_BUDGET`; `LLM_DAILY_BUDGET`, `LLM_PROVIDER_TIMEOUT_MS`, `COMMENTARY_*` |
| Wicket notifications (optional) | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`; without them the feature is hidden |

Choose model names with `npm run llm:check`, which lists what each key can call and tries the configured model. Make a pair of notification keys with `npx web-push generate-vapid-keys`.

### Trying the bonus features
- **Voice**: in the Ask tab press the microphone and ask, for example, "Who is the top scorer?". "Read answers aloud" is next to it. The buttons are hidden in browsers that cannot do it. In Chrome the recording is turned into text by the browser maker's own service, not by this server.
- **Offline scorecard**: open the live link, wait a few seconds, switch the network off and reload.
- **Wicket alerts**: log in, open the Live tab, press "Turn on wicket alerts", then "Send me a test notification" (no need to wait for a wicket). **On an iPhone or iPad, add the page to the home screen first and open it from there**; Safari offers notifications only to installed apps.

The last two need a production build (`npm run build`, then `node --env-file=../../.env dist/main.js` inside `apps/server`, http://localhost:3000); `npm run dev` runs without the service worker.

## Tests and checks
```bash
npm test                 # all tests; needs Postgres running (DATABASE_URL_TEST)
bash scripts/check.sh    # typecheck, lint and all tests, stopping at the first failure
npm run build            # production build
```
There are 1,175 tests (43 shared, 948 server, 184 web, on 26 Dec). They use a real Postgres, not mocks. [apps/server/test/contract.test.ts](apps/server/test/contract.test.ts) goes through every endpoint of the problem statement, one after the other.

Against a running server, local or live (each script prints PASS or FAIL per check):

| Command (add `-- <url>`) | What it checks | Leaves behind |
|---|---|---|
| `npm run smoke` | Health, signup, login, roles, 50 sockets | 1 account |
| `npm run ws:load` | 50 clients for 60 s: every ball to every client, and the time between first and last | nothing |
| `npm run ws:chaos` | Clients that keep dropping and reconnecting for 120 s: no gap, no duplicate | nothing |
| `npm run check:invariants` | Every stored ball: numbering, score, overs, run rate | nothing |
| `npm run predictions:smoke` | Three fans, three buckets, points and leaderboard after a real over | 4 accounts |
| `npm run chat:smoke` | Delivery, 422 for abuse, 429 for the sixth message | 3 accounts, 6 messages |
| `npm run ask:smoke` | Answers compared with the ball list, refusals, share of AI commentary | nothing |
| `npm run burst` | 50 signups, then 50 logins, all at once | 50 accounts |

`npm run burst:predictions` and `npm run latency:proxy` measure whether a crowd of predictions delays the next ball; their options are at the top of each file in `scripts/`.

### Checked by hand
On 26 Dec, on the live link, on a phone and on a laptop (incognito window):

- watching without an account, then signup, logout and login (fan and admin)
- scorecard, a prediction, a chat message, typed and spoken questions
- light and dark theme, install to the home screen, a test wicket notification
- network off (the page says Offline and keeps the score), network on again (it catches up), and a reload with no network (saved scorecard)

### Measured under load
50 sockets that all ask for the whole 2,000-ball replay at once did not all get a `hello` within 10 s on the live server. A bigger in-memory ring alone made it worse; sending replays 50 balls per turn fixed it. In a container limited to 10% of a CPU: 600 of 600 hellos in time, against 44 of 600 before. On the live link afterwards: 50 of 50 in 1.2 s (26 Dec). Details: D46 in [docs/DECISION_LOG.md](docs/DECISION_LOG.md).

## Feature status
"Live" means there is a recorded run against the live link. "Local" means it passes tests on a development machine and no live run has been recorded yet. Row-by-row evidence: [docs/REQUIREMENTS_CHECKLIST.md](docs/REQUIREMENTS_CHECKLIST.md).

| Feature | State | Evidence |
|---|---|---|
| M1 Auth and roles | Live | `smoke` 10 of 10 on 26 Dec; `burst` 50 + 50 on 21 Dec |
| M2 Live feed and scoreboard | Live, with pauses when the free server sleeps | `check:invariants` on 26 Dec: 99,332 balls, 0 problems, median 2.500 s between balls |
| M3 Realtime, 50 clients | Live | `ws:load` on 26 Dec: 50 clients, nothing missed, at most 76 ms between first and last client. 26 Dec: 50 full replays at once, every `hello` within 1.2 s |
| M3 Reconnect replay | Live | `ws:chaos` on 26 Dec: 740 sessions, 0 problems |
| M4 Predictions and leaderboard | Live | `predictions:smoke` on 26 Dec: all passed |
| M5 Fan chat | Live | `chat:smoke` 11 of 11 on 26 Dec. The rules blocked the abuse in that run; the model is a second check that sometimes answers too late |
| M6 AI commentary | Live | `ask:smoke` on 26 Dec: AI lines on 12 of 12 balls |
| M6 Ask the match | Live | `ask:smoke` on 26 Dec: all passed |
| M7 Screens, scorecard, accessibility | Live | By hand on a phone and a laptop on 26 Dec. At 360, 390, 768 and 1280 px with an automated accessibility checker (local) |
| Light and dark theme, screens in the address | Live | By hand on 26 Dec; `theme.test.ts` (contrast in both themes), `route.test.ts` |
| Good to have: innings highlights | Live | `/api/health/details` on 26 Dec counts stored summaries; `summary.test.ts` |
| Good to have: two instances with Redis | Not built | The free host runs one instance |
| Bonus: voice Ask | Live | A spoken question on a phone on 26 Dec; `voice.test.ts` |
| Bonus: offline scorecard, installable | Live | Offline reload and home screen install on a phone on 26 Dec; `sw.test.ts`, `savedCard.test.ts` |
| Bonus: wicket notifications | Live | Test notification received on a phone on 26 Dec; in local runs a real wicket reached the browser 0.6 s after the ball; `push.test.ts` |

## Known limitations
- **Free hosting: the match stops if the server sleeps.** The host puts the server to sleep after 15 minutes without a request. An uptime monitor and a scheduled job ping it. Stored balls from 22 and 23 Dec show pauses of 1.5 to 10 hours; a check on 26 Dec found no newer ones. After a sleep the first visit waits about a minute, and the match goes on from the last stored ball.
- **One instance.** Balls, chat and rate limits live in one process. A second instance needs shared messaging first (ARCHITECTURE.md, section 11).
- **Right after a deploy, replays can be slower.** If the old and new server overlap while somebody is watching, the new one can lose its in-memory balls. Reconnects are then read from the database for up to about 80 minutes. In a test without the memory, at 10% of a CPU, 41 to 46 of 50 simultaneous full replays got their `hello` within 10 s.
- **AI commentary runs only while somebody is watching**, and within free daily limits. At other times a ball gets a template line.
- **Ask the match knows a fixed list of lookups.** An unusual question may be refused although the data could answer it. That is the price of never showing an invented number. "Who won the previous match?" gives the margin only when the side batting first won.
- **Moderation is not complete.** The word lists miss new spellings, and no native speaker has reviewed the Hindi and Telugu lists. If the model does not answer in time, a message that passed the rules is shown.
- **Ball history is kept for 7 days**, to fit a free database.
- **Password hashing is set low** (scrypt N=2048) because the free CPU is tiny. Failed logins are limited per email, and the cost can be raised without resetting passwords.
- **Wicket alerts are best effort**: at most one a minute, sent once, dropped after two minutes if the device is off. While the server sleeps no ball is bowled, so none are sent.
- **Not tested** with a real screen reader, or across many devices and browsers: the hand checks used one phone and one laptop.

## Who did what
Krikbuzz Live was built by Nikhil Mamilla, who owns the project, working with AI tools.

| Nikhil Mamilla | AI tools |
|---|---|
| Set the constraints: TypeScript on Node, free tiers only, no card | Drafted the plan, architecture and design documents |
| Made the product decisions, including the hosting and which bonus features to build | Wrote the code and its tests |
| Set up GitHub, Supabase, Render, the uptime monitor and the AI keys, and deployed | Audited the app and fixed the faults found |
| Chose the colour design for both themes | Built the themes from that design |
| Ran the checks against the live link, tested on a phone and a laptop, and decided what shipped | Measured the load problems, fixed them, and drafted this README |

## AI usage log
How AI tools were used, kept up to date at each milestone.

- **Planning and design** (`docs/`, `ARCHITECTURE.md`): an AI chat assistant drafted the documents and the task descriptions, and reviewed the coding assistant's reports; the owner decided.
- **Implementation**: an AI coding assistant wrote and tested the code of every part: scaffold and authentication (M0, M1), simulator, realtime, predictions and leaderboard (M2 to M4), chat and moderation (M5), AI commentary, Ask the match and highlights (M6), screens and accessibility (M7), the bonus features, the audit and themes, and the fix for replays under load. It worked under the rules in `docs/RULES.md`; the test results recorded in the logs come from runs that were actually made.
- **Runtime LLM providers**: since M5, Google AI Studio, NVIDIA and OpenRouter free models (in that failover order) classify chat messages that pass the moderation rules; the model may only answer blocked or not blocked, and when none answers in time (2.5 s on the live site, 1.5 s by default) the message is allowed. Since M6 they also write commentary lines (each checked against its ball before use, with a template line as the fallback), pick the lookup for unusual "Ask the match" questions (the answer itself is computed and written by the server), and reword the three innings highlights (checked against the facts). With no provider available the app falls back to its own sentences, and only unusual questions get an error.
- The owner is responsible for the project and for explaining how it works.
