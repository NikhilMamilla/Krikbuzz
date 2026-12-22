import { useState } from 'react';
import { AuthForm } from './AuthForm';
import { ChatTab } from './ChatTab';
import { HealthCheck } from './HealthCheck';
import { LiveTab } from './LiveTab';
import { PredictTab } from './PredictTab';
import { SessionProvider, useSession } from './session';

const TABS = ['Live', 'Predict', 'Chat', 'Ask'] as const;
type Tab = (typeof TABS)[number];

export function App() {
  return (
    <SessionProvider>
      <Shell />
    </SessionProvider>
  );
}

function Shell() {
  const [tab, setTab] = useState<Tab>('Live');
  const { status, user, signOut } = useSession();

  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col bg-slate-900 text-slate-100">
      <header className="flex items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
        <h1 className="text-lg font-bold">Krikbuzz Live</h1>
        {user && (
          <div className="flex items-center gap-3 text-sm">
            <span aria-label="Signed in as">{user.name}</span>
            <button
              type="button"
              onClick={signOut}
              className="rounded-lg bg-slate-700 px-3 py-1.5 font-medium focus-visible:outline-2 focus-visible:outline-sky-400"
            >
              Log out
            </button>
          </div>
        )}
      </header>

      <main className="flex-1 space-y-4 p-4 pb-24">
        {/* Reading the match needs no account (rule 20): the Live tab comes first, sign-in sits below it. */}
        {tab === 'Live' ? <LiveTab /> : tab === 'Predict' ? <PredictTab /> : tab === 'Chat' ? <ChatTab /> : <p className="text-sm text-slate-400">{tab} is not built yet.</p>}
        {status === 'loading' && (
          <p role="status" className="text-slate-300">
            Loading…
          </p>
        )}
        {status === 'anonymous' && <AuthForm />}
        {status === 'authenticated' && <p className="text-slate-300">Signed in as {user?.name} ({user?.role}).</p>}
        <HealthCheck />
      </main>

      <nav aria-label="Primary" className="fixed inset-x-0 bottom-0 border-t border-slate-800 bg-slate-950">
        <ul className="mx-auto flex max-w-xl">
          {TABS.map((t) => (
            <li key={t} className="flex-1">
              <button
                type="button"
                aria-current={t === tab ? 'page' : undefined}
                onClick={() => setTab(t)}
                className={`w-full px-2 py-3 text-sm focus-visible:outline-2 focus-visible:outline-sky-400 ${
                  t === tab ? 'font-semibold text-sky-400' : 'text-slate-400'
                }`}
              >
                {t}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
