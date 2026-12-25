import { z } from 'zod';

export * from './scoring';
export * from './invariants';
import { BUCKET_LIST } from './predictions';

// One place for paths and field names; see docs/API_CONTRACT.md.
export const PATHS = {
  health: '/api/health',
  healthDetails: '/api/health/details',
  signup: '/api/auth/signup',
  login: '/api/auth/login',
  me: '/api/auth/me',
  matches: '/api/matches',
  pushKey: '/api/push/key',
  pushSubscribe: '/api/push/subscribe',
  pushTest: '/api/push/test',
  ws: '/ws',
} as const;

// 1012 service restart and 1013 try again later are the standard codes; the 44xx ones are ours.
export const WS_CLOSE = { badParams: 4400, unknownMatch: 4404, tooSlow: 4408, restart: 1012, tryLater: 1013 } as const;

export const BUCKETS = BUCKET_LIST;
export const bucketSchema = z.enum(BUCKETS);
export type Bucket = z.infer<typeof bucketSchema>;

export const roleSchema = z.enum(['fan', 'admin']);

// ---- errors ----
export const errorBodySchema = z.object({ error: z.string(), code: z.string() });
export type ErrorBody = z.infer<typeof errorBodySchema>;

// ---- health ----
export const healthSchema = z.object({ status: z.literal('ok') }).strict();
const poolStatsSchema = z.object({ total: z.number().int().nonnegative(), idle: z.number().int().nonnegative(), waiting: z.number().int().nonnegative() });
const llmCounters = {
  calls: z.number().int().nonnegative(), ok: z.number().int().nonnegative(), failures: z.number().int().nonnegative(),
  skippedBreaker: z.number().int().nonnegative(), skippedBudget: z.number().int().nonnegative(),
};
const llmProviderStatsSchema = z.object({ ...llmCounters, breaker: z.enum(['closed', 'open']), failureKinds: z.record(z.string(), z.number().int().positive()) });
const llmFeatureStatsSchema = z.object({ ...llmCounters, usedToday: z.number().int().nonnegative(), budget: z.number().int().nonnegative() });
export const healthDetailsSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  database: z.enum(['ok', 'down']),
  databaseLatencyMs: z.number().nonnegative().nullable(),
  pools: z.object({ main: poolStatsSchema, writer: poolStatsSchema }),
  // Counters only: names of configured providers, never keys or models.
  llm: z.object({
    configured: z.array(z.string()),
    dailyBudget: z.number().int().nonnegative(),
    usedToday: z.number().int().nonnegative(),
    skippedNoProvider: z.number().int().nonnegative(),
    providers: z.record(z.string(), llmProviderStatsSchema),
    features: z.object({ commentary: llmFeatureStatsSchema, ask: llmFeatureStatsSchema, moderation: llmFeatureStatsSchema, summary: llmFeatureStatsSchema }),
  }),
  moderation: z.object({ checks: z.number().int().nonnegative(), blocked: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(), cacheHits: z.number().int().nonnegative(), harmless: z.number().int().nonnegative() }),
  // Lines attached to a ball when it was written, lines added to a stored ball later, refused lines by reason, and what each provider did.
  commentary: z.object({
    attached: z.number().int().nonnegative(), upgraded: z.number().int().nonnegative(), rejected: z.record(z.string(), z.number().int().nonnegative()),
    providers: z.record(z.string(), z.object({
      calls: z.number().int().nonnegative(), accepted: z.number().int().nonnegative(), rejected: z.number().int().nonnegative(),
      avgMs: z.number().nonnegative(), maxMs: z.number().nonnegative(),
    })),
  }),
  // Questions by how they were routed: a pattern, the model, or its remembered choice; and how many were refused or got 503.
  ask: z.object({
    questions: z.number().int().nonnegative(), patterns: z.number().int().nonnegative(), routed: z.number().int().nonnegative(),
    cached: z.number().int().nonnegative(), refused: z.number().int().nonnegative(), unavailable: z.number().int().nonnegative(),
  }),
  // Innings summaries stored by this process, and highlights a model worded: used, or refused by the checks.
  summaries: z.object({ stored: z.number().int().nonnegative(), reworded: z.number().int().nonnegative(), rejected: z.number().int().nonnegative() }),
  // Wicket notifications: whether the server has keys, messages accepted and refused by push services, dead subscriptions removed.
  push: z.object({ enabled: z.boolean(), sent: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), removed: z.number().int().nonnegative() }),
  uptimeSeconds: z.number().nonnegative(),
  simulator: z.object({
    status: z.enum(['running', 'stopped']),
    lastSeq: z.number().int().nonnegative().nullable(),
    lastBallAgeMs: z.number().nonnegative().nullable(),
    round: z.number().int().nullable(),
    innings: z.number().int().nullable(),
  }),
  realtime: z.object({
    sockets: z.object({ total: z.number().int().nonnegative(), perMatch: z.record(z.string(), z.number().int().nonnegative()) }),
    ballsBroadcast: z.number().int().nonnegative(),
    messagesBroadcast: z.number().int().nonnegative(),
    slowConsumerCloses: z.number().int().nonnegative(),
    refusedConnections: z.number().int().nonnegative(),
    gapRecoveries: z.number().int().nonnegative(),
    replays: z.object({ ring: z.number().int().nonnegative(), database: z.number().int().nonnegative(), truncated: z.number().int().nonnegative() }),
    replayQueue: z.object({ running: z.number().int().nonnegative(), waiting: z.number().int().nonnegative() }),
    broadcastMs: z.object({ p50: z.number().nullable(), p95: z.number().nullable(), max: z.number().nullable(), samples: z.number().int().nonnegative() }),
  }),
});

// ---- users and auth ----
export const userSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string().min(1),
  role: roleSchema,
});
export type User = z.infer<typeof userSchema>;

// Something a reader can see: not only spaces, zero-width or other invisible characters.
const visible = (s: string) => /[^\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/u.test(s);
const NOT_VISIBLE = 'must contain something visible';

const emailField = z.string().trim().toLowerCase().max(254).email();

export const signupBodySchema = z.object({
  email: emailField,
  password: z.string().min(8).max(128),
  name: z.string().trim().max(60).refine(visible, NOT_VISIBLE),
});
export const loginBodySchema = z.object({ email: emailField, password: z.string().min(1).max(128) });
export const authResponseSchema = z.object({ token: z.string().min(1), user: userSchema });
export const meResponseSchema = z.object({ user: userSchema });

// ---- balls and scores ----
export const scoreSchema = z.object({
  runs: z.number().int().nonnegative(),
  wickets: z.number().int().min(0).max(10),
  legalBalls: z.number().int().nonnegative(),
  overs: z.string().regex(/^\d+\.[0-5]$/),
  runRate: z.number().nonnegative(),
});
export type Score = z.infer<typeof scoreSchema>;

export const extraTypeSchema = z.enum(['wide', 'no_ball', 'bye', 'leg_bye']);

export const ballSchema = z.object({
  type: z.literal('ball'),
  seq: z.number().int().positive(),
  matchId: z.string(),
  round: z.number().int().nonnegative(),
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().nonnegative(),
  ball: z.number().int().min(0).max(6),
  legal: z.boolean(),
  batter: z.string(),
  bowler: z.string(),
  runsBat: z.number().int().nonnegative(),
  extra: z.object({ type: extraTypeSchema.nullable(), runs: z.number().int().nonnegative() }),
  totalRuns: z.number().int().nonnegative(),
  wicket: z.object({ kind: z.string(), player: z.string() }).nullable(),
  score: scoreSchema,
  commentary: z.object({ text: z.string(), source: z.enum(['template', 'ai']) }).nullable(),
  ts: z.string().datetime(),
});
export type Ball = z.infer<typeof ballSchema>;

export const BALLS_PAGE_LIMIT = 5000; // D16
export const ballsResponseSchema = z.object({
  balls: z.array(ballSchema),
  hasMore: z.boolean().optional(),
  nextSince: z.number().int().optional(),
});

// ---- predictions ----
export const predictionBodySchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0).max(19),
  bucket: bucketSchema,
});
export const predictionStatusSchema = z.enum(['pending', 'scored', 'void']);
export const predictionSchema = z.object({
  id: z.string(),
  round: z.number().int().optional(),
  innings: z.number().int(),
  over: z.number().int(),
  bucket: bucketSchema,
  status: predictionStatusSchema,
  points: z.number().int().nullable().optional(),
  actualRuns: z.number().int().nullable().optional(),
});
export const predictionResponseSchema = z.object({ prediction: predictionSchema });
export const myPredictionsResponseSchema = z.object({ predictions: z.array(predictionSchema) });

const overTargetSchema = z.object({ round: z.number().int(), innings: z.number().int(), over: z.number().int() });
export const predictionWindowResponseSchema = z.object({
  matchId: z.string(),
  round: z.number().int(),
  innings: z.number().int(),
  over: z.number().int().nullable(), // the first over of this innings that has not started; null in the last over
  nextInnings: overTargetSchema.nullable(), // over 0 of the next innings, open during the last over
});

// ---- leaderboard ----
export const leaderboardRowSchema = z.object({
  rank: z.number().int().positive(),
  userId: z.string(),
  name: z.string(),
  points: z.number().int(),
  score: z.number().int(),
  correct: z.number().int().nonnegative(),
  adjacent: z.number().int().nonnegative(),
});
export const leaderboardResponseSchema = z.object({ leaderboard: z.array(leaderboardRowSchema) });

// ---- chat ----
export const chatBodySchema = z.object({ text: z.string().trim().max(500).refine(visible, NOT_VISIBLE) });
export const chatMessageSchema = z.object({
  id: z.union([z.string(), z.number()]),
  userId: z.string(),
  name: z.string(),
  text: z.string(),
  ts: z.string().datetime(),
});
export const chatResponseSchema = z.object({ message: chatMessageSchema });
// GET /api/matches/:id/chat (OURS): the newest page before `before`, oldest first inside the page.
export const chatHistoryResponseSchema = z.object({ messages: z.array(chatMessageSchema), hasMore: z.boolean() });

// ---- ask the match ----
export const askBodySchema = z.object({ question: z.string().trim().min(1).max(500) });
export const askResponseSchema = z.object({
  answer: z.string(),
  answerable: z.boolean().optional(),
  evidence: z.array(z.object({ label: z.string(), value: z.union([z.string(), z.number()]) })).optional(),
});

// ---- wicket notifications (B3) ----
// What a browser's PushSubscription.toJSON() gives; other fields are dropped.
export const pushEndpointSchema = z.object({ endpoint: z.string().min(1).max(1024) });
export const pushSubscribeSchema = pushEndpointSchema.extend({ keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) });
export const pushKeySchema = z.object({ publicKey: z.string().nullable() });

// ---- innings summaries (G2) ----
export const inningsSummarySchema = z.object({
  matchId: z.string(), round: z.number().int(), innings: z.number().int(),
  highlights: z.array(z.string()), source: z.enum(['template', 'ai']), createdAt: z.string().datetime(),
});
export type InningsSummary = z.infer<typeof inningsSummarySchema>;
// GET /api/matches/:id/summaries: the latest ones, newest first.
export const summariesResponseSchema = z.object({ summaries: z.array(inningsSummarySchema) });

// ---- matches ----
export const matchSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  teamA: z.string(),
  teamB: z.string(),
  status: z.string(),
  innings: z.number().int(),
  round: z.number().int(),
  score: scoreSchema,
  lastSeq: z.number().int().nonnegative(),
});
export const matchesResponseSchema = z.object({ matches: z.array(matchSummarySchema) });
// GET /api/matches/:id (OURS): the summary plus the oldest retained seq.
export const matchDetailSchema = matchSummarySchema.extend({ firstSeq: z.number().int().nonnegative() });

// GET /api/matches/:id/scorecard (OURS): the innings being played first, then the one before it.
export const inningsCardSchema = z.object({
  round: z.number().int(), innings: z.number().int(), current: z.boolean(), team: z.string(),
  runs: z.number().int().nonnegative(), wickets: z.number().int().min(0).max(10), legalBalls: z.number().int().nonnegative(),
  overs: z.string(), runRate: z.number().nonnegative(),
  batting: z.array(z.object({
    name: z.string(), runs: z.number().int(), balls: z.number().int(), fours: z.number().int(), sixes: z.number().int(),
    strikeRate: z.number(), out: z.string().nullable(), // how the batter got out, null when not out
  })),
  bowling: z.array(z.object({
    name: z.string(), legalBalls: z.number().int(), overs: z.string(), runs: z.number().int(), wickets: z.number().int(), economy: z.number(),
  })),
  extras: z.object({ total: z.number().int(), wides: z.number().int(), noBalls: z.number().int(), byes: z.number().int(), legByes: z.number().int() }),
  fallOfWickets: z.array(z.object({
    wicket: z.number().int(), player: z.string(), kind: z.string(), bowler: z.string(), runs: z.number().int(), overs: z.string(),
  })),
});
export type InningsCard = z.infer<typeof inningsCardSchema>;
export const scorecardSchema = z.object({ matchId: z.string(), lastSeq: z.number().int().nonnegative(), innings: z.array(inningsCardSchema) });
export type Scorecard = z.infer<typeof scorecardSchema>;

// POST /api/matches/:id/simulate
export const simulateBodySchema = z.object({ action: z.enum(['start', 'stop', 'fire']).default('fire') });
export const simulateResponseSchema = z.object({
  ok: z.literal(true),
  running: z.boolean(),
  lastSeq: z.number().int().nonnegative(),
  ball: ballSchema.optional(),
});

// ---- websocket: query params and message union ----
export const wsParamsSchema = z.object({
  matchId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  since: z.string().regex(/^\d{1,15}$/).transform(Number).optional(), // digits only: Number() would also read "", "1e3" and "0x10"
});

export const wsMessageSchema = z.discriminatedUnion('type', [
  ballSchema,
  z.object({
    type: z.literal('hello'),
    matchId: z.string(),
    lastSeq: z.number().int().nonnegative(), // newest ball on the server when the socket connected
    serverTime: z.string().datetime(),
    replay: z.number().int().nonnegative(), // balls that will be replayed before live ones
    truncated: z.boolean().optional(), // the requested range was longer than the replay cap
    firstSeq: z.number().int().optional(), // with truncated: the first seq that will be sent
  }),
  z.object({ type: z.literal('commentary'), matchId: z.string(), ballSeq: z.number().int(), text: z.string(), source: z.enum(['template', 'ai']) }),
  z.object({ type: z.literal('leaderboard'), matchId: z.string(), leaderboard: z.array(leaderboardRowSchema) }),
  z.object({ type: z.literal('prediction_window'), matchId: z.string(), round: z.number().int(), innings: z.number().int(), over: z.number().int(), status: z.enum(['open', 'locked']) }),
  z.object({ type: z.literal('chat'), matchId: z.string(), message: chatMessageSchema }),
  z.object({ type: z.literal('innings_summary'), matchId: z.string(), innings: z.number().int(), round: z.number().int(), highlights: z.array(z.string()) }),
]);
export type WsMessage = z.infer<typeof wsMessageSchema>;
export * from './predictions';
