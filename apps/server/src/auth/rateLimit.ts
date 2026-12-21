// In-memory sliding window. Correct for one instance only (documented trade-off); lost on restart.
export function createWindowLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, number[]>();

  const recent = (key: string): number[] => {
    const cutoff = now() - windowMs;
    const list = (hits.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length) hits.set(key, list);
    else hits.delete(key);
    return list;
  };

  const sweep = () => {
    if (hits.size > 10_000) for (const key of [...hits.keys()]) recent(key); // keeps memory bounded
  };

  return {
    // Seconds until the key may try again, or 0 if it is under the limit.
    retryAfter(key: string): number {
      const list = recent(key);
      if (list.length < max) return 0;
      return Math.max(1, Math.ceil((list[0]! + windowMs - now()) / 1000));
    },
    record(key: string): void {
      sweep();
      hits.set(key, [...recent(key), now()]);
    },
  };
}
