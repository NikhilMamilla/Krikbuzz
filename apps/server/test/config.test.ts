import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config';

const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/db', JWT_SECRET: 'x'.repeat(32) };

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = loadConfig(base);
    expect(c).toMatchObject({ NODE_ENV: 'development', PORT: 3000, DB_POOL_MAX: 5, RUN_MIGRATIONS: false, LOG_LEVEL: 'info' });
    expect(c).toMatchObject({ JWT_EXPIRES_DAYS: 7, SCRYPT_N: 2048, SCRYPT_R: 8, SCRYPT_P: 1, HASH_CONCURRENCY: 2, TRUST_PROXY: false, SEED_USERS: false });
    expect(c).toMatchObject({ HASH_QUEUE_MAX: 200, HASH_MAX_WAIT_MS: 25000, AUTH_RATE_IP_PER_MIN: 600, AUTH_RATE_EMAIL_FAILS_PER_MIN: 20 });
  });

  it('keeps more balls in memory than the longest replay, so clients with since=0 do not each need the database', () => {
    const c = loadConfig(base);
    expect(c.WS_RING_SIZE).toBeGreaterThan(c.WS_REPLAY_MAX);
  });

  it('parses numbers and booleans', () => {
    const c = loadConfig({ ...base, PORT: '8080', DB_POOL_MAX: '3', RUN_MIGRATIONS: 'true' });
    expect(c).toMatchObject({ PORT: 8080, DB_POOL_MAX: 3, RUN_MIGRATIONS: true });
  });

  it('fails fast when DATABASE_URL is missing', () => {
    expect(() => loadConfig({ JWT_SECRET: base.JWT_SECRET })).toThrow(ConfigError);
    expect(() => loadConfig({ JWT_SECRET: base.JWT_SECRET })).toThrow(/DATABASE_URL/);
  });

  it('rejects an invalid PORT and a non-postgres URL', () => {
    expect(() => loadConfig({ ...base, PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadConfig({ ...base, DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
  });

  it('requires a JWT_SECRET of at least 32 characters in every environment', () => {
    expect(() => loadConfig({ DATABASE_URL: base.DATABASE_URL })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...base, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'test' })).not.toThrow();
  });

  it('requires all four seed variables when SEED_USERS=true', () => {
    expect(() => loadConfig({ ...base, SEED_USERS: 'true' })).toThrow(/ADMIN_EMAIL[\s\S]*FAN_PASSWORD/);
    const seeded = loadConfig({
      ...base, SEED_USERS: 'true', ADMIN_EMAIL: 'Admin@Krikbuzz.test', ADMIN_PASSWORD: 'adminpass1', FAN_EMAIL: 'fan@krikbuzz.test', FAN_PASSWORD: 'fanpass12',
    });
    expect(seeded.ADMIN_EMAIL).toBe('admin@krikbuzz.test');
    expect(() => loadConfig({ ...base, SEED_USERS: 'false' })).not.toThrow();
  });

  it('never echoes secret values in the error message', () => {
    const secret = 'hunter2-super-secret-value';
    try {
      loadConfig({ DATABASE_URL: `mysql://user:${secret}@host/db`, JWT_SECRET: 'short-value' });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain(secret);
      expect((err as Error).message).not.toContain('short-value');
    }
  });
});
