# Krikbuzz Live

A live cricket match centre for the phone, built for a five-day full-stack challenge. An endless demo match runs all day: one ball about every 2.5 seconds, sent to every open screen at once.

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
The tests use a real Postgres, not mocks. [apps/server/test/contract.test.ts](apps/server/test/contract.test.ts) goes through every endpoint of the problem statement, one after the other.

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

## Feature status
"Live" means there is a recorded run against the live link. "Local" means it passes tests on a development machine and no live run has been recorded yet. Row-by-row evidence: [docs/REQUIREMENTS_CHECKLIST.md](docs/REQUIREMENTS_CHECKLIST.md).

| Feature | State | Evidence |
|---|---|---|
| M1 Auth and roles | Live | `smoke` 10 of 10 and `burst` 50 + 50 on 21 Dec |
| M2 Live feed and scoreboard | Live, with pauses when the free server sleeps | `check:invariants` on 23 Dec: 4,592 balls, 0 problems, median 2.500 s between balls |
| M3 Realtime, 50 clients | Live | `ws:load` on 23 Dec: nothing missed, at most 152 ms between first and last client |
| M3 Reconnect replay | Live | `ws:chaos` on 23 Dec: 750 sessions, 0 problems |
| M4 Predictions and leaderboard | Live | `predictions:smoke` on 23 Dec: all passed |
| M5 Fan chat | Live | `chat:smoke` 11 of 11 on 23 Dec. The rules blocked the abuse in that run; the model is a second check that sometimes answers too late |
| M6 AI commentary | Live | `ask:smoke` on 23 Dec: AI lines on 9 of 10 balls |
| M6 Ask the match | Live | `ask:smoke` on 23 Dec: all passed |
| M7 Screens, scorecard, accessibility | Deployed; checked locally | Checked at 360, 390, 768 and 1280 px with an automated accessibility checker; see [docs/DEVELOPMENT_LOG.md](docs/DEVELOPMENT_LOG.md) |
| Light and dark theme, screens in the address | Local | `theme.test.ts` (contrast in both themes), `route.test.ts`, and every screen looked at in both themes at 320, 375 and 1366 px |
| Good to have: innings highlights | Local | `summary.test.ts`. Deployed; no live run recorded |
| Good to have: two instances with Redis | Not built | The free host runs one instance |
| Bonus: voice Ask | Local, with a simulated recogniser | `voice.test.ts` and a browser run; not yet tried with a real voice |
| Bonus: offline scorecard, installable | Local | `sw.test.ts`, `savedCard.test.ts`, and in Chrome: offline reload, back online, a new build replacing the old one |
| Bonus: wicket notifications | Local | `push.test.ts`, and through Google's real push service: a wicket reached the browser 0.6 s after the ball. Needs the three keys on the live site |

## Known limitations
- **Free hosting: the match stops while the server sleeps.** The host puts the server to sleep after 15 minutes without a request, and no ball is bowled until somebody visits. The pingers have not prevented this: the stored balls show pauses of 1.5 to 10 hours. The first visit then waits about a minute for the server to start, and the match goes on from the last stored ball, with no ball lost or skipped.
- **One instance.** Balls, chat and rate limits live in one process. A second instance needs shared messaging first (ARCHITECTURE.md, section 11).
- **AI commentary runs only while somebody is watching**, and within free daily limits. At other times a ball gets a template line.
- **Ask the match knows a fixed list of lookups.** An unusual question may be refused although the data could answer it. That is the price of never showing an invented number.
- **Moderation is not complete.** The word lists miss new spellings, and no native speaker has reviewed the Hindi and Telugu lists. If the model does not answer in time, a message that passed the rules is shown.
- **Ball history is kept for 7 days**, to fit a free database.
- **Password hashing is set low** (scrypt N=2048) because the free CPU is tiny. Failed logins are limited per email, and the cost can be raised without resetting passwords.
- **Wicket alerts are best effort**: at most one a minute, sent once, dropped after two minutes if the device is off. While the free server sleeps no ball is bowled, so none are sent.
- **Not tested** with a real screen reader or on a real phone. Voice was not tried with a real voice, and notifications not in Firefox, Safari or Edge.

## AI usage log
This section records how AI tools were used, and is kept up to date at each milestone.

- **Planning and design documents** (`docs/`, `ARCHITECTURE.md`): drafted with a general-purpose AI chat assistant, reviewed and decided on by the owner.
- **Implementation**: an AI coding assistant was used to write and test the code of milestones M0 and M1 (scaffold, schemas, server skeleton, migrations, web shell, Dockerfile, CI, authentication and its tests) under the rules in `docs/RULES.md`. Every command and test result reported for each milestone was actually run.
- **Implementation, M2 to M4**: an AI coding assistant wrote and tested the code of these milestones (ball simulator and live feed, WebSocket hub, predictions and leaderboard) under the same rules.
- **Implementation, M5**: an AI coding assistant wrote and tested the M5 code (one-round-trip prediction function and writer pool, the LLM client and `llm:check`, chat moderation, chat API, Chat tab, smoke and load scripts) under the same rules.
- **Implementation, M6**: an AI coding assistant wrote and tested the M6 code (per-feature budgets, the commentary pipeline, Ask the match, innings highlights, the Ask tab and `ask:smoke`) under the same rules.
- **Implementation, M7**: an AI coding assistant wrote and tested the M7 code (scorecard, the reworked screens and their loading, empty, error and offline states, accessibility checks, the contract test file) and drafted this README, `ARCHITECTURE.md`, the requirements checklist and the walkthrough notes, under the same rules.
- **Implementation, bonus features**: an AI coding assistant wrote and tested the code of voice Ask, the offline scorecard and wicket notifications, and updated the documents, under the same rules.
- **Audit and themes**: an AI coding assistant audited the app, fixed the bugs found and added light and dark themes, under the same rules.
- **Runtime LLM providers**: since M5, Google AI Studio, NVIDIA and OpenRouter free models (in that failover order) classify chat messages that pass the moderation rules; the model may only answer blocked or not blocked, and when none answers in time (2.5 s on the live site, 1.5 s by default) the message is allowed. Since M6 they also write commentary lines (each checked against its ball before use, with a template line as the fallback), pick the lookup for unusual "Ask the match" questions (the answer itself is computed and written by the server), and reword the three innings highlights (checked against the facts). With no provider available the app falls back to its own sentences, and only unusual questions get an error.
- The owner reviews the code and is responsible for being able to explain every file.
