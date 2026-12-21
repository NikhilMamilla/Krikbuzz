import { describe, expect, it } from 'vitest';
import { createWindowLimiter } from '../src/auth/rateLimit';

describe('window limiter', () => {
  it('allows `max` hits per window, then reports how long to wait, and slides', () => {
    let t = 1_000_000;
    const lim = createWindowLimiter(3, 60_000, () => t);
    for (let i = 0; i < 3; i++) {
      expect(lim.retryAfter('a')).toBe(0);
      lim.record('a');
      t += 1000;
    }
    expect(lim.retryAfter('a')).toBe(57); // first hit expires 60 s after it, 3 s ago
    expect(lim.retryAfter('b')).toBe(0); // other keys are independent
    t += 57_000;
    expect(lim.retryAfter('a')).toBe(0); // oldest hit slid out
  });

  it('never reports less than one second', () => {
    let t = 0;
    const lim = createWindowLimiter(1, 1000, () => t);
    lim.record('k');
    t = 999;
    expect(lim.retryAfter('k')).toBe(1);
  });
});
