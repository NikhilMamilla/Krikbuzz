import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { ErrorBody } from '@krikbuzz/shared';
import { ZodError } from 'zod';
import type { Writable } from 'node:stream';
import { BusyError, createPasswordService, type PasswordService } from './auth/password';
import { createTokenService, type TokenService } from './auth/tokens';
import { AppError } from './errors';
import { registerAuthGuards } from './auth/guards';
import { registerAuthRoutes } from './routes/auth';
import { announceAfterBall } from './predictions/announce';
import { Leaderboard } from './predictions/leaderboard';
import { registerMatchRoutes } from './routes/matches';
import { registerPredictionRoutes } from './routes/predictions';
import { registerSimulateRoute } from './routes/simulate';
import { createEventBus, type EventBus } from './sim/eventBus';
import { SimulatorManager } from './sim/simulator';
import type { Config } from './config';
import { createPool } from './db/pool';
import { createLlmClient, type LlmClient } from './llm/client';
import { LlmModerator } from './chat/llmModeration';
import { CommentaryService } from './commentary/service';
import { registerHealthRoutes } from './routes/health';
import { registerChatRoutes } from './routes/chat';
import { AskService } from './ask/service';
import { registerAskRoute } from './routes/ask';
import { SummaryService } from './summary/service';
import { createPushSend, type PushSend } from './push/send';
import { PushService } from './push/service';
import { registerPushRoutes } from './routes/push';
import { attachWebSocket } from './ws';

declare module 'fastify' {
  interface FastifyInstance {
    db: Pool;
    writerDb: Pool;
    passwords: PasswordService;
    tokens: TokenService;
    bus: EventBus;
    sim: SimulatorManager;
    leaderboard: Leaderboard;
    llm: LlmClient;
    moderator: LlmModerator;
    commentary: CommentaryService;
    ask: AskService;
    summaries: SummaryService;
    push: PushService;
  }
}

const API_OR_WS = /^\/(api|ws)(\/|\?|$)/;
// A path that names a file. When it is missing the answer is 404, never the page: while two versions overlap during a deploy,
// a browser would otherwise store the page as if it were the script it asked for.
const NAMES_A_FILE = /\.\w+(\?|$)/;

// Builds the app without listening, so tests can start it on a random port.
export function buildApp(config: Config, opts: { logStream?: Writable; push?: { publicKey: string; send: PushSend } } = {}): FastifyInstance {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.body.password', 'body.password', '*.password', '*.password_hash'],
      ...(opts.logStream ? { stream: opts.logStream } : {}),
    },
    frameworkErrors: (err, req, reply) => void errorHandler.call(app, err, req, reply), // an address with a broken %xx
    requestIdHeader: 'x-request-id',
    genReqId: () => randomUUID(),
  });

  const pool = createPool(config.DATABASE_URL, config.DB_POOL_MAX);
  const writerPool = createPool(config.DATABASE_URL, config.DB_WRITER_POOL_MAX);
  app.decorate('db', pool);
  app.decorate('writerDb', writerPool);
  app.decorate('passwords', createPasswordService({ N: config.SCRYPT_N, r: config.SCRYPT_R, p: config.SCRYPT_P }, config.HASH_CONCURRENCY, config.HASH_QUEUE_MAX, config.HASH_MAX_WAIT_MS));
  app.decorate('tokens', createTokenService(config.JWT_SECRET, config.JWT_EXPIRES_DAYS));
  const bus = createEventBus((err) => app.log.error({ err }, 'ball subscriber failed'));
  app.decorate('bus', bus);
  const leaderboard = new Leaderboard(pool);
  app.decorate('leaderboard', leaderboard);
  const llm = createLlmClient(config, app.log);
  app.decorate('llm', llm);
  app.decorate('moderator', new LlmModerator(llm, { deadlineMs: config.MODERATION_DEADLINE_MS, providerTimeoutMs: config.MODERATION_PROVIDER_TIMEOUT_MS }));
  const commentary = new CommentaryService({
    db: pool, bus, llm, log: app.log, tickMs: config.SIM_TICK_MS, batch: config.COMMENTARY_BATCH, idleMs: config.COMMENTARY_IDLE_MS,
    viewers: (matchId) => app.hub.viewers(matchId),
  });
  app.decorate('commentary', commentary);
  app.decorate('ask', new AskService(pool, llm, { deadlineMs: config.ASK_DEADLINE_MS }));
  const summaries = new SummaryService({ db: pool, bus, llm, log: app.log, watched: (matchId) => commentary.watched(matchId) });
  app.decorate('summaries', summaries);
  const push = new PushService({ db: pool, log: app.log, sender: opts.push ?? createPushSend(config, app.log) });
  app.decorate('push', push);
  app.decorate('sim', new SimulatorManager({
    db: writerPool, retentionDb: pool, bus, tickMs: config.SIM_TICK_MS, log: app.log,
    lineFor: (matchId, seq, ball) => commentary.lineFor(matchId, seq, ball),
    afterCommit: (ball, meta, next) => {
      announceAfterBall({ bus, board: leaderboard, log: app.log }, ball, meta, next);
      commentary.onBall(ball, next);
      summaries.onBall(ball, next);
      push.onBall(ball, next);
    },
  }));
  app.addHook('onClose', async () => {
    await app.sim.stopAll(); // before the pool closes, so no tick writes into a closed pool
    await Promise.all([commentary.stop(), summaries.stop(), push.stop()]);
    await Promise.all([pool.end(), writerPool.end()]);
  });
  app.setErrorHandler(errorHandler);
  const webDist = config.WEB_DIST ?? join(__dirname, '..', '..', 'web', 'dist');
  const security = securityHeaders(webDist);
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id).headers(security);
  });

  registerHealthRoutes(app);
  registerAuthGuards(app);
  registerAuthRoutes(app, { ipPerMin: config.AUTH_RATE_IP_PER_MIN, emailFailsPerMin: config.AUTH_RATE_EMAIL_FAILS_PER_MIN, trustProxy: config.TRUST_PROXY });
  registerMatchRoutes(app);
  registerSimulateRoute(app);
  registerPredictionRoutes(app, { perUserPerMin: config.PREDICTION_RATE_PER_MIN });
  registerChatRoutes(app, { max: config.CHAT_RATE_MAX, windowMs: config.CHAT_RATE_WINDOW_MS });
  registerAskRoute(app, { max: config.ASK_RATE_MAX, windowMs: config.ASK_RATE_WINDOW_MS, trustProxy: config.TRUST_PROXY });
  registerPushRoutes(app);
  attachWebSocket(app, config);
  registerWeb(app, webDist);
  return app;
}

// Every error leaves as {error, code}. Only AppError messages are written for clients;
// anything unexpected is logged and reported as a generic 500.
const errorHandler: Parameters<FastifyInstance['setErrorHandler']>[0] = (err, req, reply) => {
  const send = (status: number, code: string, message: string, headers: Record<string, string> = {}) => {
    const body: ErrorBody = { error: message, code };
    return reply.code(status).headers(headers).send(body);
  };
  if (err instanceof AppError) return send(err.statusCode, err.code, err.message, err.headers);
  if (err instanceof BusyError) return send(503, 'BUSY', 'The server is busy, try again shortly', { 'Retry-After': '2' });
  if (err instanceof ZodError) return send(400, 'VALIDATION_ERROR', 'Invalid request');
  if ((err as { code?: string }).code === '22021') return send(400, 'BAD_REQUEST', 'Malformed request'); // Postgres cannot store a NUL character
  const status = (err as { statusCode?: number }).statusCode;
  if (status && status >= 400 && status < 500) {
    return send(status, status === 413 ? 'PAYLOAD_TOO_LARGE' : 'BAD_REQUEST', status === 413 ? 'Request body is too large' : 'Malformed request');
  }
  req.log.error(err, 'unhandled error');
  return send(500, 'INTERNAL_ERROR', 'Something went wrong');
};

// Scripts may come only from this site, plus the inline ones the built page itself contains, by hash. The login token is in
// localStorage, so a script from anywhere else must not run. Styles are looser: React sets some inline.
function securityHeaders(webDist: string): Record<string, string> {
  const page = join(webDist, 'index.html');
  const inline = existsSync(page) ? [...readFileSync(page, 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)] : [];
  const hashes = inline.map((m) => ` 'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`).join('');
  return {
    'content-security-policy': `default-src 'self'; script-src 'self'${hashes}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'strict-transport-security': 'max-age=31536000', // browsers ignore it over plain http
  };
}

// Serves the built SPA when it exists. API and WS paths always get JSON 404s, never index.html.
function registerWeb(app: FastifyInstance, webDist: string): void {
  const hasWeb = existsSync(join(webDist, 'index.html'));
  if (hasWeb) void app.register(fastifyStatic, { root: webDist });

  app.setNotFoundHandler((req, reply) => {
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (hasWeb && isRead && !API_OR_WS.test(req.url) && !NAMES_A_FILE.test(req.url)) return reply.sendFile('index.html');
    const body: ErrorBody = { error: 'Not found', code: 'NOT_FOUND' };
    return reply.code(404).send(body);
  });
}

