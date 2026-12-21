import type { Ball } from '@krikbuzz/shared';

// Where committed balls are announced. M3's WebSocket hub subscribes here.
// The interface is the seam: a Redis-backed class with the same two methods could replace the in-memory one.
export type BallHandler = (ball: Ball) => void;

// Ephemeral room messages (prediction windows, leaderboard, later chat): never stored, never replayed (D36), and they carry
// no top-level `seq`, so a client that orders by `seq` only ever sees balls.
export interface RoomMessage {
  type: string;
  matchId: string;
  seq?: never;
  [field: string]: unknown;
}
export type MessageHandler = (message: RoomMessage) => void;

export interface EventBus {
  publish(matchId: string, ball: Ball): void;
  subscribe(matchId: string, handler: BallHandler): () => void;
  emit(matchId: string, message: RoomMessage): void;
  onMessage(matchId: string, handler: MessageHandler): () => void;
}

function createChannel<T>(onHandlerError: (err: unknown) => void) {
  const handlers = new Map<string, Set<(value: T) => void>>();
  return {
    send(matchId: string, value: T) {
      const set = handlers.get(matchId);
      if (!set) return;
      // Copy first: a handler may unsubscribe itself while we iterate. A throwing handler is reported and skipped.
      for (const handler of [...set]) {
        try {
          handler(value);
        } catch (err) {
          onHandlerError(err);
        }
      }
    },
    add(matchId: string, handler: (value: T) => void) {
      let set = handlers.get(matchId);
      if (!set) handlers.set(matchId, (set = new Set()));
      set.add(handler);
      return () => {
        set.delete(handler);
        if (set.size === 0) handlers.delete(matchId);
      };
    },
  };
}

export function createEventBus(onHandlerError: (err: unknown) => void = () => undefined): EventBus {
  const balls = createChannel<Ball>(onHandlerError);
  const messages = createChannel<RoomMessage>(onHandlerError);
  return {
    publish: (matchId, ball) => balls.send(matchId, ball),
    subscribe: (matchId, handler) => balls.add(matchId, handler),
    emit: (matchId, message) => messages.send(matchId, message),
    onMessage: (matchId, handler) => messages.add(matchId, handler),
  };
}
