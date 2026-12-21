import { z } from 'zod';

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    DATABASE_URL: z.string().min(1, 'is required').regex(/^postgres(ql)?:\/\//, 'must start with postgres:// or postgresql://'),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
    RUN_MIGRATIONS: bool,
    JWT_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
    WEB_DIST: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.JWT_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['JWT_SECRET'], message: 'is required in production' });
    }
  });

export type Config = z.infer<typeof schema>;

export class ConfigError extends Error {}

// Messages list variable names and reasons only, never the values (they may be secrets).
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = schema.safeParse(env);
  if (parsed.success) return parsed.data;
  const lines = parsed.error.issues.map((i) => `  ${i.path.join('.') || '(env)'}: ${i.message}`);
  throw new ConfigError(`Invalid environment configuration:\n${lines.join('\n')}`);
}
