import { loginBodySchema, signupBodySchema } from '@krikbuzz/shared';

export type Mode = 'login' | 'signup';
export type Field = 'name' | 'email' | 'password';
export type FieldErrors = Partial<Record<Field, string>>;

const MESSAGES: Record<Field, string> = {
  name: 'Enter your name (1 to 60 characters).',
  email: 'Enter a valid email address.',
  password: 'Password must be 8 to 128 characters.',
};

// Same schemas the server uses, with friendlier messages. Returns {} when the input is valid.
export function validate(mode: Mode, values: Record<Field, string>): FieldErrors {
  const schema = mode === 'signup' ? signupBodySchema : loginBodySchema;
  const result = schema.safeParse(mode === 'signup' ? values : { email: values.email, password: values.password });
  const errors: FieldErrors = {};
  if (result.success) return errors;
  for (const issue of result.error.issues) {
    const field = issue.path[0] as Field;
    if (field in MESSAGES && !errors[field]) errors[field] = mode === 'login' && field === 'password' ? 'Enter your password.' : MESSAGES[field];
  }
  return errors;
}
