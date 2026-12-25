import { useCallback, useEffect, useRef, useState } from 'react';
import { chatHistoryResponseSchema, chatResponseSchema } from '@krikbuzz/shared';
import { api } from './api';
import { announceText, catchUp, chatError, mergeMessages, type ChatFailure, type ChatMsg } from './chat';
import type { Connection } from './live';
import { openRoomSocket } from './roomSocket';

export interface ChatState {
  loading: boolean;
  error: string | null; // the history could not load
  messages: ChatMsg[];
  hasMore: boolean;
  loadingOlder: boolean;
  connection: Connection;
  announcement: string; // polite live-region text, at most one update per ANNOUNCE_MS
  sending: boolean;
  failure: ChatFailure | null;
  send(text: string): Promise<boolean>; // true when the message was accepted
  loadOlder(): void;
  clearFailure(): void;
  reload(): void;
}

const ANNOUNCE_MS = 2000;
const PAGE = 50;
const route = (matchId: string) => `/api/matches/${matchId}/chat`;
const normalise = (list: { id: string | number; userId: string; name: string; text: string; ts: string }[]): ChatMsg[] => list.map((m) => ({ ...m, id: String(m.id) }));

// History over HTTP, live messages over the room socket. Chat is never replayed by the socket (D36), so every
// (re)connect refetches the newest page and merges it: a message missed while offline shows up, none shows twice.
export function useChat(matchId: string, myId: string | undefined): ChatState {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [connection, setConnection] = useState<Connection>('live') /* until the socket says otherwise: no warning flashes while it opens */;
  const [announcement, setAnnouncement] = useState('');
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<ChatFailure | null>(null);
  const [tick, setTick] = useState(0);
  const myIdRef = useRef(myId);
  myIdRef.current = myId;
  const errorRef = useRef<string | null>(null);
  errorRef.current = error;
  const messagesRef = useRef<ChatMsg[]>([]);
  messagesRef.current = messages;
  const pending = useRef<ChatMsg[]>([]); // other people's messages not yet announced
  const announceTimer = useRef<ReturnType<typeof setTimeout>>();

  const fetchNewest = useCallback(async () => {
    const known = messagesRef.current.at(-1)?.id; // before the request: a live message may arrive while it runs
    const { messages: newest, hasMore: more } = chatHistoryResponseSchema.parse(await api(`${route(matchId)}?limit=${PAGE}`));
    const page = { messages: normalise(newest), hasMore: more };
    setMessages((cur) => catchUp(cur, page, known).messages);
    if (catchUp([], page, known).restart) setHasMore(true);
  }, [matchId]);

  // First load (and Try again).
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    setMessages([]);
    setHasMore(false);
    messagesRef.current = [];
    fetchNewest()
      .catch(() => live && setError('Check your connection and try again.'))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [fetchNewest, tick]);

  useEffect(() => {
    const flush = () => {
      announceTimer.current = undefined;
      const batch = pending.current;
      pending.current = [];
      setAnnouncement(announceText(batch));
    };
    const stop = openRoomSocket(matchId, {
      onStatus: setConnection,
      onOpen: () => {
        if (errorRef.current) setTick((n) => n + 1); // the first load failed and the server is back: load again
        else void fetchNewest().catch(() => undefined); // heals what a dropped connection missed
      },
      onMessage: (m) => {
        if (m.type !== 'chat' || m.matchId !== matchId) return;
        const msg = normalise([m.message])[0]!;
        setMessages((cur) => mergeMessages(cur, [msg]));
        if (msg.userId === myIdRef.current) return; // you know what you wrote
        pending.current.push(msg);
        announceTimer.current ??= setTimeout(flush, ANNOUNCE_MS);
      },
    });
    return () => {
      stop();
      clearTimeout(announceTimer.current);
      announceTimer.current = undefined;
      pending.current = [];
    };
  }, [matchId, fetchNewest]);

  const send = useCallback(
    async (text: string) => {
      setSending(true);
      setFailure(null);
      try {
        const { message } = chatResponseSchema.parse(await api(route(matchId), { body: { text } }));
        setMessages((cur) => mergeMessages(cur, normalise([message])));
        return true;
      } catch (err) {
        setFailure(chatError(err));
        return false;
      } finally {
        setSending(false);
      }
    },
    [matchId],
  );

  const clearFailure = useCallback(() => setFailure(null), []);

  const loadOlder = useCallback(() => {
    const oldest = messagesRef.current[0];
    if (!oldest || loadingOlder) return;
    setLoadingOlder(true);
    api(`${route(matchId)}?limit=${PAGE}&before=${oldest.id}`)
      .then((raw) => {
        const page = chatHistoryResponseSchema.parse(raw);
        setMessages((cur) => mergeMessages(cur, normalise(page.messages)));
        setHasMore(page.hasMore);
      })
      .catch(() => setFailure({ text: 'Could not load older messages. Try again.' }))
      .finally(() => setLoadingOlder(false));
  }, [matchId, loadingOlder]);

  return {
    loading, error, messages, hasMore, loadingOlder, connection, announcement, sending, failure,
    send, loadOlder, clearFailure, reload: () => setTick((n) => n + 1),
  };
}
