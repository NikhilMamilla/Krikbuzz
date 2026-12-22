import { DEFAULT_BASE_URLS, type LlmEnv, type ProviderName } from './env';

// One small OpenAI-compatible chat client over fetch, with an ordered provider chain. Provider-neutral on purpose:
// anything that speaks POST {base}/chat/completions works. M6 (commentary, "Ask the match") reuses it.
//
// Per call: an overall deadline, a timeout per provider, failover to the next provider on any failure (timeout, 429,
// 5xx, a refused request, an answer that is not a chat completion), a circuit breaker per provider and a daily budget.
// Nothing here logs a key, an authorization header or a prompt: log lines carry only the provider name and a status.

export interface LlmProvider { name: string; baseUrl: string; apiKey: string; model: string }
export interface LlmMessage { role: 'system' | 'user' | 'assistant'; content: string }
// deadlineMs: the most the whole call may take. providerTimeoutMs: the most one provider may take (default from the client),
// so a slow first provider cannot use up a short deadline before the next one is tried.
export interface LlmRequest { messages: LlmMessage[]; maxTokens?: number; temperature?: number; deadlineMs?: number; providerTimeoutMs?: number }
export interface LlmResult { text: string; provider: string; model: string; latencyMs: number }

export type UnavailableReason = 'none_configured' | 'budget' | 'breaker' | 'deadline' | 'failed';
export class LlmUnavailableError extends Error {
  constructor(readonly reason: UnavailableReason) {
    super(`no LLM answer: ${reason}`);
  }
}

export interface LlmLogger { warn(obj: object, msg: string): void }

export interface LlmClientOptions {
  dailyBudget: number;
  providerTimeoutMs: number;
  defaultDeadlineMs?: number;
  breakerFailures?: number; // consecutive failures that open the breaker
  breakerOpenMs?: number; // how long it stays open; then one call goes through as a probe
  now?: () => number;
  log?: LlmLogger;
}

interface ProviderState { calls: number; ok: number; failures: number; skippedBreaker: number; skippedBudget: number; consecutive: number; openUntil: number }
export interface ProviderStats { calls: number; ok: number; failures: number; skippedBreaker: number; skippedBudget: number; breaker: 'closed' | 'open' }
export interface LlmStats { configured: string[]; dailyBudget: number; usedToday: number; skippedNoProvider: number; providers: Record<string, ProviderStats> }

const MIN_ATTEMPT_MS = 50; // not worth starting a request with less time than this left

export class LlmClient {
  private readonly state = new Map<string, ProviderState>();
  private readonly now: () => number;
  private day = '';
  private used = 0;
  private skippedNoProvider = 0;

  constructor(private readonly providers: LlmProvider[], private readonly o: LlmClientOptions) {
    this.now = o.now ?? Date.now;
    for (const p of providers) this.state.set(p.name, { calls: 0, ok: 0, failures: 0, skippedBreaker: 0, skippedBudget: 0, consecutive: 0, openUntil: 0 });
  }

  get configured(): boolean {
    return this.providers.length > 0;
  }

  async complete(req: LlmRequest): Promise<LlmResult> {
    if (this.providers.length === 0) {
      this.skippedNoProvider++;
      throw new LlmUnavailableError('none_configured');
    }
    const deadlineAt = this.now() + (req.deadlineMs ?? this.o.defaultDeadlineMs ?? 10_000);
    let reason: UnavailableReason = 'failed';
    let triedAny = false;
    for (const p of this.providers) {
      const st = this.state.get(p.name)!;
      const left = deadlineAt - this.now();
      if (left < MIN_ATTEMPT_MS) { reason = 'deadline'; break; }
      if (this.breakerOpen(st)) {
        st.skippedBreaker++;
        if (!triedAny) reason = 'breaker';
        continue;
      }
      if (this.budgetSpent()) {
        st.skippedBudget++;
        reason = 'budget';
        break;
      }
      this.used++;
      st.calls++;
      triedAny = true;
      const started = this.now();
      try {
        const text = await this.callOne(p, req, Math.min(req.providerTimeoutMs ?? this.o.providerTimeoutMs, left));
        st.ok++;
        st.consecutive = 0;
        st.openUntil = 0;
        return { text, provider: p.name, model: p.model, latencyMs: this.now() - started };
      } catch (err) {
        st.failures++;
        st.consecutive++;
        if (st.consecutive >= (this.o.breakerFailures ?? 3)) st.openUntil = this.now() + (this.o.breakerOpenMs ?? 30_000);
        reason = 'failed';
        this.o.log?.warn({ provider: p.name, failure: failureKind(err) }, 'llm provider failed');
      }
    }
    throw new LlmUnavailableError(reason);
  }

  stats(): LlmStats {
    this.rollDay();
    const providers: Record<string, ProviderStats> = {};
    for (const [name, s] of this.state) {
      providers[name] = { calls: s.calls, ok: s.ok, failures: s.failures, skippedBreaker: s.skippedBreaker, skippedBudget: s.skippedBudget, breaker: this.now() < s.openUntil ? 'open' : 'closed' };
    }
    return { configured: this.providers.map((p) => p.name), dailyBudget: this.o.dailyBudget, usedToday: this.used, skippedNoProvider: this.skippedNoProvider, providers };
  }

  // While open, calls are skipped. When the time is up, one call is let through as a probe (the breaker is re-armed at
  // once, so concurrent callers do not all probe); a success closes it, a failure keeps it open for another period.
  private breakerOpen(st: ProviderState): boolean {
    if (st.openUntil === 0) return false;
    const t = this.now();
    if (t < st.openUntil) return true;
    st.openUntil = t + (this.o.breakerOpenMs ?? 30_000);
    return false;
  }

  private rollDay(): void {
    const today = new Date(this.now()).toISOString().slice(0, 10); // UTC day
    if (today !== this.day) { this.day = today; this.used = 0; }
  }

  private budgetSpent(): boolean {
    this.rollDay();
    return this.used >= this.o.dailyBudget;
  }

  private async callOne(p: LlmProvider, req: LlmRequest, timeoutMs: number): Promise<string> {
    const res = await fetch(`${p.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${p.apiKey}` },
      body: JSON.stringify({ model: p.model, messages: req.messages, max_tokens: req.maxTokens ?? 256, temperature: req.temperature ?? 0 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new ProviderHttpError(res.status);
    }
    const body = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim() === '') throw new ProviderHttpError(200, 'malformed');
    return content;
  }
}

class ProviderHttpError extends Error {
  constructor(readonly status: number, readonly kind = 'http') {
    super(kind);
  }
}

// Only a category, never the error text: a network error message can carry a URL, and a body can carry anything.
function failureKind(err: unknown): string {
  if (err instanceof ProviderHttpError) return err.kind === 'malformed' ? 'malformed' : `http_${err.status}`;
  const name = (err as { name?: string })?.name;
  return name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network_or_parse';
}

// Providers with a key and a model, in the order of LLM_PROVIDERS. The rest are skipped.
export function providersFromEnv(env: LlmEnv): LlmProvider[] {
  const out: LlmProvider[] = [];
  for (const name of env.LLM_PROVIDERS) {
    const prefix = name.toUpperCase() as Uppercase<ProviderName>;
    const apiKey = env[`${prefix}_API_KEY`];
    const model = env[`${prefix}_MODEL`];
    if (!apiKey || !model) continue;
    out.push({ name, baseUrl: env[`${prefix}_BASE_URL`] || DEFAULT_BASE_URLS[name], apiKey, model });
  }
  return out;
}

export function createLlmClient(env: LlmEnv, log?: LlmLogger): LlmClient {
  return new LlmClient(providersFromEnv(env), { dailyBudget: env.LLM_DAILY_BUDGET, providerTimeoutMs: env.LLM_PROVIDER_TIMEOUT_MS, log });
}
