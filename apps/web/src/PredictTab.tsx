import { useEffect, useState } from 'react';
import { BUCKETS, type PredictionBucket } from '@krikbuzz/shared';
import { connectionLabel } from './live';
import { BUCKET_LABEL, findPrediction, resultText, targetsOf, visibleRows, type BoardRow } from './predict';
import { useSession } from './session';
import { usePredictions } from './usePredictions';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300';

export function PredictTab({ matchId = 'demo' }: { matchId?: string }) {
  const { status, user } = useSession();
  const p = usePredictions(matchId, status === 'authenticated');

  if (p.loading) {
    return (
      <div aria-busy="true" className="space-y-4">
        <p role="status" className="sr-only">Loading predictions</p>
        <div className="h-40 animate-pulse rounded-xl bg-slate-800" />
        <div className="h-48 animate-pulse rounded-xl bg-slate-800" />
      </div>
    );
  }
  if (p.error) {
    return (
      <section aria-labelledby="pred-error" className="rounded-xl border border-red-500/40 bg-slate-800 p-4">
        <h2 id="pred-error" className="font-semibold text-red-300">Could not load predictions</h2>
        <p role="alert" className="mt-1 text-sm text-slate-300">{p.error}</p>
        <button type="button" onClick={p.reload} className={`mt-3 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white ${focusRing}`}>Try again</button>
      </section>
    );
  }

  const targets = targetsOf(p.window);
  return (
    <div className="space-y-4">
      <p role="status" aria-live="polite" className={`flex h-6 items-center gap-2 text-sm font-medium ${p.connection === 'live' ? 'text-emerald-300' : p.connection === 'reconnecting' ? 'text-amber-200' : 'text-red-300'}`}>
        <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${p.connection === 'live' ? 'bg-emerald-400' : p.connection === 'reconnecting' ? 'bg-amber-400' : 'bg-red-400'}`} />
        {connectionLabel(p.connection)}
      </p>

      {status === 'authenticated' ? (
        <PredictForm targets={targets} mine={p.mine} submitting={p.submitting} error={p.submitError} onSubmit={p.submit} />
      ) : (
        <section aria-labelledby="pred-signin" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
          <h2 id="pred-signin" className="font-semibold">Predict the next over</h2>
          <p className="mt-1 text-sm text-slate-300">
            {status === 'loading' ? 'Checking your session…' : 'Sign in or create an account with the form below to make predictions. You can watch the leaderboard without one.'}
          </p>
        </section>
      )}

      {status === 'authenticated' && <Results items={p.mine} />}
      <Scoring />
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
  // a new window means a new choice
  useEffect(() => setBucket(null), [target?.round, target?.innings, target?.over]);

  if (!target) {
    return (
      <section aria-labelledby="pred-title" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
        <h2 id="pred-title" className="font-semibold">Predict the next over</h2>
        <p className="mt-1 text-sm text-slate-300">No over is open for predictions right now. The next one opens in a moment.</p>
      </section>
    );
  }

  return (
    <form
      aria-labelledby="pred-title"
      className="rounded-xl border border-slate-700 bg-slate-800 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (bucket && !existing) void props.onSubmit(target, bucket);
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
        <p role="status" className="mt-3 rounded-lg bg-emerald-500/15 px-3 py-2 text-sm text-emerald-200">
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
                  className={`flex min-h-12 cursor-pointer items-center justify-center rounded-lg border px-2 text-center text-sm font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-sky-300 ${
                    bucket === b ? 'border-sky-400 bg-sky-600 text-white' : 'border-slate-600 bg-slate-700'
                  }`}
                >
                  <input type="radio" name="bucket" value={b} checked={bucket === b} onChange={() => setBucket(b)} className="sr-only" />
                  <span>{b}<span className="sr-only"> ({BUCKET_LABEL[b]})</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          <button
            type="submit"
            disabled={!bucket || props.submitting}
            className={`mt-3 min-h-11 w-full rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 ${focusRing}`}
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
    <section aria-labelledby="results-title" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
      <h2 id="results-title" className="text-sm font-semibold text-slate-300">Your predictions</h2>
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
    <details className="rounded-xl border border-slate-700 bg-slate-800 p-4 text-sm text-slate-300">
      <summary className={`cursor-pointer font-semibold text-slate-200 ${focusRing}`}>How scoring works</summary>
      <p className="mt-2">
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
    <section aria-labelledby="board-title" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
      <h2 id="board-title" className="text-sm font-semibold text-slate-300">Leaderboard</h2>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-slate-300">No predictions yet. Be the first.</p>
      ) : (
        <table className="mt-2 w-full text-sm">
          <caption className="sr-only">Top predictors by points</caption>
          <thead>
            <tr className="text-left text-slate-400">
              <th scope="col" className="w-10 py-1 font-medium">#</th>
              <th scope="col" className="py-1 font-medium">Name</th>
              <th scope="col" className="w-16 py-1 text-right font-medium">Points</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => <BoardRowView key={r.userId} row={r} me={r.userId === userId} />)}
            {own && (
              <>
                <tr aria-hidden="true"><td colSpan={3} className="py-1 text-center text-slate-500">…</td></tr>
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
      <td className="py-1.5">{row.name}{me && <span className="text-sky-300"> (you)</span>}</td>
      <td className="py-1.5 text-right tabular-nums">{row.points}</td>
    </tr>
  );
}
