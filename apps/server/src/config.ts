import { z } from 'zod';
import { llmShape } from './llm/env';

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    DATABASE_URL: z.string().min(1, 'is required').regex(/^postgres(ql)?:\/\//, 'must start with postgres:// or postgresql://'),
    // Two pools so a burst of requests can never queue the ball writer: the main pool serves requests, the writer pool is
    // used only by the simulator (balls and the settlement in the same statement). Worst case per instance is the sum;
    // two overlapping instances must stay within the database's client limit (Supabase session pooler: 15), so 2 x (5 + 2) = 14.
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
    DB_WRITER_POOL_MAX: z.coerce.number().int().min(1).max(10).default(2),
    RUN_MIGRATIONS: bool,
    JWT_SECRET: z.string().min(32, 'is required and must be at least 32 characters'),
    JWT_EXPIRES_DAYS: z.coerce.number().positive().max(365).default(7),
    SCRYPT_N: z.coerce.number().int().min(2048).max(262144).default(2048),
    SCRYPT_R: z.coerce.number().int().min(1).max(32).default(8),
    SCRYPT_P: z.coerce.number().int().min(1).max(16).default(1),
    HASH_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
    HASH_QUEUE_MAX: z.coerce.number().int().min(0).max(1000).default(200),
    HASH_MAX_WAIT_MS: z.coerce.number().int().min(1).max(120000).default(25000),
    TRUST_PROXY: bool,
    AUTH_RATE_IP_PER_MIN: z.coerce.number().int().min(1).default(600),
    AUTH_RATE_EMAIL_FAILS_PER_MIN: z.coerce.number().int().min(1).default(20),
    SEED_USERS: bool,
    ADMIN_EMAIL: z.string().trim().toLowerCase().email().optional(),
    ADMIN_PASSWORD: z.string().min(8).max(128).optional(),
    FAN_EMAIL: z.string().trim().toLowerCase().email().optional(),
    FAN_PASSWORD: z.string().min(8).max(128).optional(),
    WEB_DIST: z.string().optional(),
    // WebSocket hub (see docs/ARCHITECTURE.md section 4)
    WS_RING_SIZE: z.coerce.number().int().min(10).max(5000).default(2500),
    WS_REPLAY_MAX: z.coerce.number().int().min(1).max(100000).default(2000),
    WS_REPLAY_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
    WS_REPLAY_QUEUE_MAX: z.coerce.number().int().min(0).max(5000).default(200),
    WS_REPLAY_QUEUE_TIMEOUT_MS: z.coerce.number().int().min(1).max(120000).default(10000),
    WS_MAX_BUFFERED_BYTES: z.coerce.number().int().min(1024).default(262144),
    WS_MAX_PER_IP: z.coerce.number().int().min(1).default(300),
    WS_MAX_TOTAL: z.coerce.number().int().min(1).default(1500),
    WS_PING_MS: z.coerce.number().int().min(50).max(300000).default(25000),
    // Runs the demo match simulator and the retention job. Unset means on in production, off elsewhere.
    SIM_ENABLED: z.enum(['true', 'false']).optional(),
    SIM_TICK_MS: z.coerce.number().int().min(20).max(60000).default(2500),
    PREDICTION_RATE_PER_MIN: z.coerce.number().int().min(1).max(10000).default(30),
    // Chat: 5 messages per rolling 10 s per user; the model check of a message gets 1.5 s in all and up to 1.4 s per provider
    // (measured: the free models answer in 0.65 to 0.8 s when warm; 0.7 s timed out every call). A provider that keeps
    // timing out is skipped by its breaker after 3 failures, so the next one in the chain gets the time instead.
    CHAT_RATE_MAX: z.coerce.number().int().min(1).max(1000).default(5),
    CHAT_RATE_WINDOW_MS: z.coerce.number().int().min(100).max(600000).default(10000),
    MODERATION_DEADLINE_MS: z.coerce.number().int().min(100).max(5000).default(1500),
    MODERATION_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(100).max(5000).default(1400),
    // AI commentary: balls covered by one model call, and how long an HTTP read of balls counts as somebody watching.
    COMMENTARY_BATCH: z.coerce.number().int().min(4).max(40).default(24),
    COMMENTARY_IDLE_MS: z.coerce.number().int().min(1000).max(3_600_000).default(180_000),
    // "Ask the match": questions per rolling window for one user (or one IP without a token), and the time the model may take
    // to route a question that no pattern recognises.
    ASK_RATE_MAX: z.coerce.number().int().min(1).max(10_000).default(20),
    ASK_RATE_WINDOW_MS: z.coerce.number().int().min(100).max(3_600_000).default(60_000),
    ASK_DEADLINE_MS: z.coerce.number().int().min(200).max(30_000).default(8000),
    // Wicket notifications: a key pair and an https: or mailto: contact. Without them, or when they do not fit together, the
    // feature is off (push/send.ts); an empty value counts as not set.
    VAPID_PUBLIC_KEY: z.string().trim().optional(),
    VAPID_PRIVATE_KEY: z.string().trim().optional(),
    VAPID_SUBJECT: z.string().trim().optional(),
    ...llmShape, // LLM providers, models, budget (all optional)
  })
  .superRefine((env, ctx) => {
    if (!env.SEED_USERS) return;
    for (const key of ['ADMIN_EMAIL', 'ADMIN_PASSWORD', 'FAN_EMAIL', 'FAN_PASSWORD'] as const) {
      if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'is required when SEED_USERS=true' });
    }
  });

export type Config = z.infer<typeof schema>;

export const simulatorEnabled = (c: Pick<Config, 'SIM_ENABLED' | 'NODE_ENV'>): boolean =>
  c.SIM_ENABLED ? c.SIM_ENABLED === 'true' : c.NODE_ENV === 'production';

export class ConfigError extends Error {}

// Messages list variable names and reasons only, never the values (they may be secrets).
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (parsed.success) return parsed.data;
  const lines = parsed.error.issues.map((i) => `  ${i.path.join('.') || '(env)'}: ${i.message}`);
  throw new ConfigError(`Invalid environment configuration:\n${lines.join('\n')}`);
}
