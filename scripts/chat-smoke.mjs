// End-to-end check of the match chat. Usage: node scripts/chat-smoke.mjs <baseUrl> [matchId=demo]
// Signs up three throwaway fans (A and B each hold a WebSocket, C is used for the rate limit) and checks, in order:
//  1. a normal message is stored (201) and reaches both sockets within 1 s of being accepted;
//  2. an abusive message is refused (422 CONTENT_BLOCKED, without echoing it) and reaches nobody;
//  3. six quick messages from one user give five 201 and then a 429 with Retry-After;
//  4. the history holds exactly the allowed messages of this run, oldest first, with names and no emails.
// The model check is not required: with no LLM key the rules still decide and everything else is allowed.
// Each run creates 3 throwaway accounts. Never prints tokens or passwords.
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';

const base = (process.argv[2] ?? '').replace(/\/+$/, '');
const matchId = process.argv[3] ?? 'demo';
if (!/^https?:\/\//.test(base)) {
  console.error('usage: node scripts/chat-smoke.mjs <baseUrl> [matchId]');
  process.exit(2);
}
const M = `/api/matches/${encodeURIComponent(matchId)}`;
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
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text, retryAfter: res.headers.get('retry-after') };
}

async function signup(label) {
  const r = await call('POST', '/api/auth/signup', { body: { email: `chat-${run}-${label}@example.test`, password: randomBytes(12).toString('hex'), name: `Chat ${label} ${run}` } });
  if (r.status !== 201) throw new Error(`signup ${label} failed: ${r.status}`);
  return { label, token: r.json.token, id: r.json.user.id, name: r.json.user.name };
}

// A socket that records every chat message with its arrival time.
function listen(user) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=${encodeURIComponent(matchId)}`);
    const chats = [];
    const sock = { user, ws, chats };
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === 'hello') resolve(sock);
      if (m.type === 'chat') chats.push({ at: Date.now(), message: m.message, hasSeq: 'seq' in m });
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('no hello from the socket in 10 s')), 10_000).unref();
  });
}
const waitFor = async (cond, ms) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(20);
  return cond();
};

const health = await call('GET', '/api/health/details');
const llm = health.json?.llm?.configured ?? [];
console.log(`model check: ${llm.length ? `configured (${llm.join(', ')})` : 'no provider configured, rules only'}`);

const [A, B, C] = [await signup('A'), await signup('B'), await signup('C')];
const [sa, sb] = await Promise.all([listen(A), listen(B)]);
const sockets = [sa, sb];

// 1. A normal message reaches both sockets.
const normal = `Smoke ${run}: what a wonderful over from the left armer`;
const t0 = Date.now();
const r1 = await call('POST', `${M}/chat`, { token: A.token, body: { text: normal } });
const accepted = Date.now();
check(r1.status === 201 && r1.json?.message?.text === normal && r1.json.message.name === A.name, `normal message accepted (${r1.status}) in ${accepted - t0} ms`);
const got = await waitFor(() => sockets.every((s) => s.chats.some((c) => c.message.text === normal)), 1000);
const arrivals = sockets.map((s) => s.chats.find((c) => c.message.text === normal));
// The socket can get the message before the HTTP answer is read, so times are given from the moment the request was sent.
const slowest = got ? Math.max(...arrivals.map((x) => x.at - t0)) : null;
check(got, `normal message reached both sockets within 1 s of being accepted${got ? ` (${slowest} ms after the request was sent; accepted after ${accepted - t0} ms)` : ''}`);
check(arrivals.every((a) => a && !a.hasSeq && a.message.id === r1.json?.message?.id), 'the broadcast has no top-level seq and carries the stored message id');

// 2. An abusive message is refused and arrives nowhere.
const abuse = 'you are a madarchod and I will find you';
const r2 = await call('POST', `${M}/chat`, { token: A.token, body: { text: abuse } });
check(r2.status === 422 && r2.json?.code === 'CONTENT_BLOCKED' && !r2.text.includes('madarchod'), `abusive message refused (${r2.status} ${r2.json?.code}), text not echoed`);
await sleep(1000);
check(sockets.every((s) => !s.chats.some((c) => /madarchod/.test(c.message.text))), 'abusive message reached neither socket');

// 3. Six quick messages from one user: five accepted, then 429. Plain cheers, so no model call slows the loop.
const cheers = ['wow', 'boom', 'nice', 'great', 'super', 'awesome'];
const statuses = [];
let retryAfter = null;
for (const text of cheers) {
  const r = await call('POST', `${M}/chat`, { token: C.token, body: { text } });
  statuses.push(r.status);
  if (r.status === 429) retryAfter = { header: r.retryAfter, code: r.json?.code };
}
check(JSON.stringify(statuses) === JSON.stringify([201, 201, 201, 201, 201, 429]), `six quick messages gave ${statuses.join(', ')} (want 201 x5 then 429)`);
check(retryAfter?.code === 'RATE_LIMITED' && Number(retryAfter.header) >= 1 && Number(retryAfter.header) <= 10, `the 429 is RATE_LIMITED with Retry-After ${retryAfter?.header}`);

// 4. The history has only what was allowed.
await sleep(300);
const h = await call('GET', `${M}/chat?limit=100`);
const mine = (h.json?.messages ?? []).filter((m) => [A.id, B.id, C.id].includes(m.userId));
check(h.status === 200 && mine.length === 6, `history holds ${mine.length} messages from this run (want 6: 1 normal + 5 cheers)`);
check(!h.text.includes('madarchod'), 'history does not contain the abusive text');
check(mine.slice().sort((x, y) => Number(x.id) - Number(y.id)).every((m, i) => m === mine[i]), 'history is oldest first');
check(!/@example\.test/.test(h.text) && mine.every((m) => typeof m.name === 'string'), 'history shows names and no emails');

for (const s of sockets) s.ws.close();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
