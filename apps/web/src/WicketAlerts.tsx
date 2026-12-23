import { useEffect, useRef, useState } from 'react';
import { ApiError } from './api';
import { needsHomeScreen, pushSupported, restore, sendTest, serverKey, turnOff, turnOn } from './push';
import { card, plainButton, primaryButton } from './ui';

type Mode = 'hidden' | 'home-screen' | 'off' | 'on' | 'denied';

const BLOCKED = 'Notifications are blocked for this site. Allow them in the site settings of your browser, then reload this page.';

// Opt in, send a test, opt out, all in one place. Shown only when the server has keys and the browser can do it; a page
// that cannot find out shows nothing. Mounted for logged-in users only, once per user.
export function WicketAlerts() {
  const [mode, setMode] = useState<Mode>('hidden');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const key = useRef('');
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const k = await serverKey();
      if (!k) return;
      key.current = k;
      const supported = pushSupported();
      const next: Mode = needsHomeScreen(navigator.userAgent, supported) ? 'home-screen'
        : !supported ? 'hidden'
        : Notification.permission === 'denied' ? 'denied'
        : (await restore(k)) ? 'on' : 'off';
      if (live) setMode(next);
    })().catch(() => undefined);
    return () => { live = false; };
  }, []);

  const run = async (action: () => Promise<{ mode?: Mode; note: string }>) => {
    setBusy(true);
    setNote('');
    try {
      const done = await action();
      if (done.mode && done.mode !== mode) {
        setMode(done.mode);
        title.current?.focus(); // the pressed button is replaced by others
      }
      setNote(done.note);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SUBSCRIPTION_NOT_FOUND') setMode('off');
      setNote(err instanceof ApiError ? err.message : 'That did not work. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const enable = () => run(async () => {
    const result = await turnOn(key.current);
    if (result === 'on') return { mode: 'on', note: 'Wicket alerts are on.' };
    if (result === 'denied') return { mode: 'denied', note: '' };
    return { note: 'Your browser did not get permission, so alerts stay off.' };
  });
  const disable = () => run(async () => { await turnOff(); return { mode: 'off', note: 'Wicket alerts are off.' }; });
  const test = () => run(async () => { await sendTest(); return { note: 'Sent. It should appear in a few seconds.' }; });

  if (mode === 'hidden') return null;
  return (
    <section aria-labelledby="alerts-title" className={card}>
      <h2 id="alerts-title" ref={title} tabIndex={-1} className="font-semibold outline-none">Wicket alerts</h2>
      <p className="mt-1 text-sm text-slate-300">
        {mode === 'home-screen' ? 'On an iPhone or iPad, add this page to your home screen first (Share, then Add to Home Screen) and open it from there. Then you can turn alerts on here.'
          : mode === 'denied' ? BLOCKED
          : mode === 'on' ? 'This device gets a notification when a wicket falls, at most one a minute, also when the page is closed.'
          : 'Get a notification on this device when a wicket falls, also when the page is closed.'}
      </p>
      <div className="mt-3 flex flex-wrap gap-2 empty:hidden">
        {mode === 'off' && <button type="button" disabled={busy} onClick={() => void enable()} className={primaryButton}>Turn on wicket alerts</button>}
        {mode === 'on' && (
          <>
            <button type="button" disabled={busy} onClick={() => void test()} className={primaryButton}>Send me a test notification</button>
            <button type="button" disabled={busy} onClick={() => void disable()} className={plainButton}>Turn off</button>
          </>
        )}
      </div>
      <p role="status" className="mt-2 text-sm text-slate-200 empty:mt-0">{note}</p>
    </section>
  );
}
