import { afterEach, describe, expect, it } from 'vitest';
import { LlmClient, LlmUnavailableError, providersFromEnv, type LlmProvider } from '../src/llm/client';
import { loadLlmEnv, type FeatureBudget, type LlmFeature } from '../src/llm/env';
import { startFakeLlm, type Behaviour, type FakeLlm } from './fakeLlm';

const open: FakeLlm[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((f) => f.close())); });
async function fake(script: Behaviour | (() => Behaviour)): Promise<FakeLlm> {
  const f = await startFakeLlm(typeof script === 'function' ? () => script() : script);
  open.push(f);
  return f;
}
const budget = (b: Partial<FeatureBudget>): FeatureBudget => ({ commentary: 0, ask: 0, moderation: 0, summary: 0, ...b });
const provider = (name: string, f: FakeLlm, extra: Partial<LlmProvider> = {}): LlmProvider => ({ name, baseUrl: f.url, apiKey: 'k', model: `${name}-model`, ...extra });
const ask = (feature: LlmFeature) => ({ feature, messages: [{ role: 'user' as const, content: 'hello' }] });
const reasonOf = async (p: Promise<unknown>) => p.then(() => 'no error', (e: unknown) => (e instanceof LlmUnavailableError ? e.reason : String(e)));

describe('budget per feature and provider', () => {
  it('commentary that has used its share cannot stop moderation or Ask', async () => {
    const a = await fake({ kind: 'ok' });
    const c = new LlmClient([provider('a', a, { budget: budget({ commentary: 2, moderation: 3, ask: 1 }) })], { dailyBudget: 100, providerTimeoutMs: 1000 });
    for (let i = 0; i < 2; i++) await c.complete(ask('commentary'));
    for (let i = 0; i < 5; i++) expect(await reasonOf(c.complete(ask('commentary')))).toBe('budget');
    expect(a.seen).toHaveLength(2); // the refused calls never left the process
    for (let i = 0; i < 3; i++) await c.complete(ask('moderation'));
    await c.complete(ask('ask'));
    expect(a.seen).toHaveLength(6);
    expect(await reasonOf(c.complete(ask('moderation')))).toBe('budget');
    expect(await reasonOf(c.complete(ask('summary')))).toBe('budget'); // a share of 0
    expect(c.stats().features).toMatchObject({
      commentary: { calls: 2, ok: 2, failures: 0, skippedBudget: 5, usedToday: 2, budget: 2 },
      moderation: { calls: 3, ok: 3, usedToday: 3, budget: 3 },
      ask: { calls: 1, usedToday: 1, budget: 1 },
      summary: { calls: 0, budget: 0 },
    });
  });

  it('moves to the next provider when the share of the first is gone, and starts again the next UTC day', async () => {
    const [a, b] = await Promise.all([fake({ kind: 'ok' }), fake({ kind: 'ok' })]);
    let now = Date.parse('2026-12-23T23:59:00Z');
    const c = new LlmClient([provider('a', a, { budget: budget({ ask: 1 }) }), provider('b', b, { budget: budget({ ask: 1 }) })], { dailyBudget: 100, providerTimeoutMs: 1000, now: () => now });
    expect((await c.complete(ask('ask'))).provider).toBe('a');
    expect((await c.complete(ask('ask'))).provider).toBe('b');
    expect(await reasonOf(c.complete(ask('ask')))).toBe('budget');
    now = Date.parse('2026-12-24T00:00:01Z');
    expect((await c.complete(ask('ask'))).provider).toBe('a');
    expect(c.stats().features.ask).toMatchObject({ calls: 3, usedToday: 1, budget: 2 });
  });

  it('counts a failed request against the share too', async () => {
    const a = await fake({ kind: 'status', code: 500 });
    const c = new LlmClient([provider('a', a, { budget: budget({ ask: 2 }) })], { dailyBudget: 100, providerTimeoutMs: 1000, breakerFailures: 99 });
    for (let i = 0; i < 2; i++) expect(await reasonOf(c.complete(ask('ask')))).toBe('failed');
    expect(await reasonOf(c.complete(ask('ask')))).toBe('budget');
    expect(c.stats().features.ask).toMatchObject({ calls: 2, ok: 0, failures: 2 });
  });
});

describe('breakers', () => {
  it('failures open the breaker of one feature only', async () => {
    const a = await fake({ kind: 'status', code: 500 });
    const c = new LlmClient([provider('a', a)], { dailyBudget: 100, providerTimeoutMs: 1000, breakerFailures: 2 });
    for (let i = 0; i < 2; i++) await reasonOf(c.complete(ask('commentary')));
    expect(await reasonOf(c.complete(ask('commentary')))).toBe('breaker');
    expect(await reasonOf(c.complete(ask('moderation')))).toBe('failed'); // still tried
    expect(a.seen).toHaveLength(3);
  });

  it('a 429 stops every feature that shares the model for a minute, and doubles while it goes on', async () => {
    let limited = true;
    const a = await fake(() => (limited ? { kind: 'status', code: 429 } : { kind: 'ok' }));
    let now = Date.parse('2026-12-23T10:00:00Z');
    const c = new LlmClient([provider('a', a)], { dailyBudget: 100, providerTimeoutMs: 1000, now: () => now });
    expect(await reasonOf(c.complete(ask('commentary')))).toBe('failed');
    expect(await reasonOf(c.complete(ask('moderation')))).toBe('breaker');
    now += 45_000; // a normal breaker (30 s) would have let this through
    expect(await reasonOf(c.complete(ask('ask')))).toBe('breaker');
    now += 16_000;
    expect(await reasonOf(c.complete(ask('ask')))).toBe('failed');
    now += 61_000;
    expect(await reasonOf(c.complete(ask('ask')))).toBe('breaker'); // two minutes this time
    now += 60_000;
    limited = false;
    expect(await reasonOf(c.complete(ask('ask')))).toBe('no error');
    expect(c.stats().providers.a!.breaker).toBe('closed');
    expect(a.seen).toHaveLength(3);
  });

  it('follows Retry-After, as seconds or as a date', async () => {
    let now = Date.parse('2026-12-23T10:00:00Z');
    for (const value of ['600', new Date(now + 600_000).toUTCString()]) {
      const start = now;
      const a = await fake({ kind: 'status', code: 429, headers: { 'retry-after': value } });
      const c = new LlmClient([provider('a', a)], { dailyBudget: 100, providerTimeoutMs: 1000, now: () => now });
      await reasonOf(c.complete(ask('ask')));
      now = start + 590_000;
      expect(await reasonOf(c.complete(ask('ask')))).toBe('breaker');
      now = start + 601_000;
      expect(await reasonOf(c.complete(ask('ask')))).toBe('failed');
      now = start;
    }
  });

  it('commentary with its own model has its own quota: its 429 leaves the other features alone', async () => {
    const f = await startFakeLlm((_n, seen) => (seen.body.model === 'big-quota' ? { kind: 'status', code: 429 } : { kind: 'ok' }));
    open.push(f);
    const c = new LlmClient([provider('a', f, { commentaryModel: 'big-quota' })], { dailyBudget: 100, providerTimeoutMs: 1000 });
    expect(await reasonOf(c.complete(ask('commentary')))).toBe('failed');
    expect((await c.complete(ask('moderation'))).model).toBe('a-model');
    expect(f.seen.map((s) => s.body.model)).toEqual(['big-quota', 'a-model']);
  });
});

describe('budget settings', () => {
  const google = (extra: Record<string, string>) => providersFromEnv(loadLlmEnv({ GOOGLE_API_KEY: 'g', GOOGLE_MODEL: 'm', ...extra }))[0]!;

  it('has conservative defaults that stay within the assumed free limits', () => {
    const e = loadLlmEnv({ GOOGLE_BUDGET: '' }); // empty, as in .env.example, means the default
    const sum = (b: FeatureBudget) => Object.values(b).reduce((x, y) => x + y, 0);
    expect(sum(e.GOOGLE_BUDGET)).toBe(500);
    expect(sum(e.OPENROUTER_BUDGET)).toBe(50);
    expect(sum(e.NVIDIA_BUDGET)).toBe(200);
  });
  it('reads a share list; a feature left out gets nothing', () => {
    expect(google({ GOOGLE_BUDGET: 'commentary=1000, ask=5', GOOGLE_COMMENTARY_MODEL: 'cm' })).toMatchObject({ commentaryModel: 'cm', budget: { commentary: 1000, ask: 5, moderation: 0, summary: 0 } });
  });
  it.each(['commentary', 'chat=5', 'ask=-1', 'ask=lots'])('rejects %s and names the variable', (v) => {
    expect(() => loadLlmEnv({ GOOGLE_BUDGET: v })).toThrow(/GOOGLE_BUDGET: must look like/);
  });
});
