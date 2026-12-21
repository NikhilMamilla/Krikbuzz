# Project Rules (binding for every contributor and every tool)

These rules override convenience. If a task seems to need breaking one, stop and ask the owner. Re-read this file at the start of every milestone.

## A. Attribution and commits (the owner's hardest rule)
1. **No co-author lines, ever.** No `Co-Authored-By:` trailer, no `Signed-off-by` for any tool, no "Generated with ...", "Created by ..." or similar text in any commit message, tag, release note, PR text, issue, code comment or file header.
2. **Commits are authored only by the owner's git identity.** Use the configured `user.name` and `user.email`. Never change them, never add a second author, never create bot or tool identities, never use `--author`.
3. **No tool or vendor names in commit messages, code, comments, identifiers, file names, folder names, config committed to the repo, or CI.** Describe changes by what they do.
4. **Tool-specific local files stay out of Git.** Local assistant instruction files and settings directories are excluded through `.git/info/exclude` (local to this clone, not committed, not visible in the repo). Never add them to `.gitignore`, never `git add -f` them, never commit them.
5. **Commit style:** small logical commits, imperative subject under 72 characters ("Add ball sequencing transaction"), optional body explaining why. One concern per commit. Commit at least once every working day; keep the history honest and chronological.
6. **History is append-only:** no squash, no rebase of pushed commits, no force-push, no amending after push, no deleting branches that hold work. Never rewrite history to remove something; if a secret leaked, rotate it and tell the owner.
7. The local `commit-msg` and `pre-commit` hooks enforce items 1, 3 and 4. Never bypass them (`--no-verify` is forbidden).

## B. Honesty requirement of the challenge (not optional)
8. The organisers require a truthful **"AI usage log"** section in the root `README.md`, and say any AI tool may be used if the owner understands every line. That one section is the only place where AI assistance is described. It must stay accurate: never write text claiming no AI was used, and never write it in a way meant to mislead the reviewers. The owner decides its exact wording; do not delete or falsify it.
9. The owner must be able to explain every file in the walkthrough. Prefer simple, readable code over clever code. After each milestone, update `docs/WALKTHROUGH_NOTES.md` with what was built and where.

## C. Secrets and safety
10. **No secrets in the repo or its history**, including examples, tests, docs, logs and screenshots. Only `.env.example` with placeholder names. Real keys live in a local `.env` (git-ignored) and in the host's environment settings.
11. Never print, log or paste a key, token or password, in output, errors or commit messages. Passwords are never logged or returned. If something looks like a leaked secret, stop and tell the owner.
12. Never run destructive commands (dropping the production database, force-push, deleting files outside the repo) without explicit owner approval.

## D. Contract and scope
13. **Required endpoints, paths, message shapes and field names are fixed** by `docs/API_CONTRACT.md` and the problem statement. Never rename or reshape them. Extra fields are fine; changed or removed ones are not.
14. **Mandatory requirements (M1 to M7) beat everything else.** No bonus work until the mandatory items work on the live link.
15. Work on one milestone at a time. Do not build ahead. Do not add features, services or dependencies that were not asked for without a one-line reason in the report.
16. Do not silently deviate from the docs. If a design is wrong, write a proposal in `docs/proposals/` and say so in the report; the owner approves changes to `docs/DECISION_LOG.md`.

## E. Quality gate (nothing is "done" without evidence)
17. Never claim something works unless it was actually run. Report the exact commands and results, including failures.
18. A milestone is done only when typecheck, lint and tests pass, the behaviour was exercised, and docs and the development log were updated.
19. Tests use a real Postgres for database behaviour. Do not mock the database to make a test pass. Do not weaken or delete a test to get green.
20. The live deployment must work in a fresh incognito window with no account, with read endpoints and the WebSocket available without login.

## F. AI features
21. AI output must never block or break the live feed. Every AI call has a timeout, a fallback and a budget.
22. Commentary uses only the data of its own ball. "Ask the match" answers only from stored data, never invents a number, and refuses what the data cannot answer.
