import { connect, type AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { WS_CLOSE, wsMessageSchema } from '@krikbuzz/shared';
import { ensureMatch } from '../src/sim/ballStore';
import { startApp } from './helpers';
import { newMatchId, seedBalls, until } from './hubHelpers';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface Probe {
  ws: WebSocket;
  messages: Array<Record<string, unknown>>;
  closed: Promise<number>;
}
function open(url: string, headers: Record<string, string> = {}): Promise<Probe> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const messages: Array<Record<string, unknown>> = [];
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    ws.on('open', () => resolve({ ws, messages, closed }));
    ws.on('error', reject);
  });
}
const balls = (p: Probe) => p.messages.filter((m) => m.type === 'ball').map((m) => m.seq as number);

describe('WebSocket upgrade and hub', () => {
  it('sends hello then the missed balls, all valid wire messages, and only balls carry a top-level seq', async () => {
    const s = await startApp();
    app = s.app;
    const id = newMatchId('w');
    await seedBalls(s.app.db, id, 12);
    const p = await open(`${s.wsUrl}/ws?matchId=${id}&since=4`);
    await until(() => balls(p).length === 8);
    expect(balls(p)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
    expect(p.messages[0]).toMatchObject({ type: 'hello', matchId: id, lastSeq: 12, replay: 8 });
    for (const m of p.messages) {
      const parsed = wsMessageSchema.parse(m);
      expect('seq' in m).toBe(parsed.type === 'ball');
    }
    p.ws.close();
  });

  it('allows since to be omitted (live only)', async () => {
    const s = await startApp();
    app = s.app;
    const id = newMatchId('w');
    await seedBalls(s.app.db, id, 3);
    const p = await open(`${s.wsUrl}/ws?matchId=${id}`);
    await until(() => p.messages.length === 1);
    expect(p.messages[0]).toMatchObject({ type: 'hello', replay: 0, lastSeq: 3 });
    p.ws.close();
  });

  it.each([
    ['missing matchId', '/ws?since=0'],
    ['non-numeric since', '/ws?matchId=demo&since=abc'],
    ['negative since', '/ws?matchId=demo&since=-5'],
    ['bad matchId characters', '/ws?matchId=a%20b&since=0'],
  ])('closes with 4400 on %s', async (_name, path) => {
    const s = await startApp();
    app = s.app;
    const p = await open(`${s.wsUrl}${path}`);
    expect(await p.closed).toBe(WS_CLOSE.badParams);
    expect(p.messages).toHaveLength(0);
  });

  it('closes with 4404 for an unknown match', async () => {
    const s = await startApp();
    app = s.app;
    const p = await open(`${s.wsUrl}/ws?matchId=${newMatchId('missing')}&since=0`);
    expect(await p.closed).toBe(WS_CLOSE.unknownMatch);
    expect(p.messages).toHaveLength(0);
  });

  it('needs no token, and ignores whatever the client sends', async () => {
    const s = await startApp();
    app = s.app;
    const id = newMatchId('w');
    await seedBalls(s.app.db, id, 2);
    const p = await open(`${s.wsUrl}/ws?matchId=${id}&since=0`);
    p.ws.send('not json');
    p.ws.send(JSON.stringify({ type: 'ball', seq: 99 }));
    p.ws.send(Buffer.from([1, 2, 3]));
    await until(() => balls(p).length === 2);
    await app.sim.get(id).fire();
    await until(() => balls(p).length === 3);
    expect(balls(p)).toEqual([1, 2, 3]);
    p.ws.close();
  });

  it('an oversized message closes that socket only, and does not crash the server', async () => {
    const s = await startApp();
    app = s.app;
    const id = newMatchId('w');
    await seedBalls(s.app.db, id, 1);
    const big = await open(`${s.wsUrl}/ws?matchId=${id}`);
    const other = await open(`${s.wsUrl}/ws?matchId=${id}`);
    big.ws.send('x'.repeat(5000));
    expect(await big.closed).toBe(1009);
    await app.sim.get(id).fire();
    await until(() => balls(other).length === 1);
    other.ws.close();
  });

  it('refuses upgrades on other paths', async () => {
    const s = await startApp();
    app = s.app;
    await expect(open(`${s.wsUrl}/other?matchId=demo`)).rejects.toThrow(/404/);
  });

  it('answers 404 to an address that is not a URL, and keeps running', async () => {
    const s = await startApp();
    app = s.app;
    const { port } = app.server.address() as AddressInfo;
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => socket.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'));
      socket.once('data', (d) => resolve(d.toString()));
      socket.once('error', reject);
      socket.once('close', () => resolve(''));
    });
    expect(answer).toMatch(/^HTTP\/1\.1 404/);
    expect((await fetch(`${s.url}/api/health`)).status).toBe(200);
  });

  it('closes open sockets with 1012 on shutdown and shutdown completes', async () => {
    const s = await startApp();
    const id = newMatchId('w');
    await ensureMatch(s.app.db, { id, title: 'T', teamA: 'A', teamB: 'B' });
    const probes = await Promise.all([1, 2, 3].map(() => open(`${s.wsUrl}/ws?matchId=${id}&since=0`)));
    await until(() => probes.every((p) => p.messages.length === 1));
    const started = Date.now();
    await s.app.close();
    expect(Date.now() - started).toBeLessThan(5000);
    expect(await Promise.all(probes.map((p) => p.closed))).toEqual([WS_CLOSE.restart, WS_CLOSE.restart, WS_CLOSE.restart]);
  });

  it('enforces the per-IP limit on real sockets with 1013', async () => {
    const s = await startApp({ WS_MAX_PER_IP: '2' });
    app = s.app;
    const id = newMatchId('w');
    await ensureMatch(s.app.db, { id, title: 'T', teamA: 'A', teamB: 'B' });
    const a = await open(`${s.wsUrl}/ws?matchId=${id}`);
    const b = await open(`${s.wsUrl}/ws?matchId=${id}`);
    const c = await open(`${s.wsUrl}/ws?matchId=${id}`);
    expect(await c.closed).toBe(WS_CLOSE.tryLater);
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
    a.ws.close();
    b.ws.close();
  });

  it('behind a proxy, addresses a client writes itself do not get around the per-IP limit', async () => {
    const s = await startApp({ WS_MAX_PER_IP: '2', TRUST_PROXY: 'true' });
    app = s.app;
    const id = newMatchId('w');
    await ensureMatch(s.app.db, { id, title: 'T', teamA: 'A', teamB: 'B' });
    const from = (spoofed: string, real: string) => open(`${s.wsUrl}/ws?matchId=${id}`, { 'x-forwarded-for': `${spoofed}, ${real}` });
    const held = [await from('10.0.0.1', '203.0.113.7'), await from('10.0.0.2', '203.0.113.7')];
    expect(await (await from('10.0.0.3', '203.0.113.7')).closed).toBe(WS_CLOSE.tryLater);
    held.push(await from('10.0.0.1', '203.0.113.8')); // another visitor behind the same proxy
    await until(() => held[2]!.messages.length === 1);
    for (const p of held) p.ws.close();
  });
});
