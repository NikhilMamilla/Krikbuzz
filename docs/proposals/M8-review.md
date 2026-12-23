# M8 (bonus) review notes

Choices the prompt did not ask for in these words, for the owner to accept or change.

## 1. Two endpoints that are not in the original contract
`GET /api/push/key` gives the browser the public key, and `null` tells the page to hide the feature. `POST /api/push/test` is the "send me a test notification" button. Both are marked as ours in `docs/API_CONTRACT.md`.

## 2. Ten browsers per user, not one
The public fan login is shared by everybody who tries the app, so one account can hold several browsers. The eleventh replaces the oldest. The limits of 20 subscribes and 5 tests a minute are per user too, so two people on the shared login share them.

## 3. A failed wicket message is not sent again
A wicket is old news after two minutes. For the same reason the push service is told to drop the message after 120 s.

## 4. Logging out turns alerts off in that browser
Alerts are for logged-in users, and the next person at a shared computer should not get them. The browser gives up its subscription; the server deletes its row when the push service says it is gone.

## 5. The offline copy holds only the scorecard
The prompt rules out storing chat, predictions and login. The ball feed is not stored either: a list of old balls without its beginning says less than the scorecard.

## 6. One new dependency
`web-push` (with its types): it encrypts the message and signs the request as the push services demand. Writing that ourselves would be a poor place to save a dependency. It was already chosen in `docs/TECH_STACK.md`.

## 7. Open points
- **The live server still falls asleep.** The stored balls show pauses of 1.5 to 10 hours. While it sleeps there is no ball, so no wicket and no notification. Check that the uptime monitor points at the live address and that the repository variable `LIVE_URL` is set.
- **The local test database is never emptied.** After five milestones it holds 61,071 matches and 1.7 million balls (558 MB). `GET /api/matches` returns every match, and one contract test timed out on that call; it passed when run alone. A fresh database avoids it; the live database is not affected. Suggested: drop `krikbuzz_test` and let the tests create it again.
- One look on a real phone: voice, install, a wicket alert with the page closed.
