import { useState } from 'react';
import { HealthCheck } from './HealthCheck';

const TABS = ['Live', 'Predict', 'Chat', 'Ask'] as const;
type Tab = (typeof TABS)[number];

export function App() {
  const [tab, setTab] = useState<Tab>('Live');

  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col bg-slate-900 text-slate-100">
      <header className="border-b border-slate-800 px-4 py-3">
        <h1 className="text-lg font-bold">Krikbuzz Live</h1>
      </header>

      <main className="flex-1 space-y-4 p-4 pb-24">
        <HealthCheck />
        <p className="text-sm text-slate-400">{tab} is not built yet.</p>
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
