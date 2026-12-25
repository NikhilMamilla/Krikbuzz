import { Component, useEffect, useState, type ReactNode } from 'react';

// The few pieces every screen shares.
export const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink';
const off = 'disabled:border-rule disabled:bg-sunk disabled:text-muted disabled:no-underline aria-disabled:border-rule aria-disabled:bg-sunk aria-disabled:text-muted';
// The one main action of a screen; everything else is plain, or danger when it stops something.
export const primaryButton = `min-h-11 rounded-lg border border-btn bg-btn px-5 py-2 text-sm font-semibold text-onbtn underline-offset-4 hover:underline ${off} ${focusRing}`;
export const outlined = `min-h-11 border border-ink text-sm text-ink hover:bg-sunk ${off} ${focusRing}`;
export const plainButton = `rounded-lg px-4 py-2 font-medium ${outlined}`;
export const card = 'rounded-xl border border-rule bg-card p-4';
export const keyCard = 'rounded-xl border-2 border-accent bg-card p-4'; // the one box of a screen to look at first
export const field = `rounded-lg border bg-field text-base text-ink placeholder:text-muted ${focusRing}`; // add border-edge, or border-stop with a message
export const warnBox = 'rounded-xl border border-warn bg-warnbg p-4 text-sm text-warn';
export const errorBox = 'rounded-xl border border-stop bg-stopbg p-4';

// Only on words a model wrote, never on the server's own sentences.
export const AiTag = () => <span className="mr-1.5 inline-block rounded bg-modelbg px-1.5 text-xs font-semibold text-model">AI</span>;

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
      <p role="status" className={slow ? `${card} text-sm` : 'sr-only'}>
        {label}…{slow && ' The server may be waking up: it sleeps when nobody is watching, and a start can take about a minute. This page carries on by itself.'}
      </p>
      {blocks.map((height, i) => (
        <div key={i} aria-hidden="true" className={`${height} rounded-xl bg-sunk motion-safe:animate-pulse`} />
      ))}
    </div>
  );
}

export function LoadError({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return (
    <section aria-label={title} className={errorBox}>
      <div role="alert">
        <h2 className="font-semibold text-stop">{title}</h2>
        <p className="mt-1 text-sm">{message}</p>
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
      <p className="mt-1 text-sm text-muted">{checking ? 'Checking your session…' : text}</p>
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
