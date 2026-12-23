# M7 review notes

Choices the prompt did not ask for in these words, for the owner to accept or change.

## 1. The score is on every screen
The prompt asks for the score to stay visible while the feed scrolls. It now stays visible on Predict, Chat and Ask too, because those are the moments when a fan wants to know it. The page therefore holds one live connection for all tabs.

## 2. Login is a screen of its own
Before, the login form stood above the match. A first visitor should see the match first, so login opens on request, and Predict and Chat say what it adds.

## 3. A fifth item in the navigation
Scorecard became a tab of its own. Inside the Live tab it would have pushed the feed out of sight on a phone. Five items still leave 44 px targets at 360 px.

## 4. Gaps worth closing before submission
- Live runs that are not recorded yet: `check:invariants` and `ws:chaos` (these leave nothing behind), and `predictions:smoke` (creates 4 accounts). With them, all rows of M2, M3 and M4 can become VERIFIED DEPLOYED.
- One look on a real phone, with the keyboard open in Chat, and one with its screen reader on.
- The Hindi and Telugu word lists have still not been read by a native speaker.

## 5. No component tests
The logic of the screens is tested as plain functions. The screens themselves were checked by hand in a browser. Component tests would need a new dependency, which was not asked for.
