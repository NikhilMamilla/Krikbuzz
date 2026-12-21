// Reads a match's balls through the public API and checks them against the cricket rules.
// Usage: node scripts/check-invariants.mjs <baseUrl> [matchId=demo]
// Needs the shared package built (npm run build -w @krikbuzz/shared); `npm run check:invariants` does not build it.
import { checkInvariants } from '../packages/shared/dist/index.js';

const base = (process.argv[2] ?? '').replace(/\/+$/, '');
const matchId = process.argv[3] ?? 'demo';
if (!/^https?:\/\//.test(base)) {
  console.error('usage: node scripts/check-invariants.mjs <baseUrl> [matchId]');
  process.exit(2);
}

const balls = [];
let since = 0;
for (;;) {
  const res = await fetch(`${base}/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`, { signal: AbortSignal.timeout(90_000) });
  if (!res.ok) {
    console.error(`GET balls failed: HTTP ${res.status}`);
    process.exit(2);
  }
  const page = await res.json();
  balls.push(...page.balls);
  if (!page.hasMore) break;
  since = page.nextSince;
}

if (balls.length === 0) {
  console.log(`${matchId}: no balls yet, nothing to check`);
  process.exit(0);
}
const problems = checkInvariants(balls);
const first = balls[0].seq;
const last = balls[balls.length - 1].seq;
console.log(`${matchId}: checked ${balls.length} balls (seq ${first} to ${last}), ${problems.length} problem(s)`);
for (const p of problems.slice(0, 20)) console.log(`  ${p}`);
if (problems.length > 20) console.log(`  ... and ${problems.length - 20} more`);
console.log(problems.length === 0 ? 'PASS' : 'FAIL');
process.exit(problems.length === 0 ? 0 : 1);
