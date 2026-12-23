import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { InningsCard } from '@krikbuzz/shared';
import { isUnreachable } from './api';
import { OFFLINE_RETRY_MS } from './live';
import { fetchCard, readSavedCard, savedTime, type SavedCard } from './savedCard';
import { card, LoadError, Loading } from './ui';
import { useOnline } from './useOnline';

// Batting, bowling and fall of wickets of this innings and the one before. `lastSeq` is the newest ball the page has:
// each new ball asks for the card again, one request at a time, and a failed refresh keeps the card that is shown.
// Without a network it shows the last card this browser received, and says when that was.
export function ScorecardTab({ matchId, lastSeq }: { matchId: string; lastSeq: number }) {
  const [shown, setShown] = useState<SavedCard | null>(null);
  const [error, setError] = useState<{ message: string; unreachable: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const online = useOnline();
  const run = useRef({ mounted: false, busy: false, again: false });

  useEffect(() => {
    const r = run.current;
    r.mounted = true;
    return () => void (r.mounted = false);
  }, []);

  useEffect(() => {
    const r = run.current;
    if (r.busy) return void (r.again = true);
    const load = async () => {
      r.busy = true;
      do {
        r.again = false;
        try {
          const next = await fetchCard(matchId);
          if (r.mounted) {
            setShown(next);
            setError(null);
          }
        } catch (err) {
          if (r.mounted) {
            setShown((s) => s ?? readSavedCard(matchId));
            setError({ message: err instanceof Error ? err.message : 'Please try again.', unreachable: isUnreachable(err) });
          }
        }
      } while (r.again && r.mounted);
      r.busy = false;
    };
    void load();
  }, [matchId, lastSeq, attempt, online]);

  // No new ball arrives while the server is away, so nothing else would ask again.
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setAttempt((n) => n + 1), OFFLINE_RETRY_MS);
    return () => clearTimeout(t);
  }, [error]);

  if (!shown) {
    if (!error) return <Loading label="Loading the scorecard" blocks={['h-72', 'h-40']} />;
    return <LoadError title="Could not load the scorecard" message={error.message} onRetry={() => { setError(null); setAttempt((n) => n + 1); }} />;
  }
  const offline = !online || error?.unreachable === true;
  const old = offline || error !== null;
  return (
    <div className="space-y-4">
      <p role="status" className={old ? 'rounded-xl border border-amber-300/60 bg-slate-800 p-4 text-sm text-amber-100' : 'sr-only'}>
        {old && `${offline ? 'Offline.' : 'Could not refresh just now.'} This scorecard was saved ${savedTime(shown.savedAt)}. It updates by itself once the connection is back.`}
      </p>
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        {shown.card.innings.map((i) => <Innings key={`${i.round}-${i.innings}`} i={i} old={old} />)}
      </div>
    </div>
  );
}

function Innings({ i, old }: { i: InningsCard; old: boolean }) {
  const id = `card-${i.round}-${i.innings}`;
  const x = i.extras;
  return (
    <section aria-labelledby={id} className={card}>
      <h2 id={id} className="font-semibold">
        {i.team} <span className="tabular-nums">{i.runs}/{i.wickets}</span> <span className="font-normal tabular-nums text-slate-300">({i.overs} overs)</span>
      </h2>
      <p className="mt-0.5 text-sm text-slate-300">{!i.current ? 'Previous innings' : old ? 'Batting at that time' : 'Batting now'} · Innings {i.innings} of 2 · Round {i.round}</p>

      <Table caption={`${i.team} batting`} head={['Batter', ['R', 'Runs'], ['B', 'Balls'], ['4s', 'Fours'], ['6s', 'Sixes'], ['SR', 'Strike rate']]}>
        {i.batting.map((b) => (
          <tr key={b.name}>
            <th scope="row" className="py-2 pr-2 text-left font-medium">
              {b.name}
              <span className="block text-xs font-normal text-slate-300">{b.out ? b.out.replace('_', ' ') : 'not out'}</span>
            </th>
            <Num bold>{b.runs}</Num><Num>{b.balls}</Num><Num>{b.fours}</Num><Num>{b.sixes}</Num><Num>{b.strikeRate.toFixed(1)}</Num>
          </tr>
        ))}
      </Table>
      <p className="mt-2 text-sm text-slate-300">
        Extras <span className="font-semibold tabular-nums text-slate-100">{x.total}</span> (wides {x.wides}, no-balls {x.noBalls}, byes {x.byes}, leg byes {x.legByes})
      </p>

      {i.bowling.length === 0 ? (
        <p className="mt-4 text-sm text-slate-300">No ball has been bowled in this innings yet.</p>
      ) : (
        <Table caption="Bowling" head={['Bowler', ['O', 'Overs'], ['R', 'Runs'], ['W', 'Wickets'], ['Econ', 'Runs per over']]}>
          {i.bowling.map((b) => (
            <tr key={b.name}>
              <th scope="row" className="py-2 pr-2 text-left font-medium">{b.name}</th>
              <Num>{b.overs}</Num><Num>{b.runs}</Num><Num bold>{b.wickets}</Num><Num>{b.economy.toFixed(2)}</Num>
            </tr>
          ))}
        </Table>
      )}

      <h3 className="mt-4 text-sm font-semibold">Fall of wickets</h3>
      {i.fallOfWickets.length === 0 ? (
        <p className="mt-1 text-sm text-slate-300">No wicket has fallen.</p>
      ) : (
        <ol className="mt-1 divide-y divide-slate-700 text-sm">
          {i.fallOfWickets.map((w) => (
            <li key={w.wicket} className="flex justify-between gap-3 py-1.5">
              <span className="min-w-0">{w.player}</span>
              <span className="shrink-0 tabular-nums text-slate-300">{w.runs}/{w.wicket} in {w.overs} overs</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// A header is plain text, or a short label with the word a screen reader should say.
function Table({ caption, head, children }: { caption: string; head: (string | [string, string])[]; children: ReactNode }) {
  return (
    <table className="mt-4 w-full text-sm">
      <caption className="pb-1 text-left font-semibold">{caption}</caption>
      <thead>
        <tr className="border-b border-slate-600 text-slate-300">
          {head.map((h) =>
            typeof h === 'string' ? (
              <th key={h} scope="col" className="py-1 text-left font-medium">{h}</th>
            ) : (
              <th key={h[1]} scope="col" className="py-1 pl-2 text-right font-medium">
                <span aria-hidden="true">{h[0]}</span>
                <span className="sr-only">{h[1]}</span>
              </th>
            ),
          )}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-700">{children}</tbody>
    </table>
  );
}

const Num = ({ children, bold }: { children: ReactNode; bold?: boolean }) => (
  <td className={`py-2 pl-2 text-right align-top tabular-nums ${bold ? 'font-semibold' : 'text-slate-200'}`}>{children}</td>
);
