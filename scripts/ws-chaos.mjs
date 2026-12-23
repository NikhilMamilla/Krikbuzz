// Reconnect chaos test. Usage: node scripts/ws-chaos.mjs <baseUrl> [--clients 20] [--seconds 120] [--match demo]
// Each client drops its socket at random moments and reconnects with the last seq it saw; some reconnect with a
// deliberately old `since`. Every session must be strictly increasing and contiguous, and each client's merged view must
// have no hole from its first ball to the last one it saw. A ball seen twice must have identical facts; its commentary
// may only improve from the template line to the AI line.
import WebSocket from 'ws';

const args = process.argv.slice(2);
const base = (args.find((a) => /^https?:\/\//.test(a)) ?? '').replace(/\/+$/, '');
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const clients = Number(opt('clients', 20));
const seconds = Number(opt('seconds', 120));
const match = opt('match', 'demo');
if (!base || !(clients > 0) || !(seconds > 0)) {
  console.error('usage: node scripts/ws-chaos.mjs <baseUrl> [--clients 20] [--seconds 120] [--match demo]');
  process.exit(2);
}
const wsBase = base.replace(/^http/, 'ws');
const deadline = Date.now() + seconds * 1000;
const rnd = (n) => Math.floor(Math.random() * n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = { sessions: 0, oldSince: 0, truncated: 0, balls: 0, redelivered: 0, upgraded: 0, refused: 0 };
const problems = [];

function session(st, id, since, ms) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${wsBase}/ws?matchId=${encodeURIComponent(match)}${since === null ? '' : `&since=${since}`}`);
    let hello = null;
    let prev = null;
    const timer = setTimeout(() => ws.close(1000), ms);
    ws.on('message', (data) => {
      const raw = data.toString();
      const m = JSON.parse(raw);
      if (m.type === 'hello') {
        hello = m;
        if (m.truncated) stats.truncated++;
        return;
      }
      if (m.type !== 'ball') return;
      stats.balls++;
      if (prev === null) {
        const expected = hello?.truncated ? hello.firstSeq : since === null ? null : since + 1;
        if (expected !== null && m.seq !== expected && !(since !== null && since >= hello.lastSeq)) problems.push(`client ${id}: session began at ${m.seq}, expected ${expected} (since ${since})`);
      } else if (m.seq !== prev + 1) problems.push(`client ${id}: seq ${m.seq} after ${prev}`);
      prev = m.seq;
      const { commentary, ...facts } = m;
      const known = st.balls.get(m.seq);
      if (known === undefined) st.balls.set(m.seq, { facts: JSON.stringify(facts), commentary });
      else {
        stats.redelivered++;
        if (known.facts !== JSON.stringify(facts)) problems.push(`client ${id}: seq ${m.seq} facts differ between deliveries`);
        else if (JSON.stringify(known.commentary) !== JSON.stringify(commentary)) {
          if (known.commentary?.source !== 'ai' && commentary?.source === 'ai') {
            stats.upgraded++;
            known.commentary = commentary;
          } else problems.push(`client ${id}: seq ${m.seq} commentary changed from ${known.commentary?.source} to ${commentary?.source}`);
        }
      }
      st.last = Math.max(st.last, m.seq);
    });
    ws.on('close', (code) => {
      clearTimeout(timer);
      if (code === 1013) stats.refused++;
      else if (code !== 1000 && code !== 1005 && code !== 1006) problems.push(`client ${id}: closed with ${code}`);
      resolve();
    });
    ws.on('error', () => undefined);
    stats.sessions++;
  });
}

async function client(id) {
  const st = { balls: new Map(), last: -1 };
  while (Date.now() < deadline) {
    let since = st.last >= 0 ? st.last : null;
    if (since !== null && rnd(4) === 0) { since = Math.max(0, since - 1 - rnd(40)); stats.oldSince++; }
    if (since === null && rnd(3) === 0) since = 0;
    await session(st, id, since, 300 + rnd(5000));
    await sleep(rnd(800));
  }
  const seqs = [...st.balls.keys()].sort((a, b) => a - b);
  for (let i = 1; i < seqs.length; i++) if (seqs[i] !== seqs[i - 1] + 1) problems.push(`client ${id}: hole between ${seqs[i - 1]} and ${seqs[i]} in merged view`);
  return seqs.length;
}

console.log(`chaos: ${clients} clients for ${seconds} s against ${wsBase}/ws?matchId=${match}`);
const totals = await Promise.all(Array.from({ length: clients }, (_, i) => client(i)));
console.log(`sessions ${stats.sessions} (old-since ${stats.oldSince}, truncated ${stats.truncated}, refused ${stats.refused}); balls received ${stats.balls}, re-delivered after an old since ${stats.redelivered}`);
console.log(`distinct balls per client: min ${Math.min(...totals)}, max ${Math.max(...totals)}`);
console.log(`commentary lines seen to improve from template to AI: ${stats.upgraded}`);
const kinds = {};
for (const p of problems) {
  const kind = p.replace(/^client \d+: /, '').replace(/\d+/g, 'N');
  kinds[kind] = (kinds[kind] ?? 0) + 1;
}
console.log(`problems: ${problems.length}`);
for (const [kind, count] of Object.entries(kinds)) console.log(`  ${count} x ${kind}`);
if (problems.length) console.log('  first: ' + problems.slice(0, 5).join('\n         '));
const ok = problems.length === 0 && stats.balls > 0;
console.log(ok ? 'PASS  every session contiguous, no holes in any merged view' : 'FAIL');
process.exit(ok ? 0 : 1);
