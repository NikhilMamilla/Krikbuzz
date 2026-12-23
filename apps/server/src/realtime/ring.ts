// The most recent balls of one match, already serialised, kept contiguous.
// A reconnecting client whose missing range is fully inside the ring is served from memory (no database).
export interface RingEntry {
  seq: number;
  json: string;
}

export class BallRing {
  private entries: RingEntry[] = [];

  constructor(private readonly capacity: number) {}

  get firstSeq(): number {
    return this.entries.length ? this.entries[0]!.seq : 0;
  }

  get lastSeq(): number {
    return this.entries.length ? this.entries[this.entries.length - 1]!.seq : 0;
  }

  get size(): number {
    return this.entries.length;
  }

  // Appends the next ball. Anything not newer than the last is ignored; a hole (seq beyond last + 1)
  // restarts the ring from this ball, because a ring with a hole could serve a wrong replay.
  push(seq: number, json: string): void {
    if (this.entries.length && seq <= this.lastSeq) return;
    if (this.entries.length && seq !== this.lastSeq + 1) this.entries = [];
    this.entries.push({ seq, json });
    if (this.entries.length > this.capacity) this.entries.splice(0, this.entries.length - this.capacity);
  }

  // Replaces the commentary of one held ball, so a later replay carries the same line as the database.
  setCommentary(seq: number, commentary: { text: string; source: string }): void {
    const entry = this.entries[seq - this.firstSeq];
    if (entry?.seq === seq) entry.json = JSON.stringify({ ...JSON.parse(entry.json), commentary });
  }

  // True when every seq in [from, to] is held.
  covers(from: number, to: number): boolean {
    return this.entries.length > 0 && from >= this.firstSeq && to <= this.lastSeq;
  }

  // Entries with from <= seq <= to. Call only after covers(from, to).
  range(from: number, to: number): RingEntry[] {
    const start = from - this.firstSeq;
    return this.entries.slice(start, start + (to - from + 1));
  }
}
