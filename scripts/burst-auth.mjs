// Auth load burst. Usage: node scripts/burst-auth.mjs <baseUrl> [count=50]
// Creates <count> users at once, then logs all of them in at once.
import { randomBytes } from 'node:crypto';

const base = (process.argv[2] ?? '').replace(/\/+$/, '');
const count = Number(process.argv[3] ?? 50);
if (!/^https?:\/\//.test(base) || !(count > 0)) {
  console.error('usage: node scripts/burst-auth.mjs <baseUrl> [count]');
  process.exit(2);
}
const run = randomBytes(4).toString('hex');
const users = Array.from({ length: count }, (_, i) => ({
  email: `burst-${run}-${i}@example.test`,
  password: randomBytes(12).toString('hex'),
  name: `Burst ${i}`,
}));

async function phase(label, path, bodyOf) {
  const t0 = performance.now();
  const results = await Promise.all(
    users.map(async (u) => {
      const s = performance.now();
      try {
        const res = await fetch(base + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(bodyOf(u)),
          signal: AbortSignal.timeout(120_000),
        });
        await res.arrayBuffer();
        return { status: res.status, ms: performance.now() - s };
      } catch (e) {
        return { status: e.name === 'TimeoutError' ? 'timeout' : 'error', ms: performance.now() - s };
      }
    }),
  );
  const counts = {};
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const ms = results.map((r) => r.ms);
  const mean = ms.reduce((a, b) => a + b, 0) / ms.length;
  console.log(`${label}: ${JSON.stringify(counts)} slowest ${Math.round(Math.max(...ms))} ms, mean ${Math.round(mean)} ms, wall ${Math.round(performance.now() - t0)} ms`);
  return results;
}

const signups = await phase(`${count} concurrent signups`, '/api/auth/signup', (u) => u);
const logins = await phase(`${count} concurrent logins `, '/api/auth/login', (u) => ({ email: u.email, password: u.password }));
const allOk = [...signups, ...logins].every((r) => r.status === 200 || r.status === 201);
console.log(allOk ? 'PASS' : 'FAIL (some requests were not 200/201)');
process.exit(allOk ? 0 : 1);
