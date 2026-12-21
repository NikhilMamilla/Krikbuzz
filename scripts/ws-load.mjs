// Fan-out load test. Usage: node scripts/ws-load.mjs <baseUrl> [--clients 50] [--seconds 60] [--match demo]
// Opens N live sockets, records when each ball reaches each socket, and reports the spread between the first and
// last socket to get it, the delay from the ball's own timestamp, and any missed, duplicated or reordered ball.
// Delay from `ts` is only meaningful when this machine's clock matches the server's (always true locally).
import WebSocket from 'ws';

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? '').replace(/\/+$/, '');
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const clients = Number(opt('clients', 50));
const seconds = Number(opt('seconds', 60));
const match = opt('match', 'demo');
if (!base || !(clients > 0) || !(seconds > 0)) {
  console.error('usage: node scripts/ws-load.mjs <baseUrl> [--clients 50] [--seconds 60] [--match demo]');
  process.exit(2);
}
const wsBase = base.replace(/^http/, 'ws');
const LIMIT_MS = 1000;

const perClient = Array.from({ length: clients }, () => ({ seqs: [], problems: [] }));
const arrivals = new Map(); // seq -> { first, last, count, ts }
let opened = 0;
let failedOpen = 0;
const t0 = Date.now();

function connect(i) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${wsBase}/ws?matchId=${encodeURIComponent(match)}`);
    const st = perClient[i];
    ws.on('open', () => { opened++; resolve(ws); });
    ws.on('error', () => { failedOpen++; resolve(null); });
    ws.on('message', (data) => {
      const now = performance.now();
      let m;
      try { m = JSON.parse(data.toString()); } catch { st.problems.push('unparseable message'); return; }
      if (m.type !== 'ball') return;
      const prev = st.seqs[st.seqs.length - 1];
      if (prev !== undefined) {
        if (m.seq === prev) st.problems.push(`duplicate seq ${m.seq}`);
        else if (m.seq < prev) st.problems.push(`reordered: ${m.seq} after ${prev}`);
        else if (m.seq !== prev + 1) st.problems.push(`missed ${prev + 1}..${m.seq - 1}`);
      }
      st.seqs.push(m.seq);
      const a = arrivals.get(m.seq);
      const wall = Date.now();
      if (!a) arrivals.set(m.seq, { first: now, last: now, count: 1, delay: wall - Date.parse(m.ts) });
      else { a.last = now; a.count++; }
    });
  });
}

const pct = (arr, p) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(p * arr.length))] : NaN);
const f = (n) => (Number.isFinite(n) ? n.toFixed(1) : 'n/a');

const sockets = await Promise.all(Array.from({ length: clients }, (_, i) => connect(i)));
console.log(`connected ${opened}/${clients} sockets to ${wsBase}/ws?matchId=${match} (${failedOpen} failed), running ${seconds} s...`);
await new Promise((r) => setTimeout(r, seconds * 1000));
for (const ws of sockets) ws?.close(1000);
await new Promise((r) => setTimeout(r, 500));

// Only balls every connected client could have seen: from the latest first-seq to the earliest last-seq.
const live = perClient.filter((c) => c.seqs.length > 0);
const from = Math.max(...live.map((c) => c.seqs[0]));
const to = Math.min(...live.map((c) => c.seqs[c.seqs.length - 1]));
const common = [...arrivals.entries()].filter(([s, a]) => s >= from && s <= to && a.count === live.length);
const spreads = common.map(([, a]) => a.last - a.first).sort((a, b) => a - b);
const delays = common.map(([, a]) => a.delay).sort((a, b) => a - b);
const problems = perClient.flatMap((c, i) => c.problems.map((p) => `client ${i}: ${p}`));
const incomplete = live.filter((c) => c.seqs.length !== to - c.seqs[0] + 1 && c.seqs[c.seqs.length - 1] < to).length;

console.log(`balls seen by every client: ${common.length} (seq ${from}..${to}) over ${Math.round((Date.now() - t0) / 1000)} s`);
console.log(`spread first->last client  p50 ${f(pct(spreads, 0.5))} ms  p95 ${f(pct(spreads, 0.95))} ms  max ${f(spreads[spreads.length - 1])} ms`);
console.log(`delay from ball ts         p50 ${f(pct(delays, 0.5))} ms  p95 ${f(pct(delays, 0.95))} ms  max ${f(delays[delays.length - 1])} ms`);
console.log(`missed/duplicated/reordered: ${problems.length}${problems.length ? '\n  ' + problems.slice(0, 10).join('\n  ') : ''}`);

const ok = failedOpen === 0 && opened === clients && common.length > 0 && problems.length === 0 && incomplete === 0 && spreads[spreads.length - 1] < LIMIT_MS;
console.log(ok ? `PASS  spread under ${LIMIT_MS} ms, nothing missed, duplicated or reordered` : 'FAIL');
process.exit(ok ? 0 : 1);
