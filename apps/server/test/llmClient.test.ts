import { afterEach, describe, expect, it } from 'vitest';
import { LlmClient, LlmUnavailableError, providersFromEnv, type LlmProvider } from '../src/llm/client';
import { loadLlmEnv } from '../src/llm/env';
import { startFakeLlm, type Behaviour, type FakeLlm } from './fakeLlm';

const KEY = 'sk-test-key-0123456789';
const open: FakeLlm[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((f) => f.close())); });

async function fake(script: Behaviour | ((n: number) => Behaviour)): Promise<FakeLlm> {
  const f = await startFakeLlm(typeof script === 'function' ? (n) => script(n) : script);
  open.push(f);
  return f;
}
const provider = (name: string, f: FakeLlm): LlmProvider => ({ name, baseUrl: f.url, apiKey: `${KEY}-${name}`, model: `${name}-model` });
const ask = { messages: [{ role: 'user' as const, content: 'hello there' }] };
const reasonOf = async (p: Promise<unknown>) => p.then(() => 'no error', (e: unknown) => (e instanceof LlmUnavailableError ? e.reason : String(e)));

describe('LlmClient', () => {
  it('sends an OpenAI-style request and returns the first provider answer', async () => {
    const a = await fake({ kind: 'ok', text: 'hi' });
    const c = new LlmClient([provider('a', a)], { dailyBudget: 10, providerTimeoutMs: 1000 });
    const r = await c.complete({ ...ask, maxTokens: 33 });
    expect(r).toMatchObject({ text: 'hi', provider: 'a', model: 'a-model' });
    expect(a.seen).toHaveLength(1);
    expect(a.seen[0]).toMatchObject({ path: '/v1/chat/completions', auth: `Bearer ${KEY}-a` });
    expect(a.seen[0]!.body).toMatchObject({ model: 'a-model', max_tokens: 33, messages: ask.messages });
  });

  it('asks OpenRouter models not to think first, and sends the other providers nothing extra', async () => {
    const f = await fake({ kind: 'ok', text: 'hi' });
    for (const name of ['openrouter', 'google', 'nvidia'] as const) {
      const prefix = name.toUpperCase();
      const providers = providersFromEnv(loadLlmEnv({ LLM_PROVIDERS: name, [`${prefix}_API_KEY`]: KEY, [`${prefix}_MODEL`]: 'm', [`${prefix}_BASE_URL`]: f.url }));
      await new LlmClient(providers, { dailyBudget: 10, providerTimeoutMs: 1000 }).complete(ask);
    }
    const bodies = f.seen.map((x) => x.body as Record<string, unknown>);
    expect(bodies[0]!.reasoning).toEqual({ enabled: false });
    expect(bodies.slice(1).map((b) => 'reasoning' in b)).toEqual([false, false]);
  });

  it('counts failures by category, so a wrong key and a slow provider look different', async () => {
    const [key, slow, empty, good] = await Promise.all([
      fake({ kind: 'status', code: 401 }), fake({ kind: 'hang' }), fake({ kind: 'raw', body: '{"choices":[{"message":{"content":null}}]}' }), fake({ kind: 'ok', text: 'hi' }),
    ]);
    const c = new LlmClient([provider('key', key), provider('slow', slow), provider('empty', empty), provider('good', good)], { dailyBudget: 10, providerTimeoutMs: 150 });
    await c.complete(ask);
    const { providers } = c.stats();
    expect(Object.fromEntries(Object.entries(providers).map(([n, p]) => [n, p.failureKinds]))).toEqual({ key: { http_401: 1 }, slow: { timeout: 1 }, empty: { malformed: 1 }, good: {} });
  });

  it('tells the ways a call can fail without a usable answer apart, and logs only the category', async () => {
    const [accepted, page, cut] = await Promise.all([
      fake({ kind: 'status', code: 202 }), fake({ kind: 'raw', body: '<html>sign in</html>' }), fake({ kind: 'cut' }),
    ]);
    const gone = await startFakeLlm({ kind: 'hang' });
    await gone.close(); // nothing listens on its port any more
    const logged: object[] = [];
    const c = new LlmClient([
      provider('accepted', accepted), provider('page', page), provider('cut', cut), provider('gone', gone),
      { ...provider('header', page), apiKey: `${KEY}\nsecond-line` }, { ...provider('address', page), baseUrl: 'secret-host/v1' },
    ], { dailyBudget: 10, providerTimeoutMs: 5000, log: { warn: (o) => logged.push(o) } });
    expect(await reasonOf(c.complete(ask))).toBe('failed');
    const { providers } = c.stats();
    expect(Object.fromEntries(Object.entries(providers).map(([n, p]) => [n, p.failureKinds]))).toEqual({
      accepted: { http_202: 1 }, page: { not_json: 1 }, cut: { connection_lost: 1 }, gone: { cannot_connect: 1 }, header: { bad_header: 1 }, address: { bad_url: 1 },
    });
    expect(JSON.stringify([logged, c.stats()])).not.toMatch(/sk-test|second-line|secret-host|127\.0\.0\.1/);
  });

  it('fails over in order on 500, 429, a malformed answer and an empty answer, and stops at the first success', async () => {
    const [p1, p2, p3, p4, p5] = await Promise.all([
      fake({ kind: 'status', code: 500 }), fake({ kind: 'status', code: 429 }),
      fake({ kind: 'raw', body: 'this is not json' }), fake({ kind: 'raw', body: '{"choices":[{"message":{"content":null}}]}' }),
      fake({ kind: 'ok', text: 'fifth' }),
    ]);
    const sixth = await fake({ kind: 'ok', text: 'never asked' });
    const c = new LlmClient([provider('p1', p1), provider('p2', p2), provider('p3', p3), provider('p4', p4), provider('p5', p5), provider('p6', sixth)], { dailyBudget: 100, providerTimeoutMs: 1000 });
    expect((await c.complete(ask)).provider).toBe('p5');
    expect([p1, p2, p3, p4, p5].map((f) => f.seen.length)).toEqual([1, 1, 1, 1, 1]);
    expect(sixth.seen).toHaveLength(0);
    const s = c.stats();
    expect(s.providers.p1).toMatchObject({ calls: 1, failures: 1, ok: 0 });
    expect(s.providers.p5).toMatchObject({ calls: 1, failures: 0, ok: 1 });
    expect(s.usedToday).toBe(5);
  });

  it('gives up on a provider that hangs after its own timeout and moves on', async () => {
    const [slow, good] = await Promise.all([fake({ kind: 'hang' }), fake({ kind: 'ok', text: 'quick' })]);
    const c = new LlmClient([provider('slow', slow), provider('good', good)], { dailyBudget: 10, providerTimeoutMs: 150 });
    const t = Date.now();
    expect((await c.complete({ ...ask, deadlineMs: 2000 })).provider).toBe('good');
    expect(Date.now() - t).toBeLessThan(900);
  });

  it('a request can shorten the per-provider time, so a slow first provider cannot eat a short deadline', async () => {
    const [slow, good] = await Promise.all([fake({ kind: 'ok', text: 'late', afterMs: 1500 }), fake({ kind: 'ok', text: 'quick' })]);
    const c = new LlmClient([provider('slow', slow), provider('good', good)], { dailyBudget: 10, providerTimeoutMs: 5000 });
    const t = Date.now();
    const r = await c.complete({ ...ask, deadlineMs: 1000, providerTimeoutMs: 300 });
    expect(r.provider).toBe('good');
    expect(Date.now() - t).toBeLessThan(900);
  });

  it('stops at the overall deadline even when every provider hangs', async () => {
    const [a, b, c3] = await Promise.all([fake({ kind: 'hang' }), fake({ kind: 'hang' }), fake({ kind: 'hang' })]);
    const c = new LlmClient([provider('a', a), provider('b', b), provider('c', c3)], { dailyBudget: 10, providerTimeoutMs: 5000 });
    const t = Date.now();
    expect(await reasonOf(c.complete({ ...ask, deadlineMs: 300 }))).toBe('deadline');
    expect(Date.now() - t).toBeLessThan(900); // 300 ms plus slack, not 3 x 5000
    expect(b.seen.length + c3.seen.length).toBe(0); // the first provider used the whole deadline
  });

  it('opens a breaker after repeated failures, skips the provider, then probes once and closes on success', async () => {
    let healthy = false;
    const flaky = await fake(() => (healthy ? { kind: 'ok', text: 'back' } : { kind: 'status', code: 503 }));
    const backup = await fake({ kind: 'ok', text: 'backup' });
    let now = Date.parse('2026-12-22T10:00:00Z');
    const c = new LlmClient([provider('flaky', flaky), provider('backup', backup)], { dailyBudget: 1000, providerTimeoutMs: 1000, breakerFailures: 3, breakerOpenMs: 30_000, now: () => now });
    for (let i = 0; i < 3; i++) expect((await c.complete(ask)).provider).toBe('backup');
    expect(flaky.seen).toHaveLength(3);
    expect(c.stats().providers.flaky!.breaker).toBe('open');

    expect((await c.complete(ask)).provider).toBe('backup'); // skipped: no request reached the flaky provider
    expect(flaky.seen).toHaveLength(3);
    expect(c.stats().providers.flaky).toMatchObject({ skippedBreaker: 1, breaker: 'open' });

    now += 31_000; // time is up: one probe goes through, and fails, so the breaker stays shut for another period
    await c.complete(ask);
    expect(flaky.seen).toHaveLength(4);
    await c.complete(ask);
    expect(flaky.seen).toHaveLength(4);

    now += 31_000;
    healthy = true;
    expect((await c.complete(ask)).provider).toBe('flaky'); // the probe succeeds and the breaker closes
    expect(c.stats().providers.flaky!.breaker).toBe('closed');
    expect((await c.complete(ask)).provider).toBe('flaky');
  });

  it('reports every provider skipped by an open breaker as such', async () => {
    const down = await fake({ kind: 'status', code: 500 });
    const c = new LlmClient([provider('down', down)], { dailyBudget: 100, providerTimeoutMs: 1000, breakerFailures: 1, breakerOpenMs: 60_000 });
    expect(await reasonOf(c.complete(ask))).toBe('failed');
    expect(await reasonOf(c.complete(ask))).toBe('breaker');
    expect(down.seen).toHaveLength(1);
  });

  it('counts every provider request against the daily budget, then makes none, until the next UTC day', async () => {
    const a = await fake({ kind: 'ok' });
    let now = Date.parse('2026-12-22T23:59:00Z');
    const c = new LlmClient([provider('a', a)], { dailyBudget: 3, providerTimeoutMs: 1000, now: () => now });
    for (let i = 0; i < 3; i++) await c.complete(ask);
    expect(await reasonOf(c.complete(ask))).toBe('budget');
    expect(a.seen).toHaveLength(3);
    expect(c.stats()).toMatchObject({ usedToday: 3, dailyBudget: 3 });
    expect(c.stats().providers.a!.skippedBudget).toBe(1);
    now = Date.parse('2026-12-23T00:00:01Z');
    await c.complete(ask);
    expect(a.seen).toHaveLength(4);
    expect(c.stats().usedToday).toBe(1);
  });

  it('with no provider it never touches the network and says so', async () => {
    const c = new LlmClient([], { dailyBudget: 10, providerTimeoutMs: 1000 });
    expect(c.configured).toBe(false);
    expect(await reasonOf(c.complete(ask))).toBe('none_configured');
    expect(c.stats()).toMatchObject({ configured: [], skippedNoProvider: 1, usedToday: 0 });
  });

  it('never puts a key, an authorization header or the prompt into its log lines or its stats', async () => {
    const [bad, good] = await Promise.all([fake({ kind: 'status', code: 500 }), fake({ kind: 'ok' })]);
    const lines: string[] = [];
    const c = new LlmClient([provider('bad', bad), provider('good', good)], { dailyBudget: 10, providerTimeoutMs: 1000, log: { warn: (o, m) => lines.push(JSON.stringify(o) + m) } });
    await c.complete({ messages: [{ role: 'user', content: 'a secret prompt about Tendulkar' }] });
    const everything = lines.join('\n') + JSON.stringify(c.stats());
    expect(lines.length).toBeGreaterThan(0);
    for (const forbidden of [KEY, 'Bearer', 'secret prompt', 'authorization', 'model']) expect(everything).not.toContain(forbidden);
  });
});

describe('providersFromEnv', () => {
  const env = (extra: Record<string, string>) => loadLlmEnv({ ...extra });

  it('keeps only providers that have both a key and a model, in LLM_PROVIDERS order', () => {
    const list = providersFromEnv(env({
      LLM_PROVIDERS: 'openrouter,google,nvidia',
      GOOGLE_API_KEY: 'g', GOOGLE_MODEL: 'gm',
      NVIDIA_API_KEY: 'n', NVIDIA_MODEL: '', // no model: skipped
      OPENROUTER_API_KEY: 'o', OPENROUTER_MODEL: 'om', OPENROUTER_BASE_URL: 'http://localhost:9/v1',
    }));
    expect(list.map((p) => [p.name, p.model, p.baseUrl])).toEqual([
      ['openrouter', 'om', 'http://localhost:9/v1'],
      ['google', 'gm', 'https://generativelanguage.googleapis.com/v1beta/openai'],
    ]);
  });

  it('treats the .env.example placeholders (empty values) as not set, and defaults to all three providers', () => {
    const e = env({ GOOGLE_API_KEY: '', GOOGLE_MODEL: '' });
    expect(e.LLM_PROVIDERS).toEqual(['google', 'nvidia', 'openrouter']);
    expect(providersFromEnv(e)).toEqual([]);
    expect(e.LLM_DAILY_BUDGET).toBe(5000);
  });

  it('drops spaces and newlines around and inside pasted keys, model names and base URLs', () => {
    const [p] = providersFromEnv(env({
      LLM_PROVIDERS: 'nvidia', NVIDIA_API_KEY: ' nv-key-\r\npart two\n', NVIDIA_MODEL: '\tmaker/model\n', NVIDIA_COMMENTARY_MODEL: ' maker/other \n', NVIDIA_BASE_URL: ' http://localhost:9/v1\n',
    }));
    expect(p).toMatchObject({ apiKey: 'nv-key-parttwo', model: 'maker/model', commentaryModel: 'maker/other', baseUrl: 'http://localhost:9/v1' });
    expect(providersFromEnv(env({ NVIDIA_API_KEY: ' \n', NVIDIA_MODEL: 'm' }))).toEqual([]); // only spaces counts as not set
  });

  it('rejects an unknown provider name', () => {
    expect(() => env({ LLM_PROVIDERS: 'google,mystery' })).toThrow(/must list only/);
  });
});
