import WebSocket from 'ws';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { healthDetailsSchema } from '@krikbuzz/shared';
import { startApp } from './helpers';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('health', () => {
  it('GET /api/health returns exactly {"status":"ok"}', async () => {
    const s = await startApp();
    app = s.app;
    const res = await fetch(`${s.url}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"status":"ok"}');
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('GET /api/health/details reports database, latency, uptime and the simulator', async () => {
    const s = await startApp();
    app = s.app;
    await app.sim.get('demo').fire(); // makes sure the demo match has a last ball
    const body = healthDetailsSchema.parse(await (await fetch(`${s.url}/api/health/details`)).json());
    expect(body).toMatchObject({ status: 'ok', database: 'ok', simulator: { status: 'stopped' } });
    expect(body.databaseLatencyMs).toBeGreaterThanOrEqual(0);
    expect(body.databaseLatencyMs).toBeLessThan(2000);
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(body.simulator.lastSeq).toBeGreaterThan(0);
    expect(body.simulator.lastBallAgeMs).toBeGreaterThanOrEqual(0);
    expect(body.simulator.round).toBeGreaterThanOrEqual(1);
    expect([1, 2]).toContain(body.simulator.innings);
  });

  it('reports live socket counts and broadcast latency once balls flow to a connected client', async () => {
    const s = await startApp();
    app = s.app;
    await app.sim.get('demo').fire();
    const ws = new WebSocket(`${s.wsUrl}/ws?matchId=demo`);
    await new Promise((r) => ws.once('message', r)); // hello
    await app.sim.get('demo').fire();
    await app.sim.get('demo').fire();
    await new Promise((r) => setTimeout(r, 100));
    const { realtime } = healthDetailsSchema.parse(await (await fetch(`${s.url}/api/health/details`)).json());
    expect(realtime.sockets).toEqual({ total: 1, perMatch: { demo: 1 } });
    expect(realtime.ballsBroadcast).toBe(2);
    expect(realtime.broadcastMs.samples).toBe(2);
    expect(realtime.broadcastMs.max).toBeGreaterThanOrEqual(0);
    ws.close();
  });

  it('shows the simulator as running once it is started, and the last ball age stays small', async () => {
    const s = await startApp({ SIM_TICK_MS: '50' });
    app = s.app;
    app.sim.startDemo();
    await new Promise((r) => setTimeout(r, 400));
    const body = healthDetailsSchema.parse(await (await fetch(`${s.url}/api/health/details`)).json());
    expect(body.simulator.status).toBe('running');
    expect(body.simulator.lastBallAgeMs).toBeLessThan(1000);
  });

  it('health stays ok while details degrade when the database is unreachable', async () => {
    const s = await startApp({ DATABASE_URL: 'postgres://nobody:x@127.0.0.1:1/none' });
    app = s.app;
    expect(await (await fetch(`${s.url}/api/health`)).json()).toEqual({ status: 'ok' });
    const d = (await (await fetch(`${s.url}/api/health/details`)).json()) as { status: string; database: string };
    expect(d).toMatchObject({ status: 'degraded', database: 'down', databaseLatencyMs: null });
  });
});

describe('web fallback', () => {
  it('serves index.html for SPA routes but JSON 404 for /api and /ws paths', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'web-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>shell</title>');
    const s = await startApp({ WEB_DIST: dir });
    app = s.app;
    expect(await (await fetch(`${s.url}/predict`)).text()).toContain('<title>shell</title>');
    const api = await fetch(`${s.url}/api/nope`);
    expect(api.status).toBe(404);
    expect(await api.json()).toEqual({ error: 'Not found', code: 'NOT_FOUND' });
    expect((await fetch(`${s.url}/ws/other`)).status).toBe(404);
  });

  it('answers 404, not the page, for a missing file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'krikbuzz-web-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>shell</title>');
    const s = await startApp({ WEB_DIST: dir });
    app = s.app;
    for (const path of ['/assets/index-old.js', '/assets/index-old.css?v=1', '/sw.js', '/icon-192.png']) {
      const res = await fetch(`${s.url}${path}`);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('content-type')).toContain('application/json');
    }
  });

  it('returns JSON 404 for unknown paths when there is no web build', async () => {
    const s = await startApp({ WEB_DIST: join(tmpdir(), 'does-not-exist-krikbuzz') });
    app = s.app;
    expect((await fetch(`${s.url}/anything`)).status).toBe(404);
  });
});
