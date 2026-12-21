import type { Ball } from '@krikbuzz/shared';

// Where committed balls are announced. M3's WebSocket hub subscribes here.
// The interface is the seam: a Redis-backed class with the same two methods could replace the in-memory one.
export type BallHandler = (ball: Ball) => void;

export interface EventBus {
  publish(matchId: string, ball: Ball): void;
  subscribe(matchId: string, handler: BallHandler): () => void;
}

export function createEventBus(onHandlerError: (err: unknown) => void = () => undefined): EventBus {
  const handlers = new Map<string, Set<BallHandler>>();
  return {
    publish(matchId, ball) {
      const set = handlers.get(matchId);
      if (!set) return;
      // Copy first: a handler may unsubscribe itself while we iterate. A throwing handler is reported and skipped.
      for (const handler of [...set]) {
        try {
          handler(ball);
        } catch (err) {
          onHandlerError(err);
        }
      }
    },
    subscribe(matchId, handler) {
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
