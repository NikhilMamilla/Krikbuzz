// Does a burst of predictions slow the ball writer? Usage:
//   node scripts/burst-predictions.mjs <baseUrl> [--users 100] [--match demo] [--after-ball 1] [--delay-ms 0] [--seconds 30] [--limit-ms 3000]
// Signs up N throwaway fans, listens to the match socket, and --delay-ms after ball K of an over arrives fires one prediction
// per fan, all at the same moment, for the next over that has not started. The delay moves the burst within the ball
// interval: 0 is just after a ball, about half the interval makes the burst overlap the next ball's write (the hard case). It then keeps listening and reports the gap
// between consecutive balls as a fan's socket sees it. Exit 1 if any gap in the burst window is above the limit.
// To make a local database behave like a far one, run scripts/latency-proxy.mjs in front of it and point the server at it.
// Needs a server whose simulator is running. Creates N throwaway accounts per run. Never prints tokens or passwords.
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? '').replace(/\/+$/, '');
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const users = Number(opt('users', 100));
const match = opt('match', 'demo');
const afterBall = Number(opt('after-ball', 1));
const delayMs = Number(opt('delay-ms', 0));
const seconds = Number(opt('seconds', 30));
const limitMs = Number(opt('limit-ms', 3000));
if (!base || !(users > 0) || !(afterBall >= 1 && afterBall <= 6) || !(delayMs >= 0)) {
  console.error('usage: node scripts/burst-predictions.mjs <baseUrl> [--users 100] [--match demo] [--after-ball 1] [--delay-ms 0] [--seconds 30] [--limit-ms 3000]');
  process.exit(2);
}
const M = `/api/matches/${encodeURIComponent(match)}`;
const run = randomBytes(4).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => (arr.length ? [...arr].sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(p * arr.length))] : NaN);

async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

// 1. Throwaway fans, ten sign-ups at a time.
const fans = [];
for (let i = 0; i < users; i += 10) {
  const batch = await Promise.all(
    Array.from({ length: Math.min(10, users - i) }, async (_, j) => {
      const r = await call('POST', '/api/auth/signup', { body: { email: `burst-${run}-${i + j}@example.test`, password: randomBytes(12).toString('hex'), name: `Burst ${run} ${i + j}` } });
      if (r.status !== 201) throw new Error(`signup failed: ${r.status} ${r.json?.code ?? ''}`);
      return r.json.token;
    }),
  );
  fans.push(...batch);
}
console.log(`signed up ${fans.length} fans`);

// 2. Listen to the room and note when each ball reaches this socket.
const arrivals = []; // { seq, at (ms, monotonic), over, ball, legal }
let trigger;
const triggered = new Promise((r) => { trigger = r; });
let armed = false;
const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=${encodeURIComponent(match)}`);
ws.on('message', (data) => {
  const at = performance.now();
  let m;
  try { m = JSON.parse(data.toString()); } catch { return; }
  if (m.type !== 'ball') return;
  arrivals.push({ seq: m.seq, at, over: m.over, ball: m.ball, legal: m.legal });
  if (armed && m.legal && m.ball === afterBall) { armed = false; trigger(); }
});
await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
await sleep(8000); // a few quiet balls first, as the baseline
armed = true;
console.log(`waiting for ball ${afterBall} of an over, then ${delayMs} ms, then ${users} predictions at once...`);
await triggered;
await sleep(delayMs);

// 3. The burst: the next unstarted over, everyone at the same moment.
const w = (await call('GET', `${M}/prediction-window`)).json;
const t0 = performance.now();
const results = await Promise.all(
  fans.map(async (token) => {
    const started = performance.now();
    const r = await call('POST', `${M}/predictions`, { token, body: { innings: w.innings, over: w.over, bucket: '6-10' } });
    return { status: r.status, code: r.json?.code, ms: performance.now() - started };
  }),
);
const burstDone = performance.now();
const byStatus = {};
for (const r of results) byStatus[`${r.status}${r.code ? ' ' + r.code : ''}`] = (byStatus[`${r.status}${r.code ? ' ' + r.code : ''}`] ?? 0) + 1;
const lat = results.map((r) => r.ms);
console.log(`burst: over ${w.over + 1} of innings ${w.innings}; all ${users} answered in ${(burstDone - t0).toFixed(0)} ms; statuses ${JSON.stringify(byStatus)}`);
console.log(`request time: p50 ${pct(lat, 0.5).toFixed(0)} ms, p95 ${pct(lat, 0.95).toFixed(0)} ms, max ${Math.max(...lat).toFixed(0)} ms`);

// 4. Keep listening, then report the gaps.
await sleep(Math.max(0, seconds * 1000 - (performance.now() - t0)));
ws.close();
const gaps = arrivals.slice(1).map((a, i) => ({ seq: a.seq, gap: a.at - arrivals[i].at, at: a.at }));
const baseline = gaps.filter((g) => g.at < t0).map((g) => g.gap);
const during = gaps.filter((g) => g.at >= t0);
console.log(`gaps before the burst: ${baseline.map((g) => g.toFixed(0)).join(' ')} ms (median ${pct(baseline, 0.5).toFixed(0)})`);
console.log(`gaps after the burst started (${during.length} balls): ${during.map((g) => g.gap.toFixed(0)).join(' ')} ms`);
const worst = Math.max(...during.map((g) => g.gap));
console.log(`largest gap in the burst window: ${worst.toFixed(0)} ms (limit ${limitMs} ms)`);
const ok = during.length > 0 && worst <= limitMs && !(byStatus['500'] > 0);
console.log(ok ? 'PASS  no gap above the limit' : 'FAIL  a gap exceeded the limit (or no balls arrived, or a request failed)');
process.exit(ok ? 0 : 1);
