// Limits how many database-backed replays run at once. Waiters queue up to `queueMax`, each for at most
// `timeoutMs`; beyond that acquire() rejects so the caller can ask the client to retry later.
export class LimiterRejected extends Error {
  constructor(readonly reason: 'queue_full' | 'timeout') {
    super(`replay limiter: ${reason}`);
  }
}

export class ReplayLimiter {
  private running = 0;
  private waiting: Array<{ grant: () => void; timer: NodeJS.Timeout }> = [];

  constructor(
    private readonly max: number,
    private readonly queueMax: number,
    private readonly timeoutMs: number,
  ) {}

  get active(): number {
    return this.running;
  }

  get queued(): number {
    return this.waiting.length;
  }

  // Resolves with a release function; call it exactly once.
  acquire(): Promise<() => void> {
    if (this.running < this.max) {
      this.running++;
      return Promise.resolve(this.releaser());
    }
    if (this.waiting.length >= this.queueMax) return Promise.reject(new LimiterRejected('queue_full'));
    return new Promise((resolve, reject) => {
      const waiter = {
        grant: () => {
          clearTimeout(waiter.timer);
          this.running++;
          resolve(this.releaser());
        },
        timer: setTimeout(() => {
          this.waiting = this.waiting.filter((w) => w !== waiter);
          reject(new LimiterRejected('timeout'));
        }, this.timeoutMs),
      };
      this.waiting.push(waiter);
    });
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.running--;
      this.waiting.shift()?.grant();
    };
  }
}
