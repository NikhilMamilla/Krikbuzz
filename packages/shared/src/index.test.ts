import { describe, expect, it } from 'vitest';
import {
  BUCKETS, askResponseSchema, ballSchema, chatBodySchema, healthSchema, leaderboardResponseSchema, matchesResponseSchema,
  predictionBodySchema, signupBodySchema, loginBodySchema, wsMessageSchema, wsParamsSchema, authResponseSchema, type Ball,
} from './index';

const ball: Ball = {
  type: 'ball', seq: 123, matchId: 'demo', round: 5, innings: 1, over: 4, ball: 3, legal: true,
  batter: 'A Batter', bowler: 'B Bowler', runsBat: 4, extra: { type: null, runs: 0 }, totalRuns: 4, wicket: null,
  score: { runs: 45, wickets: 2, legalBalls: 27, overs: '4.3', runRate: 10 },
  commentary: { text: 'Four!', source: 'ai' }, ts: '2026-12-21T07:00:00.000Z',
};

describe('shared schemas', () => {
  it('round-trips a ball through JSON unchanged', () => {
    expect(ballSchema.parse(JSON.parse(JSON.stringify(ball)))).toEqual(ball);
  });

  it('accepts a ball in the WS union and rejects a ball without an integer seq', () => {
    expect(wsMessageSchema.parse(ball).type).toBe('ball');
    expect(wsMessageSchema.safeParse({ ...ball, seq: 1.5 }).success).toBe(false);
  });

  it('round-trips a hello message', () => {
    const hello = { type: 'hello', matchId: 'demo', lastSeq: 0, serverTime: '2026-12-21T07:00:00.000Z', replay: 0 };
    expect(wsMessageSchema.parse(JSON.parse(JSON.stringify(hello)))).toEqual(hello);
  });

  it('refuses names and messages that show nothing, and keeps emoji and other scripts', () => {
    const name = (n: string) => signupBodySchema.safeParse({ email: 'a@b.co', password: 'longenough1', name: n }).success;
    const text = (t: string) => chatBodySchema.safeParse({ text: t }).success;
    for (const blank of ['\u200b', '\u200b \u200d', '\u2060\ufeff', '\u3164', '\u2800', '\u202e']) {
      expect(name(blank), escape(blank)).toBe(false);
      expect(text(blank), escape(blank)).toBe(false);
    }
    for (const real of ['\u{1f3cf}', '\u0915\u094d\u200d\u0937', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}', '!', '4']) {
      expect(name(real)).toBe(true);
      expect(text(real)).toBe(true);
    }
  });

  it('health body is exactly {status:"ok"}', () => {
    expect(healthSchema.safeParse({ status: 'ok' }).success).toBe(true);
    expect(healthSchema.safeParse({ status: 'ok', extra: 1 }).success).toBe(false);
  });

  it('exports the three buckets and validates prediction bodies', () => {
    expect(BUCKETS).toEqual(['0-5', '6-10', '11+']);
    expect(predictionBodySchema.safeParse({ innings: 1, over: 5, bucket: '6-10' }).success).toBe(true);
    expect(predictionBodySchema.safeParse({ innings: 1, over: 5, bucket: '7-9' }).success).toBe(false);
    expect(predictionBodySchema.safeParse({ innings: 1, over: 20, bucket: '0-5' }).success).toBe(false);
  });

  it('validates signup and auth response shapes', () => {
    expect(signupBodySchema.safeParse({ email: 'a@b.co', password: 'longenough', name: 'A' }).success).toBe(true);
    expect(signupBodySchema.safeParse({ email: 'nope', password: 'longenough', name: 'A' }).success).toBe(false);
    const user = { id: '3f2b6c1e-8d4a-4b7e-9c11-0a1b2c3d4e5f', email: 'a@b.co', name: 'A', role: 'fan' };
    expect(authResponseSchema.parse({ token: 't', user }).user.role).toBe('fan');
  });

  it('normalises email and bounds password and name lengths', () => {
    const ok = signupBodySchema.parse({ email: '  Fan@Example.COM ', password: 'x'.repeat(8), name: '  Ann  ', role: 'admin' });
    expect(ok).toEqual({ email: 'fan@example.com', password: 'xxxxxxxx', name: 'Ann' }); // role is stripped
    const bad = (o: object) => signupBodySchema.safeParse({ email: 'a@b.co', password: 'longenough', name: 'A', ...o }).success;
    expect(bad({ password: 'x'.repeat(7) })).toBe(false);
    expect(bad({ password: 'x'.repeat(129) })).toBe(false);
    expect(bad({ name: '   ' })).toBe(false);
    expect(bad({ name: 'n'.repeat(61) })).toBe(false);
    expect(bad({ email: `${'a'.repeat(250)}@b.co` })).toBe(false);
    expect(loginBodySchema.parse({ email: ' A@B.co ', password: 'p' }).email).toBe('a@b.co');
  });

  it('validates list wrappers and ask response', () => {
    expect(matchesResponseSchema.parse({ matches: [] })).toEqual({ matches: [] });
    expect(leaderboardResponseSchema.parse({ leaderboard: [] })).toEqual({ leaderboard: [] });
    expect(askResponseSchema.parse({ answer: 'x' })).toEqual({ answer: 'x' });
  });

  it('parses WS query params', () => {
    expect(wsParamsSchema.parse({ matchId: 'demo', since: '12' })).toEqual({ matchId: 'demo', since: 12 });
    expect(wsParamsSchema.parse({ matchId: 'demo' })).toEqual({ matchId: 'demo' });
    expect(wsParamsSchema.safeParse({ matchId: 'demo', since: 'abc' }).success).toBe(false);
    expect(wsParamsSchema.safeParse({ matchId: 'demo', since: '-1' }).success).toBe(false);
    for (const since of ['', ' ', '1e3', '0x10', '1.5', '+1']) expect(wsParamsSchema.safeParse({ matchId: 'demo', since }).success, JSON.stringify(since)).toBe(false);
    expect(wsParamsSchema.safeParse({ since: '1' }).success).toBe(false);
  });
});
