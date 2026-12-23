import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { MAX_LEN, atBottom, clock, cooldownText, type ChatMsg } from './chat';
import { useSession } from './session';
import { focusRing, LoadError, Loading, LoginPrompt, plainButton, primaryButton } from './ui';
import { useChat } from './useChat';


export function ChatTab({ matchId, onLogin }: { matchId: string; onLogin: () => void }) {
  const { status, user } = useSession();
  const c = useChat(matchId, user?.id);

  if (c.loading) return <Loading label="Loading the chat" blocks={['h-64', 'h-24']} />;
  if (c.error) return <LoadError title="Could not load the chat" message={c.error} onRetry={c.reload} />;

  return (
    <div className="mx-auto max-w-2xl space-y-3">
      <h2 className="font-semibold">Match chat</h2>
      {c.connection !== 'live' && <p className="text-sm text-amber-200">The connection is down. Messages catch up when it is back.</p>}

      <MessageList messages={c.messages} myId={user?.id} hasMore={c.hasMore} loadingOlder={c.loadingOlder} onOlder={c.loadOlder} />

      {status === 'authenticated' ? (
        <Composer sending={c.sending} failure={c.failure} onSend={c.send} onEdit={c.clearFailure} />
      ) : (
        <>
          {c.failure && <p role="alert" className="text-sm text-red-300">{c.failure.text}</p>}
          <LoginPrompt title="Join the chat" text="Anyone can read along. Log in to write." checking={status === 'loading'} onLogin={onLogin} />
        </>
      )}
      {/* Polite and rate-limited: one short sentence per burst, never the whole list. */}
      <p aria-live="polite" aria-atomic="true" className="sr-only">{c.announcement}</p>
    </div>
  );
}

function MessageList(props: { messages: ChatMsg[]; myId: string | undefined; hasMore: boolean; loadingOlder: boolean; onOlder: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true); // the reader is at the bottom, so new messages keep it there
  const lastId = useRef<string | undefined>(undefined);
  const [unread, setUnread] = useState(0);

  // Only a message that is NEWER than the last one moves the view; older pages added at the top do not.
  useLayoutEffect(() => {
    const el = box.current;
    const newest = props.messages[props.messages.length - 1]?.id;
    if (!el) return;
    const added = newest !== undefined && newest !== lastId.current;
    lastId.current = newest;
    if (!added) return;
    if (pinned.current) el.scrollTop = el.scrollHeight;
    else setUnread((n) => n + 1);
  }, [props.messages]);

  const jump = () => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
    pinned.current = true;
    setUnread(0);
  };

  return (
    <div className="relative">
      <div
        ref={box}
        tabIndex={0}
        role="region"
        aria-label="Chat messages"
        onScroll={(e) => {
          pinned.current = atBottom(e.currentTarget);
          if (pinned.current) setUnread(0);
        }}
        className={`h-[45dvh] min-h-64 overflow-y-auto rounded-xl border border-slate-700 bg-slate-800 p-3 ${focusRing}`}
      >
        {props.hasMore && (
          <button type="button" onClick={props.onOlder} disabled={props.loadingOlder} className={`mb-3 w-full ${plainButton}`}>
            {props.loadingOlder ? 'Loading…' : 'Show older messages'}
          </button>
        )}
        {props.messages.length === 0 ? (
          <p className="py-8 text-center text-sm text-slate-300">No messages yet. Say hello to the room.</p>
        ) : (
          <ul className="space-y-2">
            {props.messages.map((m) => (
              <li key={m.id} className="text-sm">
                <p className="flex items-baseline gap-2">
                  <span className={`min-w-0 font-semibold [overflow-wrap:anywhere] ${m.userId === props.myId ? 'text-sky-300' : 'text-slate-100'}`}>{m.name}{m.userId === props.myId && ' (you)'}</span>
                  <time dateTime={m.ts} className="shrink-0 text-xs text-slate-300">{clock(m.ts)}</time>
                </p>
                {/* Plain text on purpose: React escapes it, and nothing here turns a message into markup or a link. */}
                <p className="whitespace-pre-wrap text-slate-200 [overflow-wrap:anywhere]">{m.text}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
      {unread > 0 && (
        <button type="button" onClick={jump} className={`absolute bottom-3 left-1/2 -translate-x-1/2 shadow-lg ${primaryButton}`}>
          {unread === 1 ? '1 new message' : `${unread} new messages`}
        </button>
      )}
    </div>
  );
}

function Composer(props: { sending: boolean; failure: { text: string; retryAfter?: number } | null; onSend: (text: string) => Promise<boolean>; onEdit: () => void }) {
  const [text, setText] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const { onEdit } = props;

  // A 429 starts a countdown from Retry-After; the text stays in the box.
  const wait = props.failure?.retryAfter;
  useEffect(() => {
    if (wait) setCooldown(wait);
  }, [props.failure, wait]);
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => {
      setCooldown((n) => n - 1);
      if (cooldown === 1) onEdit(); // the wait is over: the "too fast" message no longer applies
    }, 1000);
    return () => clearTimeout(t);
  }, [cooldown, onEdit]);

  const trimmed = text.trim();
  const canSend = trimmed.length > 0 && !props.sending && cooldown <= 0;
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSend) return;
    if (await props.onSend(trimmed)) setText(''); // on any failure the text stays so it can be fixed and sent again
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  const failureText = props.failure?.text ?? null; // announced once; the ticking countdown below is visual only
  return (
    <form onSubmit={submit} aria-label="Send a message" className="rounded-xl border border-slate-700 bg-slate-800 p-3">
      <label htmlFor="chat-text" className="sr-only">Message</label>
      <textarea
        id="chat-text"
        value={text}
        maxLength={MAX_LEN}
        rows={2}
        placeholder="Say something about the match"
        onChange={(e) => { setText(e.target.value); if (props.failure) props.onEdit(); }}
        onKeyDown={onKey}
        aria-describedby="chat-count chat-failure"
        className={`w-full resize-none rounded-lg border border-slate-500 bg-slate-950 p-2 text-base placeholder:text-slate-400 ${focusRing}`}
      />
      <div className="mt-2 flex items-center justify-between gap-3">
        <span id="chat-count" className={`text-xs tabular-nums ${text.length >= MAX_LEN - 20 ? 'text-amber-200' : 'text-slate-400'}`}>
          {text.length}/{MAX_LEN}<span className="sr-only"> characters</span>
        </span>
        <button type="submit" disabled={!canSend} className={primaryButton}>
          {props.sending ? 'Sending…' : cooldown > 0 ? `Wait ${cooldown}s` : 'Send'}
        </button>
      </div>
      <p id="chat-failure" role={failureText ? 'alert' : undefined} className="mt-2 min-h-5 text-sm text-red-300">{failureText}</p>
      {cooldown > 0 && <p aria-hidden="true" className="text-xs text-slate-400">{cooldownText(cooldown)}</p>}
    </form>
  );
}
