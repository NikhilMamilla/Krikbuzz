// End-to-end check of "Ask the match" and AI commentary. Usage: node scripts/ask-smoke.mjs <baseUrl> [matchId=demo]
//  1. asks common questions and checks every number in the evidence against a separate count from GET .../balls. Balls
//     keep coming, so an answer must be exactly right for one of the balls bowled between asking and answering;
//  2. asks questions the data cannot answer and expects the fixed refusal;
//  3. asks one unusual question that needs a model (answered, or 503 AI_UNAVAILABLE when no provider answers);
//  4. watches the feed over a WebSocket for 30 s, reports how many of those balls carry AI commentary, and checks that
//     GET .../balls returns the same lines as the socket showed. With no provider the share is 0 and that is not a failure.
// No account is needed. About 45 seconds; asks fewer than 20 questions a minute, and waits when it is told to.
import WebSocket from 'ws';

const base = (process.argv[2] ?? '').replace(/\/+$/, '');
const matchId = process.argv[3] ?? 'demo';
if (!/^https?:\/\//.test(base)) {
  console.error('usage: node scripts/ask-smoke.mjs <baseUrl> [matchId]');
  process.exit(2);
}
const M = `/api/matches/${encodeURIComponent(matchId)}`;
const WATCH_MS = 30_000;
let failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (ok, text) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`);
  if (!ok) failed++;
};
const get = async (path) => (await fetch(base + path, { signal: AbortSignal.timeout(30_000) })).json();

async function ask(question) {
  for (;;) {
    const res = await fetch(`${base}${M}/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question }), signal: AbortSignal.timeout(30_000) });
    if (res.status !== 429) return { status: res.status, json: await res.json().catch(() => ({})) };
    await sleep(1000 * Number(res.headers.get('retry-after') ?? 5));
  }
}

// ---- a scorecard counted here, from the raw fields of the balls ----
const sum = (list, f) => list.reduce((a, b) => a + f(b), 0);
const legal = (list) => list.filter((b) => b.extra.type !== 'wide' && b.extra.type !== 'no_ball').length;
const overs = (n) => `${Math.floor(n / 6)}.${n % 6}`;
const round2 = (x) => Math.round(x * 100) / 100;
const groups = (list, key) => Object.entries(Object.groupBy(list, key));
const total = (list) => sum(list, (b) => b.runsBat + b.extra.runs);
const charged = (list) => sum(list, (b) => b.runsBat + (b.extra.type === 'wide' || b.extra.type === 'no_ball' ? b.extra.runs : 0));
const credited = (list) => list.filter((b) => b.wicket && b.wicket.kind !== 'run_out').length;

// Each question: what the evidence must hold, worked out from the balls up to one moment. `m` = the balls of this match,
// `i` = the balls of the innings being played, `prev` = the balls of the match before.
const QUESTIONS = [
  ['What is the score?', ({ i }) => ({ Runs: total(i), Wickets: i.filter((b) => b.wicket).length, Overs: overs(legal(i)) })],
  ['What is the run rate?', ({ i }) => ({ 'Run rate': legal(i) ? round2((total(i) * 6) / legal(i)) : 0 })],
  ['Who is the top scorer?', ({ m }) => {
    const all = groups(m, (b) => b.batter).map(([name, l]) => ({ name, runs: sum(l, (b) => b.runsBat), balls: l.filter((b) => b.extra.type !== 'wide').length }));
    const best = all.sort((x, y) => y.runs - x.runs || x.balls - y.balls)[0];
    return { 1: `${best.runs} (${best.balls})` };
  }],
  ['Who has the most wickets?', ({ m }) => {
    const all = groups(m, (b) => b.bowler).map(([, l]) => ({ w: credited(l), r: charged(l), n: legal(l) }));
    const best = all.sort((x, y) => y.w - x.w || x.r - y.r || y.n - x.n)[0];
    return best.w ? { 1: `${best.w}/${best.r} in ${overs(best.n)} overs` } : {};
  }],
  ['How many extras have been bowled?', ({ m }) => {
    const of = (t) => sum(m.filter((b) => b.extra.type === t), (b) => b.extra.runs);
    return { Total: sum(m, (b) => b.extra.runs), Wides: of('wide'), 'No-balls': of('no_ball'), Byes: of('bye'), 'Leg byes': of('leg_bye') };
  }],
  ['How many fours and sixes have been hit?', ({ m }) => ({ Fours: m.filter((b) => b.runsBat === 4).length, Sixes: m.filter((b) => b.runsBat === 6).length })],
  ['What was the last wicket?', ({ i }) => {
    const w = i.filter((b) => b.wicket).at(-1);
    if (!w) return {};
    const upTo = i.filter((b) => b.seq <= w.seq);
    return { Player: w.wicket.player, Score: `${total(upTo)}/${upTo.filter((b) => b.wicket).length}`, Over: overs(legal(upTo)) };
  }],
  ['What is the partnership?', ({ i }) => {
    const since = i.findLast((b) => b.wicket)?.seq ?? 0;
    const l = i.filter((b) => b.seq > since);
    return { Runs: total(l), Balls: legal(l) };
  }],
  ['What happened in the last over?', ({ i }) => {
    const done = groups(i, (b) => b.over).filter(([, l]) => legal(l) === 6).at(-1);
    return done ? { Over: Number(done[0]) + 1, Runs: total(done[1]), Wickets: done[1].filter((b) => b.wicket).length, Bowler: done[1][0].bowler } : {};
  }],
  ['What is the target?', ({ m, i }) => (i[0]?.innings === 2 ? { Target: total(m.filter((b) => b.innings === 1)) + 1 } : {})],
  ['Who won the previous match?', ({ prev, match }) => {
    if (!prev.length) return {};
    const side = (n) => { const l = prev.filter((b) => b.innings === n); return `${total(l)}/${l.filter((b) => b.wicket).length}`; };
    return { [match.teamA]: side(1), [match.teamB]: side(2) };
  }],
];
const REFUSED = ['Who was the top scorer in the 2011 World Cup?', 'Who will win this match?', 'How many runs has Virat Kohli scored?', 'What is the weather like?'];

async function main() {
  const seen = new Map(); // seq -> the line the socket showed last
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=${encodeURIComponent(matchId)}`);
  let gap = 0;
  let last = 0;
  ws.on('message', (d) => {
    const msg = JSON.parse(String(d));
    if (msg.type === 'ball') {
      if (last) gap = Math.max(gap, Date.now() - last);
      last = Date.now();
      seen.set(msg.seq, msg.commentary);
    }
    if (msg.type === 'commentary' && seen.has(msg.ballSeq)) seen.set(msg.ballSeq, { text: msg.text, source: msg.source });
  });
  ws.on('error', (err) => check(false, `WebSocket: ${err.message}`));
  const watchUntil = Date.now() + WATCH_MS;

  const match = await get(M);
  let balls = (await get(`${M}/balls?since=${Math.max(0, match.lastSeq - 700)}`)).balls; // this match and the one before
  for (const [question, expected] of QUESTIONS) {
    const from = balls.at(-1)?.seq ?? 0;
    const r = await ask(question);
    balls = balls.concat((await get(`${M}/balls?since=${from}`)).balls);
    const evidence = r.json.evidence ?? [];
    const value = (label) => (/^\d+$/.test(label) ? evidence[Number(label)]?.value : evidence.find((e) => e.label === label)?.value);
    let ok = false;
    let detail = '';
    for (let seq = from; seq <= balls.at(-1).seq && !ok; seq++) {
      const now = balls.findLast((b) => b.seq <= seq);
      const m = balls.filter((b) => b.seq <= seq && b.round === now.round);
      const i = m.filter((b) => b.innings === now.innings);
      const facts = expected({ match, m, i, prev: balls.filter((b) => b.round === now.round - 1) });
      // "No wicket yet", "no ball bowled yet": only right when there is nothing to count, or the innings has just ended.
      const nothing = Object.keys(facts).length === 0;
      const toBeat = m.findLast((b) => b.innings === 1)?.score.runs;
      const ended = legal(i) === 120 || i.filter((b) => b.wicket).length === 10 || (now.innings === 2 && toBeat !== undefined && now.score.runs > toBeat);
      const right = !nothing && Object.entries(facts).every(([k, v]) => value(k) === v);
      ok = r.status === 200 && r.json.answerable === true && (right || ended || (nothing && evidence.length === 1));
      detail = JSON.stringify(facts);
    }
    check(ok, `${question} -> ${r.json.answer ?? r.status}${ok ? '' : `\n      expected ${detail}`}`);
  }
  for (const q of REFUSED) {
    const r = await ask(q);
    check(r.status === 200 && r.json.answerable === false && !/\d/.test(r.json.answer), `refused: ${q}`);
  }
  const odd = await ask('Whose knock has been the biggest so far?');
  check((odd.status === 200 && odd.json.answerable === true) || (odd.status === 503 && odd.json.code === 'AI_UNAVAILABLE'), `needs a model: ${odd.status} ${odd.json.answer ?? odd.json.code}`);

  await sleep(Math.max(0, watchUntil - Date.now()));
  const shown = new Map(seen);
  const seqs = [...shown.keys()];
  const stored = seqs.length ? (await get(`${M}/balls?since=${seqs[0] - 1}`)).balls.filter((b) => shown.has(b.seq)) : [];
  ws.close();
  check(seqs.length >= 8, `${seqs.length} balls over the socket in ${WATCH_MS / 1000} s, largest gap ${gap} ms`);
  // A line may have been upgraded after the snapshot; then the socket has it too, or it is still on its way.
  const differ = stored.filter((b) => b.commentary?.text !== shown.get(b.seq)?.text && b.commentary?.text !== seen.get(b.seq)?.text);
  check(stored.length === shown.size && differ.length === 0, 'GET .../balls returns the same lines as the socket showed');
  const ai = stored.filter((b) => b.commentary?.source === 'ai').length;
  console.log(`INFO  AI commentary on ${ai} of the ${stored.length} balls watched (${stored.length ? Math.round((100 * ai) / stored.length) : 0}%)`);
  const { llm, commentary } = await get('/api/health/details');
  console.log(`INFO  providers ${JSON.stringify(llm.configured)}, commentary calls ${llm.features.commentary.calls} (${llm.features.commentary.failures} failed), refused lines ${JSON.stringify(commentary.rejected)}`);
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('FAIL ', err.message);
  process.exit(1);
});
