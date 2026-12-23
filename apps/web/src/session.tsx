import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { User } from '@krikbuzz/shared';
import * as client from './api';
import { forgetBrowser } from './push';

interface Session {
  status: 'loading' | 'anonymous' | 'authenticated';
  user: User | null;
  expired: boolean; // the server ended the session; cleared by the next login
  signIn(mode: 'login' | 'signup', input: { email: string; password: string; name: string }): Promise<void>;
  signOut(): void;
}

const RESTORE_RETRY_MS = 5000;
const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<Session['status']>('loading');
  const [expired, setExpired] = useState(false);

  // Restore the session on load from the stored token. When the server can not be reached the page is usable logged out
  // meanwhile, and the token is tried again until there is an answer or somebody logs in or out.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    client.setExpiredHandler(() => {
      setUser(null);
      setStatus('anonymous');
      setExpired(true);
    });
    const token = client.tokenStore.get();
    const restore = () => {
      if (client.tokenStore.get() !== token) return;
      client
        .restoreSession()
        .then((u) => {
          if (!live || (u && client.tokenStore.get() !== token)) return;
          if (u) setUser(u);
          setStatus((s) => (u ? 'authenticated' : s === 'loading' ? 'anonymous' : s));
        })
        .catch(() => {
          if (!live) return;
          setStatus((s) => (s === 'loading' ? 'anonymous' : s));
          timer = setTimeout(restore, RESTORE_RETRY_MS);
        });
    };
    restore();
    return () => {
      live = false;
      clearTimeout(timer);
      client.setExpiredHandler(undefined);
    };
  }, []);

  const signIn = useCallback<Session['signIn']>(async (mode, input) => {
    const u = mode === 'signup' ? await client.signup(input) : await client.login({ email: input.email, password: input.password });
    setUser(u);
    setStatus('authenticated');
    setExpired(false);
  }, []);

  const signOut = useCallback(() => {
    client.logout();
    void forgetBrowser().catch(() => undefined);
    setUser(null);
    setStatus('anonymous');
    setExpired(false);
  }, []);

  const value = useMemo(() => ({ status, user, expired, signIn, signOut }), [status, user, expired, signIn, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession must be used inside SessionProvider');
  return s;
}
