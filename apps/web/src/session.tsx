import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { User } from '@krikbuzz/shared';
import * as client from './api';

interface Session {
  status: 'loading' | 'anonymous' | 'authenticated';
  user: User | null;
  signIn(mode: 'login' | 'signup', input: { email: string; password: string; name: string }): Promise<void>;
  signOut(): void;
}

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<Session['status']>('loading');

  // Restore the session on load from the stored token.
  useEffect(() => {
    let live = true;
    client
      .restoreSession()
      .then((u) => live && (setUser(u), setStatus(u ? 'authenticated' : 'anonymous')))
      .catch(() => live && setStatus('anonymous')); // offline at load: show the sign-in form, token stays stored
    return () => {
      live = false;
    };
  }, []);

  const signIn = useCallback<Session['signIn']>(async (mode, input) => {
    const u = mode === 'signup' ? await client.signup(input) : await client.login({ email: input.email, password: input.password });
    setUser(u);
    setStatus('authenticated');
  }, []);

  const signOut = useCallback(() => {
    client.logout();
    setUser(null);
    setStatus('anonymous');
  }, []);

  const value = useMemo(() => ({ status, user, signIn, signOut }), [status, user, signIn, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSession must be used inside SessionProvider');
  return s;
}
