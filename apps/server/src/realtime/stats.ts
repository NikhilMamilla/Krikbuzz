// Cheap counters and a rolling window of broadcast times for /api/health/details.
const WINDOW = 500;

export class RealtimeStats {
  ballsBroadcast = 0;
  messagesBroadcast = 0;
  slowConsumerCloses = 0;
  replaysFromRing = 0;
  replaysFromDatabase = 0;
  replaysTruncated = 0;
  gapRecoveries = 0;
  refused = 0;
  private samples: number[] = [];

  recordBroadcastMs(ms: number): void {
    this.samples.push(ms);
    if (this.samples.length > WINDOW) this.samples.shift();
  }

  latency(): { p50: number; p95: number; max: number; samples: number } {
    if (this.samples.length === 0) return { p50: 0, p95: 0, max: 0, samples: 0 };
    const sorted = [...this.samples].sort((a, b) => a - b);
    const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
    const r = (n: number) => Math.round(n * 100) / 100;
    return { p50: r(at(0.5)), p95: r(at(0.95)), max: r(sorted[sorted.length - 1]!), samples: sorted.length };
  }
}
