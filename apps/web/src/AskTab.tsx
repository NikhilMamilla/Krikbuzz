import { useEffect, useRef, useState, type FormEvent } from 'react';
import { askResponseSchema } from '@krikbuzz/shared';
import { api } from './api';
import { MAX_QUESTION, SUGGESTIONS, askFailure, type AskFailure } from './ask';
import { card, focusRing, plainButton, primaryButton } from './ui';

type Reply = ReturnType<typeof askResponseSchema.parse>;
type View =
  | { kind: 'idle' }
  | { kind: 'asking'; question: string }
  | { kind: 'answer'; question: string; reply: Reply }
  | { kind: 'failed'; question: string; failure: AskFailure };

export function AskTab({ matchId }: { matchId: string }) {
  const [text, setText] = useState('');
  const [view, setView] = useState<View>({ kind: 'idle' });
  const [cooldown, setCooldown] = useState(0);
  const latest = useRef(0); // only the newest question may write the answer
  useEffect(() => () => { latest.current = -1; }, []);
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const busy = view.kind === 'asking';
  const blocked = busy || cooldown > 0;

  const ask = async (question: string) => {
    if (blocked || !question) return;
    const id = ++latest.current;
    setView({ kind: 'asking', question });
    try {
      const reply = askResponseSchema.parse(await api(`/api/matches/${matchId}/ask`, { body: { question } }));
      if (latest.current === id) setView({ kind: 'answer', question, reply });
    } catch (err) {
      if (latest.current !== id) return;
      const failure = askFailure(err);
      if (failure.retryAfter) setCooldown(failure.retryAfter);
      setView({ kind: 'failed', question, failure });
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(text.trim());
  };

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <section aria-labelledby="ask-title" className={card}>
        <h2 id="ask-title" className="font-semibold">Ask the match</h2>
        <p id="ask-help" className="mt-1 text-sm text-slate-300">Answers are worked out from the balls bowled in this match and the one before.</p>
        <form onSubmit={submit} className="mt-3">
          <label htmlFor="ask-text" className="sr-only">Your question</label>
          <input
            id="ask-text"
            type="text"
            value={text}
            maxLength={MAX_QUESTION}
            autoComplete="off"
            enterKeyHint="send"
            placeholder="Who is the top scorer?"
            aria-describedby="ask-help"
            onChange={(e) => setText(e.target.value)}
            className={`min-h-11 w-full rounded-lg border border-slate-500 bg-slate-950 px-3 py-2 text-base placeholder:text-slate-400 ${focusRing}`}
          />
          <button type="submit" disabled={blocked || !text.trim()} className={`mt-2 w-full ${primaryButton}`}>
            {busy ? 'Working it out…' : cooldown > 0 ? `Wait ${cooldown}s` : 'Ask'}
          </button>
        </form>
      </section>

      {/* Always in the page, so a screen reader announces what appears in it. */}
      <div aria-live="polite" aria-busy={busy}>
        <Result view={view} />
      </div>
      {view.kind === 'failed' && (
        <button type="button" disabled={blocked} onClick={() => void ask(view.question)} className={plainButton}>
          {cooldown > 0 ? `Wait ${cooldown}s` : 'Ask again'}
        </button>
      )}

      <section aria-labelledby="ask-suggested">
        <h2 id="ask-suggested" className="font-semibold">Suggested questions</h2>
        <ul className="mt-2 flex flex-wrap gap-2">
          {SUGGESTIONS.map((s) => (
            <li key={s}>
              <button type="button" aria-disabled={blocked} onClick={() => { setText(s); void ask(s); }} className={`min-h-11 rounded-full border border-slate-500 bg-slate-800 px-4 py-2 text-left text-sm text-slate-100 aria-disabled:opacity-50 ${focusRing}`}>
                {s}
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Result({ view }: { view: View }) {
  if (view.kind === 'idle') return null;
  const box = 'rounded-xl border bg-slate-800 p-4';
  const question = <p className="break-words text-sm text-slate-300">{view.question}</p>;
  if (view.kind === 'asking') {
    return (
      <div className={`${box} border-slate-700`}>
        {question}
        <p className="mt-2 text-slate-300">Looking through the balls…</p>
      </div>
    );
  }
  if (view.kind === 'failed') {
    return (
      <div className={`${box} border-red-500/40`}>
        {question}
        <p className="mt-2 text-red-300">{view.failure.text}</p>
      </div>
    );
  }
  const { answer, answerable, evidence = [] } = view.reply;
  if (answerable === false) {
    return (
      <div className={`${box} border-amber-400/40`}>
        {question}
        <p className="mt-2 text-amber-100">{answer}</p>
      </div>
    );
  }
  return (
    <div className={`${box} border-slate-700`}>
      {question}
      <p className="mt-2 text-base font-medium text-slate-100">{answer}</p>
      {evidence.length > 0 && (
        <dl aria-label="Evidence" className="mt-3 divide-y divide-slate-700 border-t border-slate-700 text-sm">
          {evidence.map((e) => (
            <div key={e.label} className="flex justify-between gap-4 py-1.5">
              <dt className="text-slate-300">{e.label}</dt>
              <dd className="text-right font-medium tabular-nums text-slate-200">{e.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
