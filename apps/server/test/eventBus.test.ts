import { describe, expect, it } from 'vitest';
import type { Ball } from '@krikbuzz/shared';
import { createEventBus } from '../src/sim/eventBus';

const ball = (seq: number, matchId = 'm'): Ball => ({
  type: 'ball', seq, matchId, round: 1, innings: 1, over: 0, ball: 1, legal: true, batter: 'a', bowler: 'b', runsBat: 0,
  extra: { type: null, runs: 0 }, totalRuns: 0, wicket: null, score: { runs: 0, wickets: 0, legalBalls: 1, overs: '0.1', runRate: 0 },
  commentary: null, ts: '2026-12-21T00:00:00.000Z',
});

describe('EventBus', () => {
  it('delivers balls to subscribers of that match in publish order', () => {
    const bus = createEventBus();
    const got: number[] = [];
    bus.subscribe('m', (b) => got.push(b.seq));
    bus.publish('m', ball(1));
    bus.publish('other', ball(99, 'other'));
    bus.publish('m', ball(2));
    bus.publish('m', ball(3));
    expect(got).toEqual([1, 2, 3]);
  });

  it('stops delivering after unsubscribe, and unsubscribing twice is harmless', () => {
    const bus = createEventBus();
    const got: number[] = [];
    const off = bus.subscribe('m', (b) => got.push(b.seq));
    bus.publish('m', ball(1));
    off();
    off();
    bus.publish('m', ball(2));
    expect(got).toEqual([1]);
  });

  it('a throwing handler does not stop the others or the publisher', () => {
    const errors: unknown[] = [];
    const bus = createEventBus((e) => errors.push(e));
    const got: number[] = [];
    bus.subscribe('m', () => { throw new Error('boom'); });
    bus.subscribe('m', (b) => got.push(b.seq));
    expect(() => bus.publish('m', ball(1))).not.toThrow();
    expect(got).toEqual([1]);
    expect(errors).toHaveLength(1);
  });

  it('a handler may unsubscribe itself during delivery without skipping the next one', () => {
    const bus = createEventBus();
    const got: string[] = [];
    const off = bus.subscribe('m', () => { got.push('a'); off(); });
    bus.subscribe('m', () => got.push('b'));
    bus.publish('m', ball(1));
    bus.publish('m', ball(2));
    expect(got).toEqual(['a', 'b', 'b']);
  });

  it('publishing with no subscribers is a no-op', () => {
    expect(() => createEventBus().publish('none', ball(1))).not.toThrow();
  });
});
