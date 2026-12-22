import { PATHS, authResponseSchema, meResponseSchema, type User } from '@krikbuzz/shared';

const KEY = 'krikbuzz.token';
let memoryToken: string | null = null; // used when localStorage is blocked (private mode, storage disabled)

export const tokenStore = {
  get(): string | null {
    try {
      return localStorage.getItem(KEY) ?? memoryToken;
    } catch {
      return memoryToken;
    }
  },
  set(token: string): void {
    memoryToken = token;
    try {
      localStorage.setItem(KEY, token);
    } catch {
      /* storage unavailable: the in-memory copy keeps this page session working */
    }
  },
  clear(): void {
    memoryToken = null;
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* nothing to do */
    }
  },
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter?: number, // seconds, from the Retry-After header of a 429
  ) {
    super(message);
  }
}

// The one place that talks to the server: adds the Bearer token, turns failures into ApiError,
// and drops a stored token the server has rejected.
export async function api(path: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> {
  const token = tokenStore.get();
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.');
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && token) tokenStore.clear();
    const err = (body ?? {}) as { error?: string; code?: string };
    const retryAfter = Number(res.headers.get('retry-after'));
    throw new ApiError(res.status, err.code ?? 'ERROR', err.error ?? 'Something went wrong. Please try again.', retryAfter > 0 ? retryAfter : undefined);
  }
  return body;
}

export async function signup(input: { email: string; password: string; name: string }): Promise<User> {
  const { token, user } = authResponseSchema.parse(await api(PATHS.signup, { body: input }));
  tokenStore.set(token);
  return user;
}

export async function login(input: { email: string; password: string }): Promise<User> {
  const { token, user } = authResponseSchema.parse(await api(PATHS.login, { body: input }));
  tokenStore.set(token);
  return user;
}

// Returns the signed-in user, or null when there is no valid session.
export async function restoreSession(): Promise<User | null> {
  if (!tokenStore.get()) return null;
  try {
    return meResponseSchema.parse(await api(PATHS.me)).user;
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) throw err; // offline: keep the token, report the problem
    return null;
  }
}

export const logout = tokenStore.clear;
