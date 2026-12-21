import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError } from './api';
import { useSession } from './session';
import { validate, type Field, type FieldErrors, type Mode } from './validation';

const FIELD_ORDER: Field[] = ['name', 'email', 'password'];
const input = 'mt-1 w-full rounded-lg border bg-slate-950 px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-sky-400';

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

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (loading) return;
    const found = validate(mode, values);
    setErrors(found);
    setServerError(null);
    if (Object.keys(found).length) return setFocusTick((n) => n + 1);
    setLoading(true);
    try {
      await signIn(mode, values);
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      setFocusTick((n) => n + 1);
      setLoading(false);
    }
  }

  const fields: Array<{ name: Field; label: string; type: string; auto: string }> = [
    ...(mode === 'signup' ? [{ name: 'name' as const, label: 'Name', type: 'text', auto: 'name' }] : []),
    { name: 'email', label: 'Email', type: 'email', auto: 'email' },
    { name: 'password', label: 'Password', type: 'password', auto: mode === 'signup' ? 'new-password' : 'current-password' },
  ];

  return (
    <section aria-labelledby="auth-title" className="rounded-xl border border-slate-700 bg-slate-800 p-4">
      <h2 id="auth-title" className="text-lg font-semibold">
        {mode === 'login' ? 'Log in' : 'Create an account'}
      </h2>
      <form onSubmit={onSubmit} noValidate className="mt-3 space-y-4" aria-busy={loading}>
        {serverError && (
          <div ref={alertRef} tabIndex={-1} role="alert" className="rounded-lg border border-red-500 bg-red-950 p-3 text-sm text-red-200 focus-visible:outline-2 focus-visible:outline-sky-400">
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
              className={`${input} ${errors[f.name] ? 'border-red-500' : 'border-slate-600'}`}
              {...(f.name === 'email' ? { inputMode: 'email' as const, autoCapitalize: 'none', spellCheck: false } : {})}
            />
            {errors[f.name] && (
              <p id={`auth-${f.name}-error`} role="alert" className="mt-1 text-sm text-red-300">
                {errors[f.name]}
              </p>
            )}
          </div>
        ))}
        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-lg bg-sky-500 px-4 py-2 font-semibold text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 disabled:opacity-60"
        >
          {loading ? (mode === 'login' ? 'Logging in…' : 'Creating account…') : mode === 'login' ? 'Log in' : 'Sign up'}
        </button>
      </form>
      <button
        type="button"
        onClick={switchMode}
        disabled={loading}
        className="mt-4 text-sm text-sky-300 underline focus-visible:outline-2 focus-visible:outline-sky-400"
      >
        {mode === 'login' ? 'New here? Create an account' : 'Already have an account? Log in'}
      </button>
    </section>
  );
}
