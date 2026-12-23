import { useEffect, useRef, useState } from 'react';
import type { Ball } from '@krikbuzz/shared';
import { battingTeam, chipDescription, chipLabel, connectionLabel, currentOver, type Connection, type Summary } from './live';
import { useLiveMatch } from './useLiveMatch';

const FEED_SHOWN = 30;
const ANNOUNCE_EVERY_MS = 5000;

export function LiveTab({ matchId = 'demo' }: { matchId?: string }) {
  const { state, retry } = useLiveMatch(matchId);

  if (state.kind === 'loading') return <Skeleton />;
  if (state.kind === 'error') {
    return (
      <section aria-labelledby="live-error" className="rounded-xl border border-red-500/40 bg-slate-800 p-4">
        <h2 id="live-error" className="font-semibold text-red-300">
          Could not load the match
        </h2>
        <p role="alert" className="mt-1 text-sm text-slate-300">
          {state.message}
        </p>
        <button type="button" onClick={retry} className="mt-3 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300">
          Try again
        </button>
      </section>
    );
  }

  const { match, balls, connection, summary } = state;
  const last = balls[balls.length - 1];
  if (!last) {
    return (
      <section aria-labelledby="live-title" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
        <h2 id="live-title" className="font-semibold">
          {match.title}
        </h2>
        <p role="status" className="mt-2 text-slate-300">
          Waiting for the first ball
        </p>
        <ConnectionStatus connection={connection} />
      </section>
    );
  }

  const over = currentOver(balls);
  const feed = balls.slice(-FEED_SHOWN).reverse();
  return (
    <div className="space-y-4">
      <Scoreboard title={match.title} team={battingTeam(match, last.innings)} last={last} />
      <ConnectionStatus connection={connection} />
      <OverStrip balls={over} overNumber={last.over + 1} />
      <SummaryCard summary={summary} team={summary && battingTeam(match, summary.innings)} />
      <Feed balls={feed} />
      <Announcer ball={last} />
    </div>
  );
}

// Always rendered with a fixed height, so a change of state never moves the page. Polite, so it does not interrupt.
function ConnectionStatus({ connection }: { connection: Connection }) {
  const tone = connection === 'live' ? 'text-emerald-300' : connection === 'reconnecting' ? 'text-amber-200' : 'text-red-300';
  const dot = connection === 'live' ? 'bg-emerald-400' : connection === 'reconnecting' ? 'bg-amber-400' : 'bg-red-400';
  return (
    <p role="status" aria-live="polite" className={`flex h-6 items-center gap-2 text-sm font-medium ${tone}`}>
      <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${dot}`} />
      {connectionLabel(connection)}
    </p>
  );
}

function Scoreboard({ title, team, last }: { title: string; team: string; last: Ball }) {
  const { score } = last;
  return (
    <section aria-labelledby="score-title" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
      <h2 id="score-title" className="text-sm font-semibold text-slate-300">
        {title}
      </h2>
      <p className="mt-1 text-xs text-slate-400">
        Innings {last.innings} · Round {last.round}
      </p>
      <div className="mt-2 flex items-end justify-between gap-3" style={{ minHeight: '4.5rem' }}>
        <div>
          <p className="text-base text-slate-200">{team}</p>
          <p className="text-5xl font-bold tabular-nums leading-none" aria-label={`${score.runs} for ${score.wickets}`}>
            {score.runs}/{score.wickets}
          </p>
        </div>
        <dl className="text-right text-sm tabular-nums text-slate-300">
          <div>
            <dt className="inline text-slate-400">Overs </dt>
            <dd className="inline font-semibold">{score.overs}</dd>
          </div>
          <div>
            <dt className="inline text-slate-400">Run rate </dt>
            <dd className="inline font-semibold">{score.runRate.toFixed(2)}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}

function OverStrip({ balls, overNumber }: { balls: Ball[]; overNumber: number }) {
  return (
    <section aria-labelledby="over-title" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
      <h2 id="over-title" className="text-sm font-semibold text-slate-300">
        This over (over {overNumber})
      </h2>
      <ul className="mt-2 flex min-h-10 flex-wrap gap-2">
        {balls.map((b) => (
          <li key={b.seq}>
            <Chip ball={b} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Chip({ ball }: { ball: Ball }) {
  const wicket = ball.wicket !== null;
  const boundary = !wicket && ball.extra.type === null && (ball.runsBat === 4 || ball.runsBat === 6);
  const tone = wicket ? 'bg-red-600 text-white' : boundary ? 'bg-emerald-600 text-white' : ball.legal ? 'bg-slate-600 text-slate-50' : 'bg-amber-500 text-slate-900';
  return (
    <span className={`inline-flex h-10 min-w-10 items-center justify-center rounded-full px-2 text-sm font-bold tabular-nums ${tone}`} role="img" aria-label={chipDescription(ball)}>
      {chipLabel(ball)}
    </span>
  );
}

// The wrapper is always there, so a summary that arrives during play is read out once.
function SummaryCard({ summary, team }: { summary: Summary | null; team: string | null }) {
  return (
    <div aria-live="polite" className="empty:m-0!">
      {summary && (
        <section aria-labelledby="summary-title" className="rounded-xl border border-sky-500/40 bg-slate-800 p-4">
          <h2 id="summary-title" className="text-sm font-semibold text-sky-200">
            Innings highlights
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            {team} · Innings {summary.innings} · Round {summary.round}
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-200">
            {summary.highlights.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Feed({ balls }: { balls: Ball[] }) {
  return (
    <section aria-labelledby="feed-title" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
      <h2 id="feed-title" className="text-sm font-semibold text-slate-300">
        Ball by ball
      </h2>
      <ol className="mt-2 divide-y divide-slate-700" aria-label="Ball by ball, newest first">
        {balls.map((b) => (
          <li key={b.seq} className="flex items-start gap-3 py-2">
            <span className="w-10 shrink-0 pt-0.5 text-sm tabular-nums text-slate-400">
              {b.over}.{b.ball}
            </span>
            <Chip ball={b} />
            <p className={`text-sm ${b.wicket ? 'font-semibold text-red-200' : 'text-slate-200'}`}>{b.commentary?.text ?? `${b.bowler} to ${b.batter}`}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

// One polite live region, updated at most once every few seconds, so a screen reader is not flooded.
// It speaks once per ball: a commentary line that arrives later is shown but not read out again.
function Announcer({ ball }: { ball: Ball }) {
  const newest = useRef(ball);
  newest.current = ball;
  const { seq } = ball;
  const [text, setText] = useState('');
  const lastAt = useRef(0);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const say = () => {
      const ball = newest.current;
      lastAt.current = Date.now();
      setText(`${ball.commentary?.text ?? ''} Score ${ball.score.runs} for ${ball.score.wickets}.`);
    };
    clearTimeout(pending.current);
    const wait = ANNOUNCE_EVERY_MS - (Date.now() - lastAt.current);
    if (wait <= 0) say();
    else pending.current = setTimeout(say, wait);
    return () => clearTimeout(pending.current);
  }, [seq]);

  return (
    <p aria-live="polite" aria-atomic="true" className="sr-only">
      {text}
    </p>
  );
}

function Skeleton() {
  return (
    <div aria-busy="true" className="space-y-4">
      <p role="status" className="sr-only">
        Loading the match
      </p>
      <div className="h-32 animate-pulse rounded-xl bg-slate-800" />
      <div className="h-20 animate-pulse rounded-xl bg-slate-800" />
      <div className="h-64 animate-pulse rounded-xl bg-slate-800" />
    </div>
  );
}
