import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from './api';
import { useSession } from './session';
import { card, focusRing, plainButton, primaryButton } from './ui';
import { validate, type Field, type FieldErrors, type Mode } from './validation';

const FIELD_ORDER: Field[] = ['name', 'email', 'password'];
const input = `mt-1 min-h-11 w-full rounded-lg border bg-slate-950 px-3 py-2 text-base ${focusRing}`;

// Public on purpose: the same two accounts the README lists, so anyone can look around without signing up.
const TEST_LOGINS = [
  { role: 'fan', email: 'fan@krikbuzz.test', password: 'KrikFan2026!' },
  { role: 'admin', email: 'admin@krikbuzz.test', password: 'KrikAdmin2026!' },
] as const;

export function AuthForm() {
  const { signIn } = useSession();
  const [mode, setMode] = useState<Mode>('login');
  const [values, setValues] = useState<Record<Field, string>>({ name: '', email: '', password: '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const refs = useRef<Partial<Record<Field, HTMLInputElement | null>>>({});
  const alertRef = useRef<HTMLDivElement>(null);
  const [focusTick, setFocusTick] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []); // the button that opened this screen is gone

  // Move focus to the first problem after each failed submit.
  useEffect(() => {
    if (!focusTick) return;
    const first = FIELD_ORDER.find((f) => errors[f]);
    if (first) refs.current[first]?.focus();
    else if (serverError) alertRef.current?.focus();
  }, [focusTick]); // runs only after a failed submit

  const switchMode = () => {
    setMode(mode === 'login' ? 'signup' : 'login');
    setErrors({});
    setServerError(null);
  };

  async function submit(as: Mode, input: Record<Field, string>) {
    if (loading) return;
    const found = validate(as, input);
    setErrors(found);
    setServerError(null);
    if (Object.keys(found).length) return setFocusTick((n) => n + 1);
    setLoading(true);
    try {
      await signIn(as, input); // the page then goes back to the screen the login was opened from
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      setFocusTick((n) => n + 1);
      setLoading(false);
    }
  }
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit(mode, values);
  };
  const logInWith = ({ email, password }: { email: string; password: string }) => {
    const filled = { name: '', email, password };
    setMode('login');
    setValues(filled);
    void submit('login', filled);
  };

  const fields: Array<{ name: Field; label: string; type: string; auto: string }> = [
    ...(mode === 'signup' ? [{ name: 'name' as const, label: 'Name', type: 'text', auto: 'name' }] : []),
    { name: 'email', label: 'Email', type: 'email', auto: 'email' },
    { name: 'password', label: 'Password', type: 'password', auto: mode === 'signup' ? 'new-password' : 'current-password' },
  ];

  return (
    <div className="mx-auto max-w-md space-y-4">
      <section aria-labelledby="auth-title" className={card}>
        <h2 id="auth-title" ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
          {mode === 'login' ? 'Log in' : 'Create an account'}
        </h2>
        <form onSubmit={onSubmit} noValidate className="mt-3 space-y-4" aria-busy={loading}>
          {serverError && (
            <div ref={alertRef} tabIndex={-1} role="alert" className="rounded-lg border border-red-500 bg-red-950 p-3 text-sm text-red-200 outline-none">
              {serverError}
            </div>
          )}
          {fields.map((f) => (
            <div key={f.name}>
              <label htmlFor={`auth-${f.name}`} className="block text-sm font-medium">
                {f.label}
              </label>
              <input
                id={`auth-${f.name}`}
                ref={(el) => {
                  refs.current[f.name] = el;
                }}
                type={f.type}
                autoComplete={f.auto}
                value={values[f.name]}
                onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                aria-invalid={errors[f.name] ? true : undefined}
                aria-describedby={errors[f.name] ? `auth-${f.name}-error` : undefined}
                className={`${input} ${errors[f.name] ? 'border-red-400' : 'border-slate-500'}`}
                {...(f.name === 'email' ? { inputMode: 'email' as const, autoCapitalize: 'none', spellCheck: false } : {})}
              />
              {errors[f.name] && (
                <p id={`auth-${f.name}-error`} className="mt-1 text-sm text-red-300">
                  {errors[f.name]}
                </p>
              )}
            </div>
          ))}
          <button
            type="submit"
            disabled={loading}
            className={`w-full ${primaryButton}`}
          >
            {loading ? (mode === 'login' ? 'Logging in…' : 'Creating account…') : mode === 'login' ? 'Log in' : 'Sign up'}
          </button>
        </form>
        <button
          type="button"
          onClick={switchMode}
          disabled={loading}
          className={`mt-2 min-h-11 text-sm text-sky-300 underline ${focusRing}`}
        >
          {mode === 'login' ? 'New here? Create an account' : 'Already have an account? Log in'}
        </button>
      </section>

      <section aria-labelledby="test-logins" className={card}>
        <h2 id="test-logins" className="font-semibold">Just looking around?</h2>
        <p className="mt-1 text-sm text-slate-300">Use a public test account. No sign-up needed.</p>
        <ul className="mt-3 space-y-3">
          {TEST_LOGINS.map((t) => (
            <li key={t.role}>
              <button type="button" disabled={loading} onClick={() => logInWith(t)} className={`w-full ${plainButton}`}>Log in as the test {t.role}</button>
              <p className="mt-1 break-words text-xs text-slate-300">{t.email}, password {t.password}</p>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-slate-300">On these screens the admin sees what a fan sees. Its extra right, controlling the match, is only in the API.</p>
      </section>
    </div>
  );
}
