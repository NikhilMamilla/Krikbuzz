import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config';

const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/db' };

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({ NODE_ENV: 'development', PORT: 3000, DB_POOL_MAX: 5, RUN_MIGRATIONS: false, LOG_LEVEL: 'info' });
  });

  it('parses numbers and booleans', () => {
    const c = loadConfig({ ...base, PORT: '8080', DB_POOL_MAX: '3', RUN_MIGRATIONS: 'true' });
    expect(c).toMatchObject({ PORT: 8080, DB_POOL_MAX: 3, RUN_MIGRATIONS: true });
  });

  it('fails fast when DATABASE_URL is missing', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('rejects an invalid PORT and a non-postgres URL', () => {
    expect(() => loadConfig({ ...base, PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadConfig({ DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
  });

  it('requires a long JWT_SECRET in production only', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
    expect(loadConfig({ ...base, NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(32) }).JWT_SECRET).toHaveLength(32);
    expect(() => loadConfig(base)).not.toThrow();
  });

  it('never echoes secret values in the error message', () => {
    const secret = 'hunter2-super-secret-value';
    try {
      loadConfig({ DATABASE_URL: `mysql://user:${secret}@host/db`, JWT_SECRET: 'short' });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain(secret);
      expect((err as Error).message).not.toContain('short');
    }
  });
});
