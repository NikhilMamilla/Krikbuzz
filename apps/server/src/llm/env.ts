import { z } from 'zod';

// The LLM part of the environment, kept apart so the config loader and the llm:check script read it the same way.
// Every key and model is optional: a provider with no key or no model is skipped, and with none the app still works.
export const PROVIDER_NAMES = ['google', 'nvidia', 'openrouter'] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

// Verified against each service's live /models endpoint with npm run llm:check (see docs/DEVELOPMENT_LOG.md).
export const DEFAULT_BASE_URLS: Record<ProviderName, string> = {
  google: 'https://generativelanguage.googleapis.com/v1beta/openai',
  nvidia: 'https://integrate.api.nvidia.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
};

const providerList = z
  .string()
  .default('google,nvidia,openrouter')
  .transform((v) => v.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
  .refine((list) => list.every((n) => (PROVIDER_NAMES as readonly string[]).includes(n)), { message: `must list only: ${PROVIDER_NAMES.join(', ')}` })
  .transform((list) => [...new Set(list)] as ProviderName[]);

// The things that call a model. Each has its own share of every provider's daily allowance (D44), so commentary, which
// calls all day, can never use up what moderation and "Ask the match" need.
export const LLM_FEATURES = ['commentary', 'ask', 'moderation', 'summary'] as const;
export type LlmFeature = (typeof LLM_FEATURES)[number];
export type FeatureBudget = Record<LlmFeature, number>;

// "commentary=300,ask=80,moderation=100,summary=20": requests per UTC day. A feature that is left out gets 0.
const budget = (value: string) =>
  z.string().trim().transform((v) => v || value).transform((v, ctx): FeatureBudget => {
    const out: FeatureBudget = { commentary: 0, ask: 0, moderation: 0, summary: 0 };
    for (const part of v.split(',').map((s) => s.trim()).filter(Boolean)) {
      const m = /^([a-z]+)\s*=\s*(\d{1,7})$/.exec(part);
      if (!m || !(LLM_FEATURES as readonly string[]).includes(m[1]!)) {
        ctx.addIssue({ code: 'custom', message: `must look like commentary=300,ask=80,moderation=100,summary=20 (features: ${LLM_FEATURES.join(', ')})` });
        return z.NEVER;
      }
      out[m[1] as LlmFeature] = Number(m[2]);
    }
    return out;
  }).prefault(value);

// Keys, model names and URLs hold no spaces, so any space or line break came with the paste, also in the middle of a key
// copied over two lines. An empty value (the .env.example placeholder) counts as not set.
const text = z.string().transform((v) => v.replace(/\s+/g, '')).optional();

export const llmShape = {
  LLM_PROVIDERS: providerList, // order is the failover order
  GOOGLE_API_KEY: text,
  GOOGLE_MODEL: text,
  GOOGLE_BASE_URL: text, // optional overrides of the default base URLs, for a gateway or a test server
  // Optional: a different model for commentary only, for example one with a higher free daily limit. Unset = the provider's model.
  GOOGLE_COMMENTARY_MODEL: text,
  NVIDIA_COMMENTARY_MODEL: text,
  OPENROUTER_COMMENTARY_MODEL: text,
  NVIDIA_API_KEY: text,
  NVIDIA_MODEL: text,
  NVIDIA_BASE_URL: text,
  OPENROUTER_API_KEY: text,
  OPENROUTER_MODEL: text,
  OPENROUTER_BASE_URL: text,
  // Requests per UTC day for each feature. The defaults assume free daily limits of about 500 (Google) and 50
  // (OpenRouter); NVIDIA's limit is not published, so it gets less than Google.
  GOOGLE_BUDGET: budget('commentary=300,ask=80,moderation=100,summary=20'),
  NVIDIA_BUDGET: budget('commentary=120,ask=30,moderation=40,summary=10'),
  OPENROUTER_BUDGET: budget('commentary=15,ask=12,moderation=18,summary=5'),
  // A last stop above the shares: all features and providers together.
  LLM_DAILY_BUDGET: z.coerce.number().int().min(0).max(10_000_000).default(5000),
  // One call to one provider. The overall time a caller allows is the `deadlineMs` it passes to complete().
  LLM_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(50).max(120_000).default(4000),
};

export type LlmEnv = z.infer<z.ZodObject<typeof llmShape>>;

export function loadLlmEnv(env: Record<string, string | undefined> = process.env): LlmEnv {
  const parsed = z.object(llmShape).safeParse(env);
  if (parsed.success) return parsed.data;
  throw new Error(`Invalid LLM configuration:\n${parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`);
}
