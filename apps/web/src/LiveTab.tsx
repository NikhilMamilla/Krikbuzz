import type { Ball } from '@krikbuzz/shared';
import { battingTeam, chipDescription, chipLabel, currentOver, type Summary } from './live';
import { readSavedCard } from './savedCard';
import { ScorecardTab } from './ScorecardTab';
import { AiTag, card, keyCard, LoadError, Loading, primaryButton } from './ui';
import type { LiveState } from './useLiveMatch';
import { WicketAlerts } from './WicketAlerts';

const FEED_SHOWN = 30;

export function LiveTab({ matchId, state, retry, intro, userId, onLogin }: { matchId: string; state: LiveState; retry: () => void; intro: boolean; userId: string | undefined; onLogin: () => void }) {
  return (
    <div className="space-y-4">
      {intro && <Intro onLogin={onLogin} />}
      <Match matchId={matchId} state={state} retry={retry} userId={userId} />
    </div>
  );
}

// For a first visit: what this is, that it is live, and what an account adds.
function Intro({ onLogin }: { onLogin: () => void }) {
  return (
    <section aria-labelledby="intro-title" className={card}>
      <h2 id="intro-title" className="font-semibold">A cricket match, live right now</h2>
      <p className="mt-1 max-w-prose text-sm text-muted">
        Every ball of this simulated match appears here as it is bowled. Watching and asking questions is open to everyone. Log in to predict the next over and to
        chat.
      </p>
      <button type="button" onClick={onLogin} className={`mt-3 ${primaryButton}`}>Log in or sign up</button>
    </section>
  );
}

function Match({ matchId, state, retry, userId }: { matchId: string; state: LiveState; retry: () => void; userId: string | undefined }) {
  if (state.kind === 'loading') return <Loading label="Loading the match" blocks={['h-24', 'h-64']} />;
  if (state.kind === 'error') {
    return (
      <div className="space-y-4">
        <LoadError title="Could not load the match" message={state.message} onRetry={retry} />
        {readSavedCard(matchId) && <ScorecardTab matchId={matchId} lastSeq={0} />}
      </div>
    );
  }

  const { match, balls, summary } = state;
  const last = balls[balls.length - 1];
  if (!last) {
    return (
      <section aria-labelledby="live-title" className={card}>
        <h2 id="live-title" className="font-semibold">{match.title}</h2>
        <p role="status" className="mt-2 text-muted">Waiting for the first ball. It will appear here by itself.</p>
      </section>
    );
  }
  return (
    <div className="gap-4 space-y-4 lg:grid lg:grid-cols-[2fr_3fr] lg:items-start lg:space-y-0">
      <div className="space-y-4">
        <section aria-labelledby="live-title" className={keyCard}>
          <h2 id="live-title" className="font-semibold">{match.title}</h2>
          <p className="mt-0.5 text-sm text-muted">Innings {last.innings} of 2 · Round {last.round}</p>
          <OverStrip balls={currentOver(balls)} overNumber={last.over + 1} />
        </section>
        <SummaryCard summary={summary} team={summary && battingTeam(match, summary.innings)} />
        {userId && <WicketAlerts key={userId} />}
      </div>
      <Feed balls={balls.slice(-FEED_SHOWN).reverse()} />
    </div>
  );
}

function OverStrip({ balls, overNumber }: { balls: Ball[]; overNumber: number }) {
  return (
    <>
      <h3 className="mt-3 text-sm font-semibold text-atext">This over (over {overNumber})</h3>
      <ul className="mt-2 flex min-h-10 flex-wrap gap-2">
        {balls.map((b) => (
          <li key={b.seq}>
            <Chip ball={b} />
          </li>
        ))}
      </ul>
    </>
  );
}

function Chip({ ball }: { ball: Ball }) {
  const wicket = ball.wicket !== null;
  const boundary = !wicket && ball.extra.type === null && (ball.runsBat === 4 || ball.runsBat === 6);
  const tone = wicket ? 'bg-solid text-onsolid' : boundary ? 'bg-passbg text-pass' : ball.legal ? 'bg-sunk text-ink' : 'bg-warnbg text-warn';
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
        <section aria-labelledby="summary-title" className={card}>
          <h2 id="summary-title" className="font-semibold">{summary.source === 'ai' && <AiTag />}Innings highlights</h2>
          <p className="mt-0.5 text-sm text-muted">{team} · Innings {summary.innings} · Round {summary.round}</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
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
    <section aria-labelledby="feed-title" className={card}>
      <h2 id="feed-title" className="font-semibold">Ball by ball</h2>
      <ol className="mt-2 divide-y divide-rule" aria-label="Ball by ball, newest first">
        {balls.map((b) => (
          <li key={b.seq} className="flex items-start gap-3 py-2">
            <span className="w-10 shrink-0 pt-2.5 text-sm tabular-nums text-muted">
              {b.over}.{b.ball}
            </span>
            <Chip ball={b} />
            <p className={`min-w-0 break-words pt-2.5 text-sm ${b.wicket ? 'font-semibold text-stop' : ''}`}>{b.commentary?.source === 'ai' && <AiTag />}{b.commentary?.text ?? `${b.bowler} to ${b.batter}`}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
