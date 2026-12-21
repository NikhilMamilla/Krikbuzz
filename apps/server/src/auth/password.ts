import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

const SALT_BYTES = 16;
const KEY_BYTES = 64;

// Thrown when too many hashes are already running or waiting; routes turn it into 503 BUSY.
export class BusyError extends Error {
  constructor() {
    super('Too many password operations in progress');
  }
}

// At most `maxConcurrent` jobs run at once; up to `maxQueue` more wait, each for at most `maxWaitMs`;
// anything beyond that is refused with BusyError.
export function createLimiter(maxConcurrent: number, maxQueue: number, maxWaitMs = Infinity) {
  let active = 0;
  const waiting: Array<{ grant: () => void; timer?: NodeJS.Timeout }> = [];
  return {
    async run<T>(job: () => Promise<T>): Promise<T> {
      if (active < maxConcurrent) {
        active++;
      } else {
        if (waiting.length >= maxQueue) throw new BusyError();
        await new Promise<void>((resolve, reject) => {
          const entry: { grant: () => void; timer?: NodeJS.Timeout } = { grant: resolve };
          if (Number.isFinite(maxWaitMs)) {
            entry.timer = setTimeout(() => {
              waiting.splice(waiting.indexOf(entry), 1);
              reject(new BusyError());
            }, maxWaitMs);
          }
          waiting.push(entry);
        });
      }
      try {
        return await job();
      } finally {
        const next = waiting.shift();
        if (next) {
          clearTimeout(next.timer);
          next.grant(); // hand the slot straight to the next waiter
        } else active--;
      }
    },
  };
}

function derive(password: string, salt: Buffer, { N, r, p }: ScryptParams, keyLen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // maxmem must exceed 128*N*r bytes or scrypt refuses to run
    scrypt(password.normalize('NFKC'), salt, keyLen, { N, r, p, maxmem: 256 * N * r }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

// Stored form: scrypt$N$r$p$<salt base64>$<hash base64>. The parameters travel with the hash,
// so the defaults can change later without breaking existing users.
export async function hashPassword(password: string, params: ScryptParams): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, params, KEY_BYTES);
  return ['scrypt', params.N, params.r, params.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  if (![N, r, p].every(Number.isInteger) || N < 2 || N > 262144 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  const salt = Buffer.from(parts[4]!, 'base64');
  const expected = Buffer.from(parts[5]!, 'base64');
  if (salt.length === 0 || expected.length === 0) return false;
  const actual = await derive(password, salt, { N, r, p }, expected.length);
  return timingSafeEqual(actual, expected);
}

// True when the stored hash is cheaper than the configured cost (N * r * p), so login can upgrade it.
export function needsRehash(stored: string, params: ScryptParams): boolean {
  const [N, r, p] = stored.split('$').slice(1, 4).map(Number);
  return !(N && r && p) || N * r * p < params.N * params.r * params.p;
}

export interface PasswordService {
  hash(password: string): Promise<string>;
  verify(password: string, stored: string): Promise<boolean>;
  // Does the same work as verify against a throwaway hash, so an unknown email costs the same time.
  verifyUnknownUser(password: string): Promise<false>;
  needsRehash(stored: string): boolean;
}

export function createPasswordService(params: ScryptParams, maxConcurrent: number, maxQueue: number, maxWaitMs = Infinity): PasswordService {
  const limiter = createLimiter(maxConcurrent, maxQueue, maxWaitMs);
  let dummy: Promise<string> | undefined;
  return {
    needsRehash: (stored) => needsRehash(stored, params),
    hash: (password) => limiter.run(() => hashPassword(password, params)),
    verify: (password, stored) => limiter.run(() => verifyPassword(password, stored)),
    async verifyUnknownUser(password) {
      dummy ??= hashPassword(randomBytes(16).toString('hex'), params);
      const stored = await dummy;
      await limiter.run(() => verifyPassword(password, stored));
      return false;
    },
  };
}
