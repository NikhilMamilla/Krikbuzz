# M6 review: points for the owner

## 1. Please look up the real free limits
The budgets assume about 500 requests a day on Google and 50 on OpenRouter. These are guesses from public reports; Google AI Studio shows the real number for this account under Rate limits. If the limit is lower, calls end in 429, the model is paused and balls keep their template lines, so nothing breaks, but fewer lines are AI. Change `GOOGLE_BUDGET` in the Render dashboard; no code change is needed.

With the numbers as they are, one day covers about 300 / 60 = 5 hours of watched commentary on Google and 2 more on NVIDIA. Summaries have 35 calls a day over the three providers, about 3 hours of watched play; after that the highlights use our own sentences.

## 2. A separate commentary model is possible but not set
- The Gemma 4 models are listed for the key, but every try in three rounds ended in 503 or a timeout, so they are not used.
- `gemini-3.5-flash-lite` returned valid JSON and 22 to 23 of 24 usable lines in about 2 s, a little faster than the configured model. Setting `GOOGLE_COMMENTARY_MODEL=gemini-3.5-flash-lite` would probably give commentary a daily quota of its own. "Probably" because I cannot see the quotas.

Decision for the owner: set it after checking both limits in AI Studio.

## 3. The breaker is per provider and feature, the 429 pause per model
Moderation gives up after about 2 s and a commentary batch may take 15 s. With one breaker per provider, moderation timeouts would switch commentary off, and the other way round. A 429 is about the model's quota, so it stops every feature on that model.

## 4. A guard that was not asked for
D45 lets the model choose a lookup. It could still answer "How is Kohli doing?" with a valid player of this match. So a player, team or over the model names must also appear in the question; otherwise the question is refused.

## 5. The word lists refuse some good lines
The checks for invented details are word lists. In the trials the configured Google model had 1 to 3 of 24 lines refused, the NVIDIA model about 10 (it invents shots). A refused line costs nothing: the template stays. Making the lists looser risks invented details; I only allowed phrases seen in real replies that are certainly true ("unable to score" on a dot).

## 6. Highlights: "key over" is the most expensive over
The design said "key over or partnership". I took the over with the most runs, because "key" is an opinion and this is a fact. If the owner prefers the biggest partnership, it needs one more query.

## 7. A failed call is not repeated for the same balls
If a commentary call fails, the balls keep their template lines and the next call waits 10 s (doubling to 5 minutes). A summary is stored once: if no model answers within 15 s, the innings keeps our own sentences for good.

## 8. Known limits
- Planned lines, budgets and remembered question routes are in memory per instance. A restart resets the daily counts, so a day with many deploys can go over the free limit; the 429 pause is the safety net.
- Planning ahead works because the match is simulated. With a real feed all AI lines would arrive as late upgrades.
- The Ask and Live tabs have tests for their pure helpers only; the components were checked in a browser. Same reason as in M5: no DOM test library.
- `docs/REQUIREMENTS_CHECKLIST.md` still says NOT STARTED for M1, M3 and M4, although they are built and live. I changed only the M6 rows; the others should be set from the live checks.
