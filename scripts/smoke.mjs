// Post-deploy smoke test. Usage: node scripts/smoke.mjs <baseUrl>
// Seeded admin/fan logins use SMOKE_* env overrides, else the public seed accounts from the README.
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';

const base = (process.argv[2] ?? '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(base)) {
  console.error('usage: node scripts/smoke.mjs <baseUrl>');
  process.exit(2);
}
const wsBase = base.replace(/^http/, 'ws');
const admin = { email: process.env.SMOKE_ADMIN_EMAIL ?? 'admin@krikbuzz.test', password: process.env.SMOKE_ADMIN_PASSWORD ?? 'KrikAdmin2026!' };
const fan = { email: process.env.SMOKE_FAN_EMAIL ?? 'fan@krikbuzz.test', password: process.env.SMOKE_FAN_PASSWORD ?? 'KrikFan2026!' };

let failed = 0;
async function check(name, fn) {
  const t0 = performance.now();
  try {
    await fn();
    console.log(`PASS  ${name}  (${Math.round(performance.now() - t0)} ms)`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}  (${Math.round(performance.now() - t0)} ms)  ${err.message}`);
  }
}
function must(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function call(method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(90_000),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { /* non-JSON body */ }
  return { status: res.status, text, json };
}
function openWs(path) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsBase + path);
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('no hello within 10 s')); }, 10_000);
    ws.once('message', (data) => {
      clearTimeout(timer);
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type !== 'hello') throw new Error(`first message was ${msg.type}, expected hello`);
        resolve(ws);
      } catch (e) { ws.terminate(); reject(e); }
    });
    ws.once('error', (e) => { clearTimeout(timer); reject(e); });
    ws.once('close', (code) => { clearTimeout(timer); reject(new Error(`closed ${code} before hello`)); });
  });
}

const user = { email: `smoke-${randomBytes(6).toString('hex')}@example.test`, password: randomBytes(12).toString('hex'), name: 'Smoke Test' };
let adminToken, fanToken;

await check('GET /api/health exact body', async () => {
  const r = await call('GET', '/api/health');
  must(r.status === 200, `status ${r.status}`);
  must(r.text === '{"status":"ok"}', `body ${r.text}`);
});
await check('GET /api/health/details', async () => {
  const r = await call('GET', '/api/health/details');
  must(r.status === 200 && r.json?.status === 'ok' && r.json?.database === 'ok', `status ${r.status} body ${r.text}`);
});
await check('signup random user', async () => {
  const r = await call('POST', '/api/auth/signup', { body: user });
  must(r.status === 201 || r.status === 200, `status ${r.status} ${r.json?.code ?? ''}`);
  must(typeof r.json?.token === 'string', 'no token in response');
});
let userToken;
await check('login same user', async () => {
  const r = await call('POST', '/api/auth/login', { body: { email: user.email, password: user.password } });
  must(r.status === 200 && typeof r.json?.token === 'string', `status ${r.status} ${r.json?.code ?? ''}`);
  userToken = r.json.token;
});
await check('GET /api/auth/me', async () => {
  const r = await call('GET', '/api/auth/me', { token: userToken });
  must(r.status === 200 && r.json?.user?.email === user.email, `status ${r.status}`);
  must(!('passwordHash' in r.json.user) && !('password_hash' in r.json.user), 'hash leaked');
});
await check('seeded admin login', async () => {
  const r = await call('POST', '/api/auth/login', { body: admin });
  must(r.status === 200 && r.json?.user?.role === 'admin', `status ${r.status} ${r.json?.code ?? ''}`);
  adminToken = r.json.token;
});
await check('seeded fan login', async () => {
  const r = await call('POST', '/api/auth/login', { body: fan });
  must(r.status === 200, `status ${r.status} ${r.json?.code ?? ''}`);
  fanToken = r.json.token;
});
await check('simulate guard: admin 409 (stop on demo refused), fan 403, no token 401', async () => {
  const path = '/api/matches/demo/simulate';
  const body = { action: 'stop' }; // refused for the demo match, so the check writes nothing
  const a = await call('POST', path, { token: adminToken, body });
  const f = await call('POST', path, { token: fanToken, body });
  const n = await call('POST', path, { body });
  must(a.status === 409 && f.status === 403 && n.status === 401, `admin ${a.status}, fan ${f.status}, none ${n.status}`);
});
await check('WebSocket hello', async () => {
  (await openWs('/ws?matchId=demo&since=0')).close();
});
await check('50 concurrent WebSockets all get hello within 10 s', async () => {
  const results = await Promise.allSettled(Array.from({ length: 50 }, () => openWs('/ws?matchId=demo&since=0')));
  const ok = results.filter((r) => r.status === 'fulfilled');
  ok.forEach((r) => r.value.close());
  const bad = results.find((r) => r.status === 'rejected');
  must(ok.length === 50, `${ok.length}/50 ok; first error: ${bad?.reason?.message}`);
});

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
