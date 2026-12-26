// Replays are background work. Every replaying client takes a turn before each batch, and only one turn is
// granted per pass of the event loop, so new connections and live balls are handled between batches.
export class Pacer {
  private readonly waiting: Array<() => void> = [];
  private scheduled = false;

  turn(): Promise<void> {
    return new Promise((resolve) => {
      this.waiting.push(resolve);
      this.schedule();
    });
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      this.waiting.shift()?.();
      if (this.waiting.length) this.schedule();
    });
  }
}
