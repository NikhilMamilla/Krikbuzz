# M5 review: points for the owner

## 1. The per-provider moderation timeout is 1.4 s, not 0.7 s
The plan was 1.5 s in all with a short timeout per provider, so a slow first provider would leave time for the next. Measured on the local server with the real keys: at 0.7 s every call timed out (5 of 5, all three providers). At 1.4 s the warm Google model answered in 0.65 to 0.8 s (3 of 4) and blocked a prompt-injection insult. So the default is now `MODERATION_PROVIDER_TIMEOUT_MS=1400` with the total still 1.5 s. The price: within one call there is no time left to fail over. A provider that keeps timing out is skipped by its breaker after 3 failures (for 30 s), and the next one gets the time. Decision for the owner: keep this, or allow a longer total (for example 2.5 s) and accept slower chat.

## 2. In practice the model is a second net, not a guarantee
Cold starts and free-tier limits mean many checks will be skipped, especially after a quiet period. Skipped checks are counted in `/api/health/details` (`moderation.skipped`). The rules carry the guarantee. A small warm-up call at boot would help the first messages; not built, because it spends free quota on nothing most of the time.

## 3. Hindi and Telugu word lists need a native speaker
The lists in `apps/server/src/chat/rules.ts` were chosen with care (and "chod" alone is deliberately not listed, because "chhod do" is ordinary talk), but nobody who speaks the languages has reviewed them. They will miss spellings and may contain a word with an innocent use I do not know.

## 4. Limits are per instance
The rate limit, the LLM daily budget and the verdict cache live in memory. Render runs one instance, but two overlap during a deploy, so for that minute a user could send up to 10 messages in 10 s, and a restart resets the counts. The event bus is in-process too, so chat reaches only sockets on the instance that accepted it. Multi-instance needs the Redis seam (bonus G1).

## 5. "Arrives within 1 s" is measured from acceptance
With the model on, a message takes up to about 1.6 s from pressing Send to being accepted (the moderation deadline). `chat:smoke` checks that both sockets have it within 1 s of the 201, and prints the time from the request too. If the requirement means 1 s from pressing Send, the moderation deadline would have to drop below 1 s, and the model would almost never answer (see 1).

## 6. The README AI usage log is missing M2 to M4
The log says an AI coding assistant wrote M0 and M1, and I added one line for M5 and updated the runtime-provider line (it said "Not used yet", which became false). M2 to M4 are not mentioned. Rule 8 leaves the wording to you, so I did not write those lines.

## 7. The Chat tab has no component tests
The web workspace has no DOM test library and the rules forbid adding UI libraries, so the tests cover the pure helpers (`chat.test.ts`: merge and order by id, error texts, countdown, scroll check, announcements) and the API client's `Retry-After`. The component behaviour was checked in a browser (DEVELOPMENT_LOG, M5), where one bug was found and fixed: the "too fast" alert stayed after the countdown had ended.

## 8. Small things
- `predictions:smoke` could fail when its target over was the last of an innings: by the time it checked a late prediction, the innings had ended and the answer was `INNINGS_NOT_ACTIVE`. The script now accepts that when the innings has moved on.
- `ws:load --chat-users` posts plain cheers, which skip the model, so a load run does not spend LLM quota.
- The hourly chat trim looks at every match's messages at once. At 2,000 per match that is small; with many busy matches it should move to one match at a time.
- History is public (names and text, never emails), as the contract says. Anyone can read a match's chat without an account.
