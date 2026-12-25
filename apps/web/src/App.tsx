import { useEffect, useRef, useState } from 'react';
import { AskTab } from './AskTab';
import { AuthForm } from './AuthForm';
import { ChatTab } from './ChatTab';
import { battingTeam } from './live';
import { LiveTab } from './LiveTab';
import { PredictTab } from './PredictTab';
import { Announcer, ScoreBar } from './ScoreBar';
import { hashOf, readRoute, TABS, type Tab } from './route';
import { fetchCard } from './savedCard';
import { ScorecardTab } from './ScorecardTab';
import { SessionProvider, useSession } from './session';
import { ThemeSwitch } from './ThemeSwitch';
import { ErrorBoundary, focusRing, plainButton, warnBox } from './ui';
import { useLiveMatch } from './useLiveMatch';

const MATCH_ID = 'demo';
const SAVE_CARD_AFTER_MS = 3000;

export function App() {
  return (
    <SessionProvider>
      <Shell />
    </SessionProvider>
  );
}

function Shell() {
  const [route, setRoute] = useState(() => readRoute(window.location.hash));
  const { tab, login: loggingIn } = route; // the login screen lies on top of the tab to come back to
  const { status, user, expired, signOut } = useSession();
  const { state, retry } = useLiveMatch(MATCH_ID); // here, not in the Live tab: the score stays live on every screen
  const main = useRef<HTMLElement>(null);

  const showLogin = loggingIn && !user;
  useEffect(() => {
    const onHash = () => setRoute(readRoute(window.location.hash)); // also Back and Forward
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const go = (next: Tab, login = false) => {
    window.location.hash = hashOf({ tab: next, login });
    window.scrollTo(0, 0);
  };
  const openLogin = () => go(tab, true);

  // Logging in or out removes the button that was pressed: put the keyboard at the start of the screen that follows.
  const userId = user?.id;
  const before = useRef({ status, userId });
  useEffect(() => {
    const was = before.current;
    before.current = { status, userId };
    if (was.status === 'loading' || was.userId === userId) return;
    // Without a new history entry, so Back does not return to a login form that is done with.
    const { tab: under } = readRoute(window.location.hash);
    window.history.replaceState(null, '', hashOf({ tab: under, login: false }));
    setRoute({ tab: under, login: false });
    main.current?.focus();
    window.scrollTo(0, 0);
  }, [status, userId]);

  // Keeps a scorecard for later, for a reader who loses the network without having opened the Scorecard screen. Once per
  // visit and a little after the match has loaded, so it never competes with the live feed.
  const ready = state.kind === 'ready';
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => void fetchCard(MATCH_ID).catch(() => undefined), SAVE_CARD_AFTER_MS);
    return () => clearTimeout(t);
  }, [ready]);

  useEffect(() => {
    document.title = `${showLogin ? 'Log in' : tab} · Krikbuzz Live`;
  }, [tab, showLogin]);

  return (
    <div className="flex min-h-dvh flex-col bg-page text-ink">
      <a href="#main" onClick={(e) => { e.preventDefault(); main.current?.focus(); }} className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-30 focus:rounded-lg focus:bg-btn focus:px-4 focus:py-3 focus:font-semibold focus:text-onbtn">
        Skip to content
      </a>
      <header className="border-b border-ink">
        <div className="mx-auto flex w-full max-w-5xl items-center gap-1.5 px-4 py-2 sm:gap-3">
          <h1 className="mr-auto shrink-0 text-lg font-bold">Krikbuzz Live</h1>
          <ThemeSwitch />
          {user ? (
            <div className="flex min-w-0 items-center gap-1.5 text-sm sm:gap-3">
              <span className="truncate"><span className="sr-only">Logged in as </span>{user.name}</span>
              <button type="button" onClick={signOut} className={`shrink-0 ${plainButton}`}>Log out</button>
            </div>
          ) : (
            status === 'anonymous' && !showLogin && <button type="button" onClick={openLogin} className={plainButton}>Log in</button>
          )}
        </div>
      </header>

      <ScoreBar state={state} />
      {state.kind === 'ready' && <Announcer balls={state.balls} team={(innings) => battingTeam(state.match, innings)} />}

      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-20 border-t border-ink bg-page md:static md:border-b md:border-t-0">
        <ul className="mx-auto flex max-w-5xl">
          {TABS.map((t) => {
            const current = t === tab && !showLogin;
            return (
              <li key={t} className="flex-1">
                <button
                  type="button"
                  aria-current={current ? 'page' : undefined}
                  onClick={() => go(t)}
                  className={`min-h-12 w-full border-t-3 px-1 text-xs focus-visible:-outline-offset-2 md:text-sm ${focusRing} ${
                    current ? 'border-accent font-bold text-ink' : 'border-transparent text-muted hover:text-ink'
                  }`}
                >
                  {t}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <main id="main" ref={main} tabIndex={-1} aria-label={showLogin ? 'Log in' : tab} className="mx-auto w-full max-w-5xl flex-1 space-y-4 p-4 pb-20 outline-none md:pb-8">
        {expired && !showLogin && (
          <div role="alert" className={warnBox}>
            <p>Your session has ended, so you have been logged out. Log in again to predict and chat.</p>
            <button type="button" onClick={openLogin} className={`mt-3 ${plainButton}`}>Log in again</button>
          </div>
        )}
        <ErrorBoundary key={showLogin ? 'login' : tab}>
          {showLogin ? <AuthForm />
            : tab === 'Live' ? <LiveTab matchId={MATCH_ID} state={state} retry={retry} intro={status === 'anonymous' && !expired} userId={userId} onLogin={openLogin} />
            : tab === 'Scorecard' ? <ScorecardTab matchId={MATCH_ID} lastSeq={state.kind === 'ready' ? state.balls.at(-1)?.seq ?? 0 : 0} />
            : tab === 'Predict' ? <PredictTab matchId={MATCH_ID} onLogin={openLogin} />
            : tab === 'Chat' ? <ChatTab matchId={MATCH_ID} onLogin={openLogin} />
            : <AskTab matchId={MATCH_ID} />}
        </ErrorBoundary>
      </main>
    </div>
  );
}
