import { describe, expect, it } from 'vitest';
import { BusyError, createLimiter, createPasswordService, hashPassword, needsRehash, verifyPassword } from '../src/auth/password';

const fast = { N: 1024, r: 8, p: 1 }; // cheap parameters so unit tests stay quick

describe('password hashing', () => {
  it('stores a self-describing string that is not the password', async () => {
    const stored = await hashPassword('correct horse', fast);
    const parts = stored.split('$');
    expect(parts.slice(0, 4)).toEqual(['scrypt', '1024', '8', '1']);
    expect(Buffer.from(parts[4]!, 'base64')).toHaveLength(16);
    expect(Buffer.from(parts[5]!, 'base64')).toHaveLength(64);
    expect(stored).not.toContain('correct horse');
  });

  it('uses a fresh salt each time', async () => {
    expect(await hashPassword('same', fast)).not.toBe(await hashPassword('same', fast));
  });

  it('verifies the right password and rejects the wrong one', async () => {
    const stored = await hashPassword('correct horse', fast);
    expect(await verifyPassword('correct horse', stored)).toBe(true);
    expect(await verifyPassword('correct horsf', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('verifies with the parameters stored in the hash, not the current defaults', async () => {
    const old = await hashPassword('pw-12345', { N: 2048, r: 8, p: 1 });
    expect(await verifyPassword('pw-12345', old)).toBe(true);
  });

  it('returns false for malformed or out-of-range stored values', async () => {
    for (const bad of ['', 'plain', 'bcrypt$1$2$3$a$b', 'scrypt$x$8$1$AAAA$AAAA', 'scrypt$1024$8$1$$', 'scrypt$999999999$8$1$AAAA$AAAA']) {
      expect(await verifyPassword('pw', bad)).toBe(false);
    }
  });

  it('verifyUnknownUser always resolves false', async () => {
    const svc = createPasswordService(fast, 2, 5);
    expect(await svc.verifyUnknownUser('anything')).toBe(false);
  });
});

describe('needsRehash', () => {
  const now = { N: 2048, r: 8, p: 1 };
  it('is true only when the stored cost is lower than the configured cost', async () => {
    expect(needsRehash(await hashPassword('x', { N: 1024, r: 8, p: 1 }), now)).toBe(true);
    expect(needsRehash(await hashPassword('x', now), now)).toBe(false);
    expect(needsRehash(await hashPassword('x', { N: 4096, r: 8, p: 1 }), now)).toBe(false);
    expect(needsRehash('garbage', now)).toBe(true);
  });
});

describe('limiter', () => {
  const gate = () => {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    return { p, open };
  };

  it('never runs more than maxConcurrent jobs at once and runs queued jobs in order', async () => {
    const lim = createLimiter(2, 10);
    let running = 0;
    let peak = 0;
    const order: number[] = [];
    const g = gate();
    const jobs = [1, 2, 3, 4, 5].map((n) =>
      lim.run(async () => {
        running++;
        peak = Math.max(peak, running);
        order.push(n);
        await g.p;
        running--;
      }),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual([1, 2]);
    g.open();
    await Promise.all(jobs);
    expect(peak).toBe(2);
    expect(order).toEqual([1, 2, 3, 4, 5]);
  });

  it('refuses work with BusyError when the queue is full, and recovers afterwards', async () => {
    const lim = createLimiter(1, 1);
    const g = gate();
    const a = lim.run(() => g.p); // running
    const b = lim.run(async () => 'b'); // queued
    await expect(lim.run(async () => 'c')).rejects.toBeInstanceOf(BusyError);
    g.open();
    await a;
    expect(await b).toBe('b');
    expect(await lim.run(async () => 'd')).toBe('d');
  });

  it('refuses a queued job with BusyError once it has waited too long, without losing a slot', async () => {
    const lim = createLimiter(1, 5, 50);
    const g = gate();
    const running = lim.run(() => g.p);
    await expect(lim.run(async () => 'late')).rejects.toBeInstanceOf(BusyError); // waited 50 ms, never got a slot
    g.open();
    await running;
    expect(await lim.run(async () => 'after')).toBe('after'); // slot accounting still correct
  });

  it('does not time out a job that is granted a slot in time', async () => {
    const lim = createLimiter(1, 5, 500);
    const g = gate();
    const first = lim.run(() => g.p);
    const second = lim.run(async () => 'ok');
    setTimeout(g.open, 20);
    await first;
    expect(await second).toBe('ok');
  });

  it('releases the slot when a job throws', async () => {
    const lim = createLimiter(1, 0);
    await expect(lim.run(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await lim.run(async () => 'ok')).toBe('ok');
  });
});
