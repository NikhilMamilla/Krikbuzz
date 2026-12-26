import type { Pool } from 'pg';
import { WS_CLOSE, type Ball } from '@krikbuzz/shared';
import { BALL_COLUMNS, rowToBall, type BallRow } from '../sim/ballStore';
import type { EventBus, RoomMessage } from '../sim/eventBus';
import type { Logger } from '../sim/simulator';
import { LimiterRejected, ReplayLimiter } from './limiter';
import { Pacer } from './pacer';
import { BallRing, type RingEntry } from './ring';
import { RealtimeStats } from './stats';

// The part of a socket the hub needs. ws.WebSocket fits; tests use plain objects.
export interface HubConn {
  send(data: string): void;
  readonly bufferedAmount: number;
  close(code: number, reason?: string): void;
  terminate(): void;
  ping(): void;
  batch?(write: () => void): void; // sends everything written inside as one network write
}

export interface HubOptions {
  db: Pool;
  bus: EventBus;
  log: Logger;
  ringSize: number;
  replayMax: number; // most balls replayed to one client
  replayConcurrency: number; // database-backed replays at once
  replayQueueMax: number;
  replayQueueTimeoutMs: number;
  maxBufferedBytes: number; // slow-consumer limit
  maxPerIp: number;
  maxTotal: number;
  pingMs: number;
  onViewer?: (matchId: string) => void; // a socket has joined a match (M6: commentary runs only while somebody watches)
}

type ClientState = 'replaying' | 'live';

interface Client {
  conn: HubConn;
  room: Room;
  ip: string;
  state: ClientState;
  sentSeq: number; // highest seq written to this socket; nothing at or below it is ever sent again
  queue: RingEntry[]; // live balls that arrived while replaying
  closed: boolean;
  replaying: boolean; // a replay loop is running
  lateLines: string[]; // commentary messages that arrived while replaying; sent once the client is live
  missedPongs: number;
}

interface Room {
  matchId: string;
  ring: BallRing;
  clients: Set<Client>;
  ready: boolean;
  pending: Ball[]; // balls published while the room was loading
  pendingLines: RoomMessage[]; // commentary upgrades that arrived while the room was loading
  unsubscribe: () => void;
}

const SEND_BATCH = 50; // balls per replay turn: one network write, then other work runs
const DB_CHUNK = 500;
const MAX_QUEUE = 5000; // live balls queued for one replaying client before it is closed as too slow
const MAX_LATE_LINES = 200; // commentary upgrades held for one replaying client
const DRAIN_POLL_MS = 10;
const DRAIN_GIVE_UP_MS = 15_000;
const NEGATIVE_CACHE_MS = 5000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Fans balls out to the sockets watching a match, and brings reconnecting sockets up to date
// without losing, duplicating or reordering a ball (docs/ARCHITECTURE.md section 4).
export class Hub {
  readonly stats = new RealtimeStats();
  private readonly rooms = new Map<string, Promise<Room | null>>();
  private readonly roomsReady = new Map<string, Room>();
  private readonly perIp = new Map<string, number>();
  private readonly limiter: ReplayLimiter;
  private readonly pacer = new Pacer();
  private pingTimer: NodeJS.Timeout | undefined;
  private total = 0;

  constructor(private readonly o: HubOptions) {
    this.limiter = new ReplayLimiter(o.replayConcurrency, o.replayQueueMax, o.replayQueueTimeoutMs);
    this.pingTimer = setInterval(() => this.pingAll(), o.pingMs);
    this.pingTimer.unref();
  }

  // ---- connecting ----

  // Returns a handle for the socket glue, or null when the connection was refused (the socket is already closed then).
  async connect(conn: HubConn, matchId: string, since: number | undefined, ip: string): Promise<Client | null> {
    if (this.total >= this.o.maxTotal || (this.perIp.get(ip) ?? 0) >= this.o.maxPerIp) {
      this.stats.refused++;
      conn.close(WS_CLOSE.tryLater, 'too many connections');
      return null;
    }
    this.total++;
    this.perIp.set(ip, (this.perIp.get(ip) ?? 0) + 1);
    let client: Client | undefined;
    try {
      const room = await this.room(matchId);
      if (!room) {
        conn.close(WS_CLOSE.unknownMatch, 'unknown match');
        this.release(ip);
        return null;
      }
      // From here to the first await in runReplay everything is synchronous: the client is registered and
      // lastSeq is read in the same tick, so no ball can be published between the two.
      client = { conn, room, ip, state: 'replaying', sentSeq: 0, queue: [], closed: false, replaying: false, lateLines: [], missedPongs: 0 };
      room.clients.add(client);
      const lastSeq = room.ring.lastSeq;

      let start: number; // highest seq the client is assumed to have
      let truncated = false;
      if (since === undefined || since > lastSeq) start = lastSeq; // live only, or a client ahead of the server
      else if (lastSeq - since > this.o.replayMax) {
        start = lastSeq - this.o.replayMax;
        truncated = true;
        this.stats.replaysTruncated++;
      } else start = since;
      client.sentSeq = start;

      const hello: Record<string, unknown> = {
        type: 'hello', matchId, lastSeq, serverTime: new Date().toISOString(), replay: lastSeq - start,
      };
      if (truncated) Object.assign(hello, { truncated: true, firstSeq: start + 1 });
      this.write(client, JSON.stringify(hello));

      if (lastSeq === start) client.state = 'live';
      else void this.replay(client, lastSeq);
      this.o.onViewer?.(matchId);
      return client;
    } catch (err) {
      this.o.log.warn({ err, matchId }, 'websocket connect failed');
      if (client) this.remove(client);
      else this.release(ip);
      conn.close(1011, 'server error');
      return null;
    }
  }

  remove(client: Client): void {
    if (client.closed) return;
    client.closed = true;
    client.queue = [];
    client.lateLines = [];
    client.room.clients.delete(client);
    this.release(client.ip);
  }

  viewers(matchId: string): number {
    return this.roomsReady.get(matchId)?.clients.size ?? 0;
  }

  onPong(client: Client): void {
    client.missedPongs = 0;
  }

  private release(ip: string): void {
    this.total--;
    const n = (this.perIp.get(ip) ?? 1) - 1;
    if (n <= 0) this.perIp.delete(ip);
    else this.perIp.set(ip, n);
  }

  // ---- rooms ----

  private room(matchId: string): Promise<Room | null> {
    let p = this.rooms.get(matchId);
    if (!p) {
      p = this.loadRoom(matchId).then((room) => {
        if (room) this.roomsReady.set(matchId, room);
        else setTimeout(() => this.rooms.delete(matchId), NEGATIVE_CACHE_MS).unref(); // retry soon: the match may be created later
        return room;
      });
      p.catch(() => this.rooms.delete(matchId)); // a failed load is retried by the next connection
      this.rooms.set(matchId, p);
    }
    return p;
  }

  // Subscribes first, then warms the ring from the database: balls published during the load are applied afterwards.
  private async loadRoom(matchId: string): Promise<Room | null> {
    const room: Room = { matchId, ring: new BallRing(this.o.ringSize), clients: new Set(), ready: false, pending: [], pendingLines: [], unsubscribe: () => undefined };
    const offBalls = this.o.bus.subscribe(matchId, (ball) => this.onBall(room, ball));
    const offMessages = this.o.bus.onMessage(matchId, (message) => this.onMessage(room, message));
    room.unsubscribe = () => {
      offBalls();
      offMessages();
    };
    try {
      const m = await this.o.db.query<{ last_seq: number }>('SELECT last_seq FROM matches WHERE id = $1', [matchId]);
      if (m.rowCount === 0) {
        room.unsubscribe();
        return null;
      }
      const lastSeq = m.rows[0]!.last_seq;
      const { rows } = await this.o.db.query<BallRow>(
        `SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq`,
        [matchId, Math.max(0, lastSeq - this.o.ringSize)],
      );
      for (const r of rows) room.ring.push(r.seq, JSON.stringify(rowToBall(r)));
      for (const b of room.pending.splice(0)) room.ring.push(b.seq, JSON.stringify(b));
      for (const m of room.pendingLines.splice(0)) this.upgradeRing(room, m);
      room.ready = true;
      return room;
    } catch (err) {
      room.unsubscribe();
      throw err;
    }
  }

  // ---- live path ----

  // One serialisation per ball; the same string goes to the ring and to every socket.
  private onBall(room: Room, ball: Ball): void {
    if (!room.ready) {
      room.pending.push(ball);
      return;
    }
    const t0 = performance.now();
    const json = JSON.stringify(ball);
    room.ring.push(ball.seq, json);
    const entry: RingEntry = { seq: ball.seq, json };
    for (const c of room.clients) this.deliver(c, entry);
    this.stats.ballsBroadcast++;
    this.stats.recordBroadcastMs(performance.now() - t0);
  }

  // Ephemeral messages go to sockets that are live (they have had their hello and are not part-way through a replay),
  // serialised once for the whole room. A socket that misses one fetches the state over HTTP when it reconnects (D36).
  // A commentary upgrade changes a ball, so it is also applied to the ring (later replays carry the new line), and a
  // socket that is part-way through a replay gets it at the end: it may already have been sent the ball with the old line.
  private onMessage(room: Room, message: RoomMessage): void {
    const upgrade = message.type === 'commentary';
    if (upgrade) {
      if (room.ready) this.upgradeRing(room, message);
      else room.pendingLines.push(message);
    }
    const json = JSON.stringify(message);
    for (const c of room.clients) {
      if (c.state === 'live') this.write(c, json);
      else if (upgrade && c.lateLines.length < MAX_LATE_LINES) c.lateLines.push(json);
    }
    this.stats.messagesBroadcast++;
  }

  private upgradeRing(room: Room, m: RoomMessage): void {
    room.ring.setCommentary(Number(m.ballSeq), { text: String(m.text), source: String(m.source) });
  }

  private deliver(c: Client, e: RingEntry): void {
    if (c.closed) return;
    if (c.state === 'replaying') {
      if (e.seq <= c.sentSeq) return;
      if (c.queue.length >= MAX_QUEUE) return this.closeSlow(c);
      c.queue.push(e);
      return;
    }
    if (e.seq <= c.sentSeq) return; // already sent
    if (e.seq === c.sentSeq + 1) {
      c.sentSeq = e.seq;
      this.write(c, e.json);
      return;
    }
    // A gap: never send out of order. Queue it and catch up from the ring or the database.
    this.stats.gapRecoveries++;
    c.state = 'replaying';
    c.queue.push(e);
    void this.replay(c, undefined);
  }

  // ---- replay ----

  // Brings the client from sentSeq up to `target` (when given), then drains the balls queued meanwhile, then goes live.
  // The drain and the switch to live happen in one synchronous step, so no ball can slip in between.
  private async replay(c: Client, target: number | undefined): Promise<void> {
    if (c.replaying) return;
    c.replaying = true;
    const usedSources = { ring: false, db: false };
    try {
      if (target !== undefined && c.sentSeq < target) await this.fetchAndSend(c, target, usedSources);
      for (;;) {
        if (c.closed) return;
        this.drainQueue(c);
        if (c.queue.length === 0) {
          c.state = 'live';
          for (const json of c.lateLines.splice(0)) this.write(c, json);
          return;
        }
        // The head of the queue is beyond sentSeq + 1: fetch what lies between.
        const before = c.sentSeq;
        await this.fetchAndSend(c, c.queue[0]!.seq - 1, usedSources);
        if (c.sentSeq === before && !c.closed) c.sentSeq = c.queue[0]!.seq - 1; // those balls no longer exist (pruned): skip, never spin
      }
    } catch (err) {
      if (err instanceof LimiterRejected) c.conn.close(WS_CLOSE.tryLater, 'replay busy, retry');
      else {
        this.o.log.warn({ err, matchId: c.room.matchId }, 'replay failed');
        c.conn.close(1011, 'replay failed');
      }
      this.remove(c);
    } finally {
      c.replaying = false;
      if (usedSources.ring) this.stats.replaysFromRing++;
      if (usedSources.db) this.stats.replaysFromDatabase++;
    }
  }

  private drainQueue(c: Client): void {
    while (c.queue.length) {
      const head = c.queue[0]!;
      if (head.seq <= c.sentSeq) c.queue.shift();
      else if (head.seq === c.sentSeq + 1) {
        c.queue.shift();
        c.sentSeq = head.seq;
        this.write(c, head.json);
        if (c.closed) return;
      } else return;
    }
  }

  // Sends every ball with sentSeq < seq <= upTo, from the ring when it holds the whole range, otherwise from the database.
  private async fetchAndSend(c: Client, upTo: number, used: { ring: boolean; db: boolean }): Promise<void> {
    while (c.sentSeq < upTo && !c.closed) {
      const from = c.sentSeq + 1;
      const ring = c.room.ring;
      if (ring.covers(from, upTo)) {
        used.ring = true;
        const entries = ring.range(from, upTo);
        await this.sendBatches(c, entries.length, (i) => entries[i]!);
        continue;
      }
      used.db = true;
      const release = await this.limiter.acquire();
      let rows: BallRow[];
      try {
        ({ rows } = await this.o.db.query<BallRow>(
          `SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND seq > $2 AND seq <= $3 ORDER BY seq LIMIT $4`,
          [c.room.matchId, c.sentSeq, upTo, DB_CHUNK],
        ));
      } finally {
        release();
      }
      if (c.closed) return;
      if (rows.length === 0) {
        c.sentSeq = upTo; // nothing left in that range (pruned): move on
        return;
      }
      await this.sendBatches(c, rows.length, (i) => ({ seq: rows[i]!.seq, json: JSON.stringify(rowToBall(rows[i]!)) }));
    }
  }

  // Replayed balls go out SEND_BATCH at a time: wait for room in this client's send buffer and for its turn,
  // then write the whole batch at once.
  private async sendBatches(c: Client, count: number, at: (i: number) => RingEntry): Promise<void> {
    for (let start = 0; start < count; start += SEND_BATCH) {
      await this.drain(c);
      await this.pacer.turn(); // after the wait: clients whose buffers empty together must not all write in one pass
      if (c.closed) return;
      const write = () => {
        for (let i = start; i < Math.min(start + SEND_BATCH, count) && !c.closed; i++) {
          const e = at(i);
          c.sentSeq = e.seq;
          this.write(c, e.json);
        }
      };
      if (c.conn.batch) c.conn.batch(write);
      else write();
    }
  }

  // Waits while the socket's send buffer is above a quarter of the limit; gives up with 4408.
  private async drain(c: Client): Promise<void> {
    const high = this.o.maxBufferedBytes / 4;
    let waited = 0;
    while (!c.closed && c.conn.bufferedAmount > high) {
      if (waited >= DRAIN_GIVE_UP_MS) return this.closeSlow(c);
      await sleep(DRAIN_POLL_MS);
      waited += DRAIN_POLL_MS;
    }
  }

  // ---- writing and liveness ----

  private write(c: Client, data: string): void {
    if (c.closed) return;
    try {
      c.conn.send(data);
    } catch {
      this.remove(c);
      return;
    }
    if (c.conn.bufferedAmount > this.o.maxBufferedBytes) this.closeSlow(c);
  }

  // A slow consumer is closed, not waited for: it reconnects with its last seq and replays, so nothing is lost.
  private closeSlow(c: Client): void {
    if (c.closed) return;
    this.stats.slowConsumerCloses++;
    c.conn.close(WS_CLOSE.tooSlow, 'too slow, reconnect with your last seq');
    this.remove(c);
  }

  private pingAll(): void {
    for (const room of this.roomsReady.values()) {
      for (const c of [...room.clients]) {
        if (c.missedPongs >= 2) {
          c.conn.terminate();
          this.remove(c);
          continue;
        }
        c.missedPongs++;
        try {
          c.conn.ping();
        } catch {
          this.remove(c);
        }
      }
    }
  }

  // ---- reporting and shutdown ----

  snapshot() {
    const perMatch: Record<string, number> = {};
    for (const [id, room] of this.roomsReady) perMatch[id] = room.clients.size;
    return {
      sockets: { total: this.total, perMatch },
      ballsBroadcast: this.stats.ballsBroadcast,
      messagesBroadcast: this.stats.messagesBroadcast,
      slowConsumerCloses: this.stats.slowConsumerCloses,
      refusedConnections: this.stats.refused,
      gapRecoveries: this.stats.gapRecoveries,
      replays: { ring: this.stats.replaysFromRing, database: this.stats.replaysFromDatabase, truncated: this.stats.replaysTruncated },
      replayQueue: { running: this.limiter.active, waiting: this.limiter.queued },
      broadcastMs: this.stats.latency(),
    };
  }

  // Closes every socket with 1012 (service restart) so clients reconnect at once, then forces the stragglers.
  async shutdown(graceMs = 500): Promise<void> {
    clearInterval(this.pingTimer);
    const all = [...this.roomsReady.values()].flatMap((r) => [...r.clients]);
    for (const c of all) {
      try {
        c.conn.close(WS_CLOSE.restart, 'service restart');
      } catch {
        /* already gone */
      }
    }
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline && all.some((c) => !c.closed)) await sleep(20);
    for (const c of all) {
      if (!c.closed) c.conn.terminate();
      this.remove(c);
    }
    for (const room of this.roomsReady.values()) room.unsubscribe();
  }
}
