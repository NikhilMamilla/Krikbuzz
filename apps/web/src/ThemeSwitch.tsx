import { useState } from 'react';
import { currentTheme, setTheme, type Theme } from './theme';
import { focusRing } from './ui';

// "Light | Dark" where there is room, one sun or moon button on a phone.
export function ThemeSwitch() {
  const [theme, setShown] = useState(currentTheme);
  const choose = (next: Theme) => {
    setTheme(next);
    setShown(next);
  };
  const other: Theme = theme === 'light' ? 'dark' : 'light';
  return (
    <>
      <div role="group" aria-label="Theme" className="hidden shrink-0 rounded-lg border border-edge sm:flex">
        {(['light', 'dark'] as const).map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={t === theme}
            onClick={() => choose(t)}
            className={`min-h-11 rounded-[7px] px-3 text-sm ${t === theme ? 'bg-sunk font-semibold text-ink underline underline-offset-4' : 'text-muted hover:text-ink'} ${focusRing}`}
          >
            {t === 'light' ? 'Light' : 'Dark'}
          </button>
        ))}
      </div>
      <button type="button" aria-label={`Switch to the ${other} theme`} onClick={() => choose(other)} className={`flex size-11 shrink-0 items-center justify-center rounded-lg text-ink hover:bg-sunk sm:hidden ${focusRing}`}>
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {other === 'dark' ? <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" /> : (
            <>
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
            </>
          )}
        </svg>
      </button>
    </>
  );
}
