import type { Ball } from '@krikbuzz/shared';
import { openWindow } from '@krikbuzz/shared';
import type { MatchInfo, WriteMeta } from '../sim/ballStore';
import type { EventBus } from '../sim/eventBus';
import type { Logger } from '../sim/simulator';
import { positionOf } from './store';
import type { Leaderboard } from './leaderboard';

const BOARD_ON_WIRE = 20;

// What the room is told after a committed ball (D36: ephemeral, no `seq`, never replayed; clients fetch state over HTTP):
//  - the first ball of an over locks that over and opens the next unstarted one;
//  - the ball that ends an innings opens over 0 of the next innings;
//  - a ball that settled or voided predictions refreshes the leaderboard (top 20, no private data).
export function announceAfterBall(deps: { bus: EventBus; board: Leaderboard; log: Logger }, ball: Ball, meta: WriteMeta, next: MatchInfo): void {
  const { bus, board, log } = deps;
  const matchId = ball.matchId;
  const pos = positionOf({ last_seq: next.lastSeq, sim_state: next.state });

  if (meta.firstInOver) {
    bus.emit(matchId, { type: 'prediction_window', matchId, round: ball.round, innings: ball.innings, over: ball.over, status: 'locked' });
    const w = openWindow(pos, true);
    if (w.next) bus.emit(matchId, { type: 'prediction_window', matchId, round: w.next.round, innings: w.next.innings, over: w.next.over, status: 'open' });
  }
  if (pos.round !== ball.round || pos.innings !== ball.innings) {
    bus.emit(matchId, { type: 'prediction_window', matchId, round: pos.round, innings: pos.innings, over: 0, status: 'open' });
  }
  if (meta.settled > 0 || meta.voided > 0) {
    board.invalidate(matchId);
    board
      .get(matchId, BOARD_ON_WIRE)
      .then((leaderboard) => bus.emit(matchId, { type: 'leaderboard', matchId, leaderboard }))
      .catch((err) => log.warn({ matchId, err }, 'leaderboard announcement failed'));
  }
}
