import { DEFAULT_BASE_URLS, LLM_FEATURES, type FeatureBudget, type LlmEnv, type LlmFeature, type ProviderName } from './env';

// One small OpenAI-compatible chat client over fetch, with an ordered provider chain. Provider-neutral on purpose:
// anything that speaks POST {base}/chat/completions works. Commentary, "Ask the match", moderation and summaries share it.
//
// Per call: an overall deadline, a timeout per provider, failover to the next provider on any failure (timeout, 429,
// 5xx, a refused request, an answer that is not a chat completion), circuit breakers and daily budgets.
//
// Budgets are per feature and provider (D44). There are two kinds of breaker:
// - Failures (timeouts, 5xx, bad answers) count per provider AND feature. Features give a provider very different times
//   (moderation about a second, commentary many), so moderation timeouts say nothing about commentary, and a commentary
//   problem must never switch moderation off.
// - A 429 is about the quota, which belongs to the model, so it stops every feature that uses that provider and model.
//   It lasts longer than a failure and follows Retry-After.
// Nothing here logs a key, an authorization header or a prompt: log lines carry only the provider name and a status.

export interface LlmProvider { name: string; baseUrl: string; apiKey: string; model: string; commentaryModel?: string; budget?: FeatureBudget; extraBody?: object }
export interface LlmMessage { role: 'system' | 'user' | 'assistant'; content: string }
// deadlineMs: the most the whole call may take. providerTimeoutMs: the most one provider may take (default from the client),
// so a slow first provider cannot use up a short deadline before the next one is tried.
// feature: whose budget and breaker the call uses. A call without one (the llm:check tool) only counts against the overall budget.
export interface LlmRequest { feature?: LlmFeature; messages: LlmMessage[]; maxTokens?: number; temperature?: number; deadlineMs?: number; providerTimeoutMs?: number }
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
  quotaOpenMs?: number; // pause after a 429 without Retry-After; doubles while the 429s continue
  now?: () => number;
  log?: LlmLogger;
}

interface Counters { calls: number; ok: number; failures: number; skippedBreaker: number; skippedBudget: number }
interface Lane extends Counters { usedToday: number; consecutive: number; openUntil: number } // one provider for one feature
interface Quota { until: number; strikes: number } // one provider and model
export interface ProviderStats extends Counters { breaker: 'closed' | 'open'; failureKinds: Record<string, number> } // e.g. { http_401: 3, timeout: 1 }
export interface FeatureStats extends Counters { usedToday: number; budget: number }
export interface LlmStats {
  configured: string[]; dailyBudget: number; usedToday: number; skippedNoProvider: number;
  providers: Record<string, ProviderStats>; features: Record<LlmFeature, FeatureStats>;
}

const MIN_ATTEMPT_MS = 50; // not worth starting a request with less time than this left
const MAX_QUOTA_PAUSE_MS = 3_600_000; // a daily quota does not come back sooner, but one probe an hour finds out when it does
const COUNTERS = ['calls', 'ok', 'failures', 'skippedBreaker', 'skippedBudget'] as const;
const zero = (): Counters => ({ calls: 0, ok: 0, failures: 0, skippedBreaker: 0, skippedBudget: 0 });
const addTo = (sum: Counters, c: Counters) => { for (const k of COUNTERS) sum[k] += c[k]; };
const modelFor = (p: LlmProvider, feature: LlmFeature | undefined) => (feature === 'commentary' && p.commentaryModel) || p.model;

export class LlmClient {
  private readonly lanes = new Map<string, Lane>(); // key: provider/feature
  private readonly quotas = new Map<string, Quota>(); // key: provider/model
  private readonly failureKinds = new Map<string, Record<string, number>>(); // key: provider
  private readonly now: () => number;
  private day = '';
  private used = 0;
  private skippedNoProvider = 0;

  constructor(private readonly providers: LlmProvider[], private readonly o: LlmClientOptions) {
    this.now = o.now ?? Date.now;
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
      const st = this.lane(p.name, req.feature);
      const model = modelFor(p, req.feature);
      const quota = this.quota(p.name, model);
      const left = deadlineAt - this.now();
      if (left < MIN_ATTEMPT_MS) { reason = 'deadline'; break; }
      if (this.now() < quota.until || this.breakerOpen(st)) {
        st.skippedBreaker++;
        if (!triedAny) reason = 'breaker';
        continue;
      }
      if (this.budgetSpent()) {
        st.skippedBudget++;
        reason = 'budget';
        break;
      }
      if (req.feature && p.budget && st.usedToday >= p.budget[req.feature]) {
        st.skippedBudget++; // this feature's share of this provider is gone; the next provider may have some left
        if (!triedAny) reason = 'budget';
        continue;
      }
      this.used++;
      st.usedToday++;
      st.calls++;
      triedAny = true;
      const started = this.now();
      try {
        const text = await this.callOne(p, model, req, Math.min(req.providerTimeoutMs ?? this.o.providerTimeoutMs, left));
        st.ok++;
        st.consecutive = 0;
        st.openUntil = 0;
        quota.strikes = 0;
        return { text, provider: p.name, model, latencyMs: this.now() - started };
      } catch (err) {
        st.failures++;
        if (err instanceof ProviderError && err.kind === 'http_429') {
          const pause = err.retryAfterMs ?? (this.o.quotaOpenMs ?? 60_000) * 2 ** Math.min(quota.strikes, 6);
          quota.strikes++;
          quota.until = Math.max(quota.until, this.now() + Math.min(MAX_QUOTA_PAUSE_MS, pause));
        } else st.consecutive++;
        if (st.consecutive >= (this.o.breakerFailures ?? 3)) st.openUntil = this.now() + (this.o.breakerOpenMs ?? 30_000);
        reason = 'failed';
        const failure = err instanceof ProviderError ? err.kind : 'unexpected';
        const kinds = this.failureKinds.get(p.name) ?? {};
        kinds[failure] = (kinds[failure] ?? 0) + 1;
        this.failureKinds.set(p.name, kinds);
        this.o.log?.warn({ provider: p.name, failure }, 'llm provider failed');
      }
    }
    throw new LlmUnavailableError(reason);
  }

  stats(): LlmStats {
    this.rollDay();
    const t = this.now();
    const providers: Record<string, ProviderStats> = {};
    for (const p of this.providers) {
      const s: ProviderStats = { ...zero(), breaker: 'closed', failureKinds: { ...this.failureKinds.get(p.name) } };
      for (const [key, lane] of this.lanes) {
        if (!key.startsWith(`${p.name}/`)) continue;
        addTo(s, lane);
        if (t < lane.openUntil) s.breaker = 'open';
      }
      for (const [key, q] of this.quotas) if (key.startsWith(`${p.name}/`) && t < q.until) s.breaker = 'open';
      providers[p.name] = s;
    }
    const features = {} as Record<LlmFeature, FeatureStats>;
    for (const f of LLM_FEATURES) {
      const s: FeatureStats = { ...zero(), usedToday: 0, budget: 0 };
      for (const p of this.providers) {
        s.budget += p.budget?.[f] ?? 0;
        const lane = this.lanes.get(`${p.name}/${f}`);
        if (!lane) continue;
        addTo(s, lane);
        s.usedToday += lane.usedToday;
      }
      features[f] = s;
    }
    return { configured: this.providers.map((p) => p.name), dailyBudget: this.o.dailyBudget, usedToday: this.used, skippedNoProvider: this.skippedNoProvider, providers, features };
  }

  private lane(provider: string, feature: LlmFeature | undefined): Lane {
    const key = `${provider}/${feature ?? 'none'}`;
    let lane = this.lanes.get(key);
    if (!lane) this.lanes.set(key, (lane = { ...zero(), usedToday: 0, consecutive: 0, openUntil: 0 }));
    return lane;
  }

  private quota(provider: string, model: string): Quota {
    const key = `${provider}/${model}`;
    let q = this.quotas.get(key);
    if (!q) this.quotas.set(key, (q = { until: 0, strikes: 0 }));
    return q;
  }

  // While open, calls are skipped. When the time is up, one call is let through as a probe (the breaker is re-armed at
  // once, so concurrent callers do not all probe); a success closes it, a failure keeps it open for another period.
  private breakerOpen(st: Lane): boolean {
    if (st.openUntil === 0) return false;
    const t = this.now();
    if (t < st.openUntil) return true;
    st.openUntil = t + (this.o.breakerOpenMs ?? 30_000);
    return false;
  }

  private rollDay(): void {
    const today = new Date(this.now()).toISOString().slice(0, 10); // UTC day
    if (today === this.day) return;
    this.day = today;
    this.used = 0;
    for (const lane of this.lanes.values()) lane.usedToday = 0;
  }

  private budgetSpent(): boolean {
    this.rollDay();
    return this.used >= this.o.dailyBudget;
  }

  private async callOne(p: LlmProvider, model: string, req: LlmRequest, timeoutMs: number): Promise<string> {
    const url = `${p.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    if (!/^https?:\/\//.test(url) || !URL.canParse(url)) throw new ProviderError('bad_url');
    let headers: Headers;
    try {
      headers = new Headers({ 'content-type': 'application/json', authorization: `Bearer ${p.apiKey}` });
    } catch {
      throw new ProviderError('bad_header'); // the original message quotes the key
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, messages: req.messages, max_tokens: req.maxTokens ?? 256, temperature: req.temperature ?? 0, ...p.extraBody }),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(failAs('cannot_connect'));
    if (res.status !== 200) { // also a 202: "accepted, ask again later" carries no answer
      await res.body?.cancel().catch(() => undefined);
      throw new ProviderError(`http_${res.status}`, retryAfterMs(res.headers.get('retry-after'), this.now()));
    }
    const raw = await res.text().catch(failAs('connection_lost'));
    let body: { choices?: { message?: { content?: unknown } }[] };
    try {
      body = JSON.parse(raw);
    } catch {
      throw new ProviderError('not_json'); // the original message quotes the reply
    }
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim() === '') throw new ProviderError('malformed');
    return content;
  }
}

// `kind` is only a category, never the error text: a network error can carry a URL, a header error the key, and a body anything.
class ProviderError extends Error {
  constructor(readonly kind: string, readonly retryAfterMs?: number) {
    super(kind);
  }
}

const failAs = (kind: string) => (err: unknown): never => {
  const name = (err as { name?: string })?.name;
  throw new ProviderError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : kind);
};

// Retry-After is seconds or an HTTP date. Anything else counts as not sent.
function retryAfterMs(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  const ms = /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(1000, ms) : undefined;
}

// Providers with a key and a model, in the order of LLM_PROVIDERS. The rest are skipped.
export function providersFromEnv(env: LlmEnv): LlmProvider[] {
  const out: LlmProvider[] = [];
  for (const name of env.LLM_PROVIDERS) {
    const prefix = name.toUpperCase() as Uppercase<ProviderName>;
    const apiKey = env[`${prefix}_API_KEY`];
    const model = env[`${prefix}_MODEL`];
    if (!apiKey || !model) continue;
    // The free OpenRouter models that answer in time are reasoning models: unless told not to, they spend maxTokens thinking
    // and return no text. Google and NVIDIA get nothing extra: a field a provider does not know can be refused.
    const extraBody = name === 'openrouter' ? { reasoning: { enabled: false } } : undefined;
    out.push({ name, extraBody, baseUrl: env[`${prefix}_BASE_URL`] || DEFAULT_BASE_URLS[name], apiKey, model, commentaryModel: env[`${prefix}_COMMENTARY_MODEL`] || undefined, budget: env[`${prefix}_BUDGET`] });
  }
  return out;
}

export function createLlmClient(env: LlmEnv, log?: LlmLogger): LlmClient {
  return new LlmClient(providersFromEnv(env), { dailyBudget: env.LLM_DAILY_BUDGET, providerTimeoutMs: env.LLM_PROVIDER_TIMEOUT_MS, log });
}
