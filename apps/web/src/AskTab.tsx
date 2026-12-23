import { useEffect, useRef, useState, type FormEvent } from 'react';
import { askResponseSchema } from '@krikbuzz/shared';
import { api } from './api';
import { MAX_QUESTION, SUGGESTIONS, askFailure, type AskFailure } from './ask';
import { card, focusRing, plainButton, primaryButton } from './ui';
import { useReadAloud, useVoice } from './useVoice';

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
  const [aloud, setAloud] = useState(false); // read answers aloud: off until asked for
  const latest = useRef(0); // only the newest question may write the answer
  useEffect(() => () => { latest.current = -1; }, []);
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const busy = view.kind === 'asking';
  const blocked = busy || cooldown > 0;

  const reader = useReadAloud();
  const voice = useVoice(setText, (question) => void ask(question));
  const aloudNow = useRef(aloud); // an answer can arrive after the box was changed
  useEffect(() => { aloudNow.current = aloud; }, [aloud]);

  const ask = async (question: string) => {
    if (blocked || !question) return;
    voice.cancel();
    reader.stop();
    const id = ++latest.current;
    setView({ kind: 'asking', question });
    try {
      const reply = askResponseSchema.parse(await api(`/api/matches/${matchId}/ask`, { body: { question } }));
      if (latest.current !== id) return;
      setView({ kind: 'answer', question, reply });
      if (aloudNow.current) reader.speak(reply.answer);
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
          <div className="flex gap-2">
            <input
              id="ask-text"
              type="text"
              value={text}
              maxLength={MAX_QUESTION}
              autoComplete="off"
              enterKeyHint="send"
              placeholder="Who is the top scorer?"
              aria-describedby="ask-help"
              onChange={(e) => { voice.cancel(); setText(e.target.value); }}
              className={`min-h-11 min-w-0 flex-1 rounded-lg border border-slate-500 bg-slate-950 px-3 py-2 text-base placeholder:text-slate-400 ${focusRing}`}
            />
            {voice.supported && (
              <button
                type="button"
                aria-label={voice.listening ? 'Stop listening' : 'Ask by voice'}
                aria-describedby="ask-voice-help"
                aria-disabled={!voice.listening && blocked}
                onClick={() => { if (voice.listening) voice.stop(); else if (!blocked) { reader.stop(); voice.start(); } }}
                className={`flex min-h-11 w-12 shrink-0 items-center justify-center rounded-lg text-white aria-disabled:opacity-50 ${voice.listening ? 'bg-red-700 hover:bg-red-800' : 'bg-slate-700 hover:bg-slate-600'} ${focusRing}`}
              >
                {voice.listening ? <StopIcon /> : <MicIcon />}
              </button>
            )}
          </div>
          <button type="submit" disabled={blocked || !text.trim()} className={`mt-2 w-full ${primaryButton}`}>
            {busy ? 'Working it out…' : cooldown > 0 ? `Wait ${cooldown}s` : 'Ask'}
          </button>
        </form>
        {/* Always in the page, so that listening and any problem are announced. */}
        <p role="status" className={voice.listening ? 'mt-3 text-sm text-slate-100' : voice.error ? 'mt-3 text-sm text-amber-100' : ''}>
          {voice.listening ? 'Listening. Ask your question.' : voice.error}
        </p>
        {voice.supported && (
          <p id="ask-voice-help" className="mt-3 text-sm text-slate-300">
            The microphone uses the speech recognition of your browser, which may send the sound to an online service of its maker. We only receive the text.
          </p>
        )}
        {reader.supported && (
          <div className="mt-1 flex min-h-11 flex-wrap items-center justify-between gap-2">
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={aloud}
                onChange={(e) => {
                  setAloud(e.target.checked);
                  if (e.target.checked) reader.unlock();
                  else reader.stop();
                }}
                className={`size-5 accent-sky-500 ${focusRing}`}
              />
              Read answers aloud
            </label>
            {aloud && <button type="button" aria-disabled={!reader.speaking} onClick={reader.stop} className={`aria-disabled:opacity-50 ${plainButton}`}>Stop reading</button>}
          </div>
        )}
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

const MicIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);
const StopIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /></svg>
);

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
