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

const text = z.string().trim().optional(); // an empty value (the .env.example placeholder) counts as not set

export const llmShape = {
  LLM_PROVIDERS: providerList, // order is the failover order
  GOOGLE_API_KEY: text,
  GOOGLE_MODEL: text,
  GOOGLE_BASE_URL: text, // optional overrides of the default base URLs, for a gateway or a test server
  NVIDIA_API_KEY: text,
  NVIDIA_MODEL: text,
  NVIDIA_BASE_URL: text,
  OPENROUTER_API_KEY: text,
  OPENROUTER_MODEL: text,
  OPENROUTER_BASE_URL: text,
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
