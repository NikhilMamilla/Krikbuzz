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

// Called when the server refuses a token we were using (expired, or its account is gone), so the page can say so.
let onExpired: (() => void) | undefined;
export const setExpiredHandler = (fn: (() => void) | undefined): void => void (onExpired = fn);

const REQUEST_TIMEOUT_MS = 90_000; // longer than a cold start of the free host, which holds the request while it wakes up

// No answer at all: no network, or the server is away. `navigator.onLine` alone can not tell.
export const isUnreachable = (err: unknown): boolean => err instanceof ApiError && err.status === 0;

// The host answers these itself while our server is starting or restarting, so the body is not one of ours.
export const isWaking = (err: unknown): boolean => err instanceof ApiError && err.code === 'WAKING';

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
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.');
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (body ?? {}) as { error?: string; code?: string };
    // Not for INVALID_CREDENTIALS, and not when another login has replaced the token meanwhile.
    if (res.status === 401 && err.code === 'UNAUTHORIZED' && token && tokenStore.get() === token) {
      tokenStore.clear();
      onExpired?.();
    }
    if (!err.code && [502, 503, 504].includes(res.status)) {
      throw new ApiError(res.status, 'WAKING', 'The server is starting up. Please try again in a moment.');
    }
    const retryAfter = Number(res.headers.get('retry-after'));
    throw new ApiError(res.status, err.code ?? 'ERROR', (res.status !== 500 && err.error) || 'Something went wrong on the server. Please try again.', retryAfter > 0 ? retryAfter : undefined);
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

// Returns the signed-in user, or null when there is no valid session. Any other failure is thrown and keeps the token:
// a server that is down says nothing about whether the session is still good.
export async function restoreSession(): Promise<User | null> {
  if (!tokenStore.get()) return null;
  try {
    return meResponseSchema.parse(await api(PATHS.me)).user;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

export const logout = tokenStore.clear;
