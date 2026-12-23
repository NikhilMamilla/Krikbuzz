import { useEffect, useRef, useState } from 'react';
import type { Ball } from '@krikbuzz/shared';
import { announcement, battingTeam, connectionLabel, type Connection } from './live';
import type { LiveState } from './useLiveMatch';

// The live score, on every screen and always in view: it sticks to the top while the page scrolls.
export function ScoreBar({ state }: { state: LiveState }) {
  const last = state.kind === 'ready' ? state.balls[state.balls.length - 1] : undefined;
  return (
    <section aria-label="Live score" className="sticky top-0 z-10 border-b border-slate-700 bg-slate-950 py-2">
      <div className="mx-auto min-h-14 max-w-5xl px-4">
        {state.kind === 'ready' ? (
          <>
            <div className="flex items-center justify-between gap-3 text-sm">
              <p className="truncate font-medium text-slate-200">{last ? battingTeam(state.match, last.innings) : state.match.title}</p>
              <ConnectionStatus connection={state.connection} />
            </div>
            {last ? (
              <p className="flex flex-wrap items-baseline gap-x-3 tabular-nums">
                <span className="text-3xl font-bold leading-tight">
                  <span aria-hidden="true">{last.score.runs}/{last.score.wickets}</span>
                  <span className="sr-only">{last.score.runs} for {last.score.wickets}</span>
                </span>
                <span className="text-sm text-slate-300">{last.score.overs} overs</span>
                <span className="text-sm text-slate-300">Run rate {last.score.runRate.toFixed(2)}</span>
              </p>
            ) : (
              <p className="text-sm text-slate-300">Waiting for the first ball</p>
            )}
          </>
        ) : (
          <p className="pt-1 text-sm text-slate-300">{state.kind === 'loading' ? 'Getting the live score…' : 'The live score is not available right now.'}</p>
        )}
      </div>
    </section>
  );
}

function ConnectionStatus({ connection }: { connection: Connection }) {
  const [tone, dot] = connection === 'live' ? ['text-emerald-300', 'bg-emerald-400'] : connection === 'reconnecting' ? ['text-amber-200', 'bg-amber-400'] : ['text-red-300', 'bg-red-400'];
  return (
    <p role="status" className={`flex shrink-0 items-center gap-2 font-medium ${tone}`}>
      <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${dot}`} />
      {connectionLabel(connection)}
    </p>
  );
}

// The one live region for balls. It speaks only for a wicket, a boundary, or the end of an over or innings, never for
// what was already on the page when it opened, and once per ball (a commentary line that arrives later is not repeated).
export function Announcer({ balls, team }: { balls: Ball[]; team: (innings: number) => string }) {
  const [text, setText] = useState('');
  const seen = useRef<number | null>(null);
  const newest = balls[balls.length - 1]?.seq;
  useEffect(() => {
    if (newest === undefined) return;
    if (seen.current !== null) {
      const said = announcement(balls.filter((b) => b.seq > seen.current!), team);
      if (said) setText(said);
    }
    seen.current = newest;
  }, [newest]); // a new ball is the only reason to speak
  return <p aria-live="polite" aria-atomic="true" className="sr-only">{text}</p>;
}
