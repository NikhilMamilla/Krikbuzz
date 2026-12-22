// End-to-end check of predictions. Usage: node scripts/predictions-smoke.mjs <baseUrl> [matchId=demo]
// Signs up throwaway fans, has three of them predict a different bucket for the next over, waits for the over to be
// settled, recomputes the real over runs from /balls with its own copy of the rules, and checks every user's points
// and the leaderboard. Also checks a repeat prediction (409) and a prediction for an over that has started (409).
// Needs a server whose simulator is running. Each run creates 4 throwaway fan accounts. Never prints tokens or passwords.
import { randomBytes } from 'node:crypto';

const base = (process.argv[2] ?? '').replace(/\/+$/, '');
const matchId = process.argv[3] ?? 'demo';
if (!/^https?:\/\//.test(base)) {
  console.error('usage: node scripts/predictions-smoke.mjs <baseUrl> [matchId]');
  process.exit(2);
}
const M = `/api/matches/${encodeURIComponent(matchId)}`;
const BUCKETS = ['0-5', '6-10', '11+'];
const run = randomBytes(4).toString('hex');
let failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, text) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`);
  if (!ok) failed++;
};

async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

// The rules, written out again here on purpose: this script must not share code with the server it checks.
const bucketOf = (runs) => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');
const pointsFor = (predicted, runs) => {
  const gap = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(bucketOf(runs)));
  return gap === 0 ? 10 : gap === 1 ? 3 : 0;
};

async function signup(label) {
  const r = await call('POST', '/api/auth/signup', { body: { email: `pred-${run}-${label}@example.test`, password: randomBytes(12).toString('hex'), name: `Smoke ${label} ${run}` } });
  if (r.status !== 201) throw new Error(`signup ${label} failed: ${r.status}`);
  return { label, token: r.json.token, id: r.json.user.id, name: r.json.user.name };
}

const fans = [];
for (const label of ['A', 'B', 'C', 'D']) fans.push(await signup(label));
const [A, B, C, D] = fans;
const predictors = [[A, '0-5'], [B, '6-10'], [C, '11+']];

// 1. Everyone predicts the next unstarted over. A window can close between reading it and posting, so try again if so.
let target;
let lastResults = [];
for (let attempt = 0; attempt < 5 && !target; attempt++) {
  const w = (await call('GET', `${M}/prediction-window`)).json;
  if (!w || w.over === null) { await sleep(1000); continue; }
  const results = await Promise.all(predictors.map(([f, bucket]) => call('POST', `${M}/predictions`, { token: f.token, body: { innings: w.innings, over: w.over, bucket } })));
  lastResults = results;
  if (results.every((r) => r.status === 201)) target = { round: results[0].json.prediction.round, innings: w.innings, over: w.over };
  else await sleep(500);
}
check(Boolean(target), `three users predicted the next over${target ? ` (round ${target.round}, innings ${target.innings}, over ${target.over + 1})` : ''}`);
if (!target) {
  console.log('last responses:', JSON.stringify(lastResults.map((r) => [r.status, r.json?.code])), '(a 500 usually means migration 0002 has not been applied: run npm run db:migrate)');
  process.exit(1);
}

// 2. Repeat prediction by the same user: 409 and the first one stands.
const repeat = await call('POST', `${M}/predictions`, { token: A.token, body: { innings: target.innings, over: target.over, bucket: '11+' } });
check(repeat.status === 409 && repeat.json?.code === 'ALREADY_PREDICTED', `repeat prediction refused (${repeat.status} ${repeat.json?.code})`);

// 3. Wait for the over to be settled.
const mineOf = async (f) => (await call('GET', `${M}/predictions/me`, { token: f.token })).json.predictions;
const find = (list) => list.find((p) => p.innings === target.innings && p.over === target.over && p.round === target.round);
console.log('waiting for the over to finish (about 15 to 40 s with the default 2.5 s ball interval)...');
const deadline = Date.now() + 180_000;
let settled = false;
while (Date.now() < deadline) {
  const p = find(await mineOf(A));
  if (p && p.status !== 'pending') { settled = true; break; }
  await sleep(2000);
}
check(settled, 'the over was settled');
if (!settled) process.exit(1);

// 4. Prediction for an over that has started: refused.
const late = await call('POST', `${M}/predictions`, { token: D.token, body: { innings: target.innings, over: target.over, bucket: '0-5' } });
// If the target was the last over of an innings, the innings is over by now and INNINGS_NOT_ACTIVE is the right answer.
const inningsNow = (await call('GET', M)).json?.innings;
const lateOk = late.status === 409 && (late.json?.code === 'PREDICTION_LOCKED' || (late.json?.code === 'INNINGS_NOT_ACTIVE' && inningsNow !== target.innings));
check(lateOk, `prediction for an over that already started refused (${late.status} ${late.json?.code})`);

// 5. Recompute the real over from /balls.
const state = (await call('GET', M)).json;
const balls = [];
for (let since = Math.max(0, state.lastSeq - 800); ; ) {
  const page = (await call('GET', `${M}/balls?since=${since}`)).json;
  balls.push(...page.balls);
  if (!page.hasMore) break;
  since = page.nextSince;
}
const over = balls.filter((b) => b.round === target.round && b.innings === target.innings && b.over === target.over);
const legalCount = over.filter((b) => b.legal).length;
const runs = over.reduce((n, b) => n + b.totalRuns, 0);
const complete = legalCount === 6;
console.log(`the over: ${over.length} deliveries, ${legalCount} legal, ${runs} runs (bucket ${bucketOf(runs)}), ${complete ? 'complete' : 'cut short by the end of the innings'}`);

// 6. Every user's result.
for (const [f, bucket] of predictors) {
  const p = find(await mineOf(f));
  const wantStatus = complete ? 'scored' : 'void';
  const wantPoints = complete ? pointsFor(bucket, runs) : 0;
  const ok = p && p.status === wantStatus && p.points === wantPoints && (complete ? p.actualRuns === runs : true);
  check(ok, `${f.name}: predicted ${bucket}, got ${p?.status} ${p?.points} points, actual runs ${p?.actualRuns} (expected ${wantStatus} ${wantPoints})`);
}

// 7. The leaderboard agrees.
const board = (await call('GET', `${M}/leaderboard?limit=100`)).json.leaderboard;
for (const [f, bucket] of predictors) {
  const row = board.find((r) => r.userId === f.id);
  const want = complete ? pointsFor(bucket, runs) : 0;
  check(Boolean(row) && row.points === want && row.score === want, `leaderboard row for ${f.name}: ${row ? `rank ${row.rank}, ${row.points} points` : 'missing'} (expected ${want})`);
}
const ordered = board.every((r, i) => r.rank === i + 1 && (i === 0 || board[i - 1].points >= r.points));
check(ordered, 'leaderboard ranks run 1..n and points never increase down the list');
check(!JSON.stringify(board).includes('@'), 'leaderboard shows no email addresses');

console.log(failed === 0 ? 'PASS  predictions smoke' : `FAIL  ${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
