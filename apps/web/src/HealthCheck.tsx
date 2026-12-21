import { useEffect, useState } from 'react';
import { PATHS, healthSchema } from '@krikbuzz/shared';

type State = { kind: 'loading' } | { kind: 'ok' } | { kind: 'error'; message: string };

export function HealthCheck() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const ctrl = new AbortController();
    setState({ kind: 'loading' });
    fetch(PATHS.health, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((body) => {
        healthSchema.parse(body);
        setState({ kind: 'ok' });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        setState({ kind: 'error', message: err instanceof Error ? err.message : 'Request failed' });
      });
    return () => ctrl.abort();
  }, [attempt]);

  return (
    <section aria-labelledby="health-title" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
      <h2 id="health-title" className="text-sm font-semibold text-slate-300">
        Server status
      </h2>
      <p role="status" className="mt-2 text-lg">
        {state.kind === 'loading' && 'Checking…'}
        {state.kind === 'ok' && <span className="text-emerald-400">Server is up</span>}
        {state.kind === 'error' && <span className="text-red-400">Server unreachable ({state.message})</span>}
      </p>
      {state.kind === 'error' && (
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          className="mt-3 rounded-lg bg-slate-700 px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-sky-400"
        >
          Try again
        </button>
      )}
    </section>
  );
}
