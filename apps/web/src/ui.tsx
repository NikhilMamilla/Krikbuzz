import { Component, useEffect, useState, type ReactNode } from 'react';

// The few pieces every screen shares.
export const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300';
export const primaryButton = `min-h-11 rounded-lg bg-sky-700 px-5 py-2 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50 ${focusRing}`;
export const plainButton = `min-h-11 rounded-lg bg-slate-700 px-4 py-2 text-sm font-medium text-slate-100 hover:bg-slate-600 disabled:opacity-50 ${focusRing}`;
export const card = 'rounded-xl border border-slate-700 bg-slate-800 p-4';

const SLOW_AFTER_MS = 4000;

// Placeholder blocks, and after a few seconds the reason for the wait: the free host sleeps when nobody visits.
export function Loading({ label, blocks }: { label: string; blocks: string[] }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <div aria-busy="true" className="space-y-4">
      <p role="status" className={slow ? `${card} text-sm text-slate-200` : 'sr-only'}>
        {label}…{slow && ' The server may be waking up: it sleeps when nobody is watching, and a start can take about a minute. This page carries on by itself.'}
      </p>
      {blocks.map((height, i) => (
        <div key={i} aria-hidden="true" className={`${height} rounded-xl bg-slate-800 motion-safe:animate-pulse`} />
      ))}
    </div>
  );
}

export function LoadError({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return (
    <section aria-label={title} className="rounded-xl border border-red-400/60 bg-slate-800 p-4">
      <div role="alert">
        <h2 className="font-semibold text-red-300">{title}</h2>
        <p className="mt-1 text-sm text-slate-200">{message}</p>
      </div>
      <button type="button" onClick={onRetry} className={`mt-3 ${primaryButton}`}>
        Try again
      </button>
    </section>
  );
}

// Shown on the screens that need an account, in the place of the thing the account unlocks.
export function LoginPrompt({ title, text, checking, onLogin }: { title: string; text: string; checking: boolean; onLogin: () => void }) {
  return (
    <section aria-labelledby="login-prompt" className={card}>
      <h2 id="login-prompt" className="font-semibold">{title}</h2>
      <p className="mt-1 text-sm text-slate-300">{checking ? 'Checking your session…' : text}</p>
      {!checking && (
        <button type="button" onClick={onLogin} className={`mt-3 ${primaryButton}`}>
          Log in or sign up
        </button>
      )}
    </section>
  );
}

// A bug in one screen shows a message with a way out instead of a blank page.
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <LoadError title="This screen stopped working" message="Something went wrong while showing it. Try again, or open another screen." onRetry={() => this.setState({ failed: false })} />;
  }
}
