import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { MAX_LEN, atBottom, clock, cooldownText, type ChatMsg } from './chat';
import { connectionLabel } from './live';
import { useSession } from './session';
import { useChat } from './useChat';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300';

export function ChatTab({ matchId = 'demo' }: { matchId?: string }) {
  const { status, user } = useSession();
  const c = useChat(matchId, user?.id);

  if (c.loading) {
    return (
      <div aria-busy="true" className="space-y-3">
        <p role="status" className="sr-only">Loading chat</p>
        <div className="h-64 animate-pulse rounded-xl bg-slate-800" />
        <div className="h-12 animate-pulse rounded-xl bg-slate-800" />
      </div>
    );
  }
  if (c.error) {
    return (
      <section aria-labelledby="chat-error" className="rounded-xl border border-red-500/40 bg-slate-800 p-4">
        <h2 id="chat-error" className="font-semibold text-red-300">Could not load the chat</h2>
        <p role="alert" className="mt-1 text-sm text-slate-300">{c.error}</p>
        <button type="button" onClick={c.reload} className={`mt-3 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white ${focusRing}`}>Try again</button>
      </section>
    );
  }

  const live = c.connection === 'live';
  return (
    <div className="space-y-3">
      <p role="status" aria-live="polite" className={`flex h-6 items-center gap-2 text-sm font-medium ${live ? 'text-emerald-300' : c.connection === 'reconnecting' ? 'text-amber-200' : 'text-red-300'}`}>
        <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 rounded-full ${live ? 'bg-emerald-400' : c.connection === 'reconnecting' ? 'bg-amber-400' : 'bg-red-400'}`} />
        {connectionLabel(c.connection)}
        {!live && <span className="font-normal text-slate-300">Messages will catch up when the connection is back.</span>}
      </p>

      <MessageList messages={c.messages} myId={user?.id} hasMore={c.hasMore} loadingOlder={c.loadingOlder} onOlder={c.loadOlder} />

      {status === 'authenticated' ? (
        <Composer sending={c.sending} failure={c.failure} onSend={c.send} onEdit={c.clearFailure} />
      ) : (
        <section aria-labelledby="chat-signin" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
          <h2 id="chat-signin" className="font-semibold">Join the chat</h2>
          <p className="mt-1 text-sm text-slate-300">
            {status === 'loading' ? 'Checking your session…' : 'Sign in or create an account with the form below to send messages. You can read the chat without one.'}
          </p>
        </section>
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
        className={`h-[55dvh] min-h-64 overflow-y-auto rounded-xl border border-slate-700 bg-slate-800 p-3 ${focusRing}`}
      >
        {props.hasMore && (
          <button type="button" onClick={props.onOlder} disabled={props.loadingOlder} className={`mb-3 w-full rounded-lg bg-slate-700 px-3 py-2 text-sm font-medium disabled:opacity-60 ${focusRing}`}>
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
                  <span className={`font-semibold ${m.userId === props.myId ? 'text-sky-300' : 'text-slate-100'}`}>{m.name}{m.userId === props.myId && ' (you)'}</span>
                  <time dateTime={m.ts} className="text-xs text-slate-400">{clock(m.ts)}</time>
                </p>
                {/* Plain text on purpose: React escapes it, and nothing here turns a message into markup or a link. */}
                <p className="whitespace-pre-wrap break-words text-slate-200">{m.text}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
      {unread > 0 && (
        <button type="button" onClick={jump} className={`absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-lg ${focusRing}`}>
          {unread === 1 ? '1 new message' : `${unread} new messages`} ↓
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
        className={`w-full resize-none rounded-lg border border-slate-600 bg-slate-900 p-2 text-sm ${focusRing}`}
      />
      <div className="mt-2 flex items-center justify-between gap-3">
        <span id="chat-count" className={`text-xs tabular-nums ${text.length >= MAX_LEN - 20 ? 'text-amber-200' : 'text-slate-400'}`}>
          {text.length}/{MAX_LEN}<span className="sr-only"> characters</span>
        </span>
        <button type="submit" disabled={!canSend} className={`min-h-11 rounded-lg bg-sky-600 px-5 py-2 text-sm font-semibold text-white disabled:opacity-50 ${focusRing}`}>
          {props.sending ? 'Sending…' : cooldown > 0 ? `Wait ${cooldown}s` : 'Send'}
        </button>
      </div>
      <p id="chat-failure" role={failureText ? 'alert' : undefined} className="mt-2 min-h-5 text-sm text-red-300">{failureText}</p>
      {cooldown > 0 && <p aria-hidden="true" className="text-xs text-slate-400">{cooldownText(cooldown)}</p>}
    </form>
  );
}
