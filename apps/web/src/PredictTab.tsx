import { useEffect, useRef, useState } from 'react';
import { BUCKETS, type PredictionBucket } from '@krikbuzz/shared';
import { BUCKET_LABEL, findPrediction, resultText, targetsOf, visibleRows, type BoardRow } from './predict';
import { useSession } from './session';
import { card, focusRing, LoadError, Loading, LoginPrompt, primaryButton } from './ui';
import { usePredictions } from './usePredictions';


export function PredictTab({ matchId, onLogin }: { matchId: string; onLogin: () => void }) {
  const { status, user } = useSession();
  const p = usePredictions(matchId, status === 'authenticated');

  if (p.loading) return <Loading label="Loading predictions" blocks={['h-40', 'h-48']} />;
  if (p.error) return <LoadError title="Could not load predictions" message={p.error} onRetry={p.reload} />;

  const targets = targetsOf(p.window);
  return (
    <div className="gap-4 space-y-4 lg:grid lg:grid-cols-2 lg:items-start lg:space-y-0">
      <div className="space-y-4">
        {p.connection !== 'live' && <p className="text-sm text-amber-200">The connection is down. Results and the leaderboard catch up when it is back.</p>}
        {status === 'authenticated' ? (
          <>
            <PredictForm targets={targets} mine={p.mine} submitting={p.submitting} error={p.submitError} onSubmit={p.submit} />
            <Results items={p.mine} />
          </>
        ) : (
          <LoginPrompt
            title="Predict the next over"
            text="Guess how many runs the next over brings: 10 points for the right range, 3 for the one beside it. You need an account to play. The leaderboard is open to everyone."
            checking={status === 'loading'}
            onLogin={onLogin}
          />
        )}
        <Scoring />
      </div>
      <Board board={p.board} userId={user?.id} />
      <p aria-live="polite" aria-atomic="true" className="sr-only">{p.announcement}</p>
    </div>
  );
}

function PredictForm(props: {
  targets: ReturnType<typeof targetsOf>;
  mine: Parameters<typeof findPrediction>[0];
  submitting: boolean;
  error: string | null;
  onSubmit: (t: { round: number; innings: number; over: number }, b: PredictionBucket) => Promise<void>;
}) {
  const [targetIdx, setTargetIdx] = useState(0);
  const [bucket, setBucket] = useState<PredictionBucket | null>(null);
  const target = props.targets[targetIdx] ?? props.targets[0];
  const existing = findPrediction(props.mine, target);
  // Saving replaces the buttons with a confirmation: move the keyboard there instead of losing it.
  const confirmation = useRef<HTMLParagraphElement>(null);
  const justSent = useRef(false);
  useEffect(() => {
    if (existing && justSent.current) confirmation.current?.focus();
    if (existing) justSent.current = false;
  }, [existing]);
  // a new window means a new choice
  useEffect(() => setBucket(null), [target?.round, target?.innings, target?.over]);

  if (!target) {
    return (
      <section aria-labelledby="pred-title" className={card}>
        <h2 id="pred-title" className="font-semibold">Predict the next over</h2>
        <p className="mt-1 text-sm text-slate-300">No over is open for predictions right now. The next one opens in a moment.</p>
      </section>
    );
  }

  return (
    <form
      aria-labelledby="pred-title"
      className={card}
      onSubmit={(e) => {
        e.preventDefault();
        if (!bucket || existing) return;
        justSent.current = true;
        void props.onSubmit(target, bucket);
      }}
    >
      <h2 id="pred-title" className="font-semibold">Predict the next over</h2>
      {props.targets.length > 1 ? (
        <fieldset className="mt-2">
          <legend className="text-sm text-slate-300">Which over?</legend>
          <div className="mt-1 flex flex-col gap-1">
            {props.targets.map((t, i) => (
              <label key={t.label} className="flex min-h-11 items-center gap-2 text-sm">
                <input type="radio" name="target" checked={i === targetIdx} onChange={() => setTargetIdx(i)} className={`h-5 w-5 ${focusRing}`} />
                {t.label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <p className="mt-1 text-sm text-slate-300">{target.label}. How many runs will it score?</p>
      )}

      {existing ? (
        <p ref={confirmation} tabIndex={-1} className="mt-3 rounded-lg bg-emerald-950 px-3 py-2 text-sm text-emerald-200 outline-none">
          Your prediction for this over: {BUCKET_LABEL[existing.bucket]} (pending). It cannot be changed.
        </p>
      ) : (
        <>
          <fieldset className="mt-3">
            <legend className="text-sm text-slate-300">Runs in the over</legend>
            <div className="mt-1 grid grid-cols-3 gap-2">
              {BUCKETS.map((b) => (
                <label
                  key={b}
                  className={`flex min-h-12 flex-col cursor-pointer items-center justify-center rounded-lg border px-2 text-center text-sm font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-sky-300 ${
                    bucket === b ? 'border-white bg-sky-700 text-white' : 'border-slate-500 bg-slate-700'
                  }`}
                >
                  <input type="radio" name="bucket" value={b} checked={bucket === b} onChange={() => setBucket(b)} className="sr-only" />
                  <span aria-hidden="true">{b}</span>
                  <span className="sr-only">{BUCKET_LABEL[b]}</span>
                  {bucket === b && <span aria-hidden="true" className="text-xs font-normal">Your pick</span>}
                </label>
              ))}
            </div>
          </fieldset>
          <button
            type="submit"
            disabled={!bucket || props.submitting}
            className={`mt-3 w-full ${primaryButton}`}
          >
            {props.submitting ? 'Saving…' : 'Lock in prediction'}
          </button>
        </>
      )}
      {props.error && <p role="alert" className="mt-2 text-sm text-red-300">{props.error}</p>}
    </form>
  );
}

function Results({ items }: { items: Parameters<typeof resultText>[0][] }) {
  return (
    <section aria-labelledby="results-title" className={card}>
      <h2 id="results-title" className="font-semibold">Your predictions</h2>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-slate-300">You have not predicted yet. Pick a range above.</p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-700">
          {items.slice(0, 10).map((it) => (
            <li key={it.id} className="py-2 text-sm text-slate-200">{resultText(it)}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Scoring() {
  return (
    <details className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-1 text-sm text-slate-300">
      <summary className={`cursor-pointer py-3 font-semibold text-slate-200 ${focusRing}`}>How scoring works</summary>
      <p className="pb-3">
        Before an over starts, pick how many runs it will score: 0-5, 6-10 or 11+. Predictions lock when the over's first ball is bowled, and you get one per over.
        When the over ends: 10 points for the right range, 3 for the next range along, otherwise 0. Wides and no-balls count as runs. An over cut short by the end of
        an innings scores nothing.
      </p>
    </details>
  );
}

function Board({ board, userId }: { board: BoardRow[]; userId: string | undefined }) {
  const { rows, own } = visibleRows(board, userId, 20);
  return (
    <section aria-labelledby="board-title" className={card}>
      <h2 id="board-title" className="font-semibold">Leaderboard</h2>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-slate-300">No predictions yet. Be the first.</p>
      ) : (
        <table className="mt-2 w-full text-sm">
          <caption className="sr-only">Top predictors by points</caption>
          <thead>
            <tr className="text-left text-slate-300">
              <th scope="col" className="w-10 py-1 font-medium"><span aria-hidden="true">#</span><span className="sr-only">Rank</span></th>
              <th scope="col" className="py-1 font-medium">Name</th>
              <th scope="col" className="w-16 py-1 text-right font-medium">Points</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => <BoardRowView key={r.userId} row={r} me={r.userId === userId} />)}
            {own && (
              <>
                <tr aria-hidden="true"><td colSpan={3} className="py-1 text-center text-slate-400">…</td></tr>
                <BoardRowView row={own} me />
              </>
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}

function BoardRowView({ row, me }: { row: BoardRow; me: boolean }) {
  return (
    <tr className={me ? 'bg-sky-500/15 font-semibold' : undefined}>
      <td className="py-1.5 tabular-nums">{row.rank}</td>
      <td className="break-words py-1.5 [overflow-wrap:anywhere]">{row.name}{me && <span className="text-sky-300"> (you)</span>}</td>
      <td className="py-1.5 text-right tabular-nums">{row.points}</td>
    </tr>
  );
}
