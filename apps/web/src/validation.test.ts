import { describe, expect, it } from 'vitest';
import { validate } from './validation';

const ok = { name: 'Ann', email: 'ann@example.com', password: 'longenough1' };

describe('validate', () => {
  it('accepts valid signup and login input', () => {
    expect(validate('signup', ok)).toEqual({});
    expect(validate('login', { ...ok, name: '' })).toEqual({});
  });

  it('flags each bad signup field with a readable message', () => {
    const errors = validate('signup', { name: '  ', email: 'nope', password: 'short' });
    expect(Object.keys(errors).sort()).toEqual(['email', 'name', 'password']);
    expect(errors.email).toMatch(/valid email/i);
    expect(errors.password).toMatch(/8 to 128/);
  });

  it('does not require a name to log in, and only asks for a password', () => {
    expect(validate('login', { name: '', email: 'ann@example.com', password: '' })).toEqual({ password: 'Enter your password.' });
  });

  it('trims the email like the server does', () => {
    expect(validate('login', { ...ok, email: ' ann@example.com ' })).toEqual({});
  });
});
