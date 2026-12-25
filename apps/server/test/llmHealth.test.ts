import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { healthDetailsSchema } from '@krikbuzz/shared';
import { startApp } from './helpers';
import { startFakeLlm, type FakeLlm } from './fakeLlm';

let app: FastifyInstance | undefined;
let fake: FakeLlm | undefined;
afterEach(async () => {
  await app?.close();
  await fake?.close();
  app = undefined;
  fake = undefined;
});

const details = async (url: string) => healthDetailsSchema.parse(await (await fetch(`${url}/api/health/details`)).json());

describe('LLM in the app', () => {
  it('boots and answers with no provider configured', async () => {
    const s = await startApp();
    app = s.app;
    expect(app.llm.configured).toBe(false);
    expect((await details(s.url)).llm).toMatchObject({ configured: [], usedToday: 0, providers: {} });
  });

  it('shows counters for a configured provider and never its key or model', async () => {
    fake = await startFakeLlm({ kind: 'ok', text: 'pong' });
    const s = await startApp({ LLM_PROVIDERS: 'google', GOOGLE_API_KEY: 'sk-health-key-123', GOOGLE_MODEL: 'secret-model-name', GOOGLE_BASE_URL: fake.url });
    app = s.app;
    expect((await app.llm.complete({ messages: [{ role: 'user', content: 'ping' }] })).text).toBe('pong');
    const text = await (await fetch(`${s.url}/api/health/details`)).text();
    expect(healthDetailsSchema.parse(JSON.parse(text)).llm).toMatchObject({ configured: ['google'], usedToday: 1, providers: { google: { calls: 1, ok: 1, failures: 0, failureKinds: {}, breaker: 'closed' } } });
    expect(text).not.toContain('sk-health-key-123');
    expect(text).not.toContain('secret-model-name');
  });

  it('rejects an unknown provider name at boot, naming the variable and not any value', async () => {
    const err = await startApp({ LLM_PROVIDERS: 'google,nope', GOOGLE_API_KEY: 'sk-leak-check' }).then(() => null, (e: Error) => e);
    expect(err?.message).toMatch(/LLM_PROVIDERS/);
    expect(err?.message).not.toContain('sk-leak-check');
  });
});
