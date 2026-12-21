import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { WS_CLOSE, wsMessageSchema } from '@krikbuzz/shared';
import { startApp } from './helpers';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function connect(url: string): Promise<{ messages: unknown[]; closeCode: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: unknown[] = [];
    const closeCode = new Promise<number>((r) => ws.on('close', (code) => r(code)));
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    ws.on('open', () => setTimeout(() => resolve({ messages, closeCode }), 150));
    ws.on('error', reject);
  });
}

describe('WebSocket upgrade', () => {
  it('accepts valid params and sends hello', async () => {
    const s = await startApp();
    app = s.app;
    const { messages } = await connect(`${s.wsUrl}/ws?matchId=demo&since=0`);
    expect(messages).toHaveLength(1);
    expect(wsMessageSchema.parse(messages[0])).toMatchObject({ type: 'hello', matchId: 'demo' });
  });

  it('allows since to be omitted', async () => {
    const s = await startApp();
    app = s.app;
    const { messages } = await connect(`${s.wsUrl}/ws?matchId=demo`);
    expect(messages).toHaveLength(1);
  });

  it.each([
    ['missing matchId', '/ws?since=0'],
    ['non-numeric since', '/ws?matchId=demo&since=abc'],
    ['negative since', '/ws?matchId=demo&since=-5'],
    ['bad matchId characters', '/ws?matchId=a%20b&since=0'],
  ])('closes with 4400 on %s', async (_name, path) => {
    const s = await startApp();
    app = s.app;
    const { messages, closeCode } = await connect(`${s.wsUrl}${path}`);
    expect(messages).toHaveLength(0);
    expect(await closeCode).toBe(WS_CLOSE.badParams);
  });

  it('refuses upgrades on other paths', async () => {
    const s = await startApp();
    app = s.app;
    await expect(connect(`${s.wsUrl}/other?matchId=demo`)).rejects.toThrow(/404/);
  });

  it('closes open sockets on shutdown', async () => {
    const s = await startApp();
    const { closeCode } = await connect(`${s.wsUrl}/ws?matchId=demo&since=0`);
    await s.app.close();
    await closeCode;
  });
});
