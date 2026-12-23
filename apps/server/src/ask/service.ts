import type { Pool } from 'pg';
import type { LlmClient } from '../llm/client';
import { runQuery, type Evidence } from './answer';
import { loadContext, type MatchContext } from './facts';
import { matchPattern, normalise } from './patterns';
import { offScope, parseRoute, routerMessages } from './router';
import type { MatchQuery } from './query';

export const REFUSAL = 'I can only answer questions about this match from its stored balls: the score, target, batters, bowlers, overs, extras, boundaries, wickets and partnerships.';

export interface AskResult { answer: string; answerable: boolean; evidence: Evidence[] }
export type AskOutcome = { status: 'no_match' } | { status: 'unavailable' } | { status: 'ok'; result: AskResult };

const CACHE_MAX = 500;
const CACHE_MS = 3_600_000;

// Routes a question to one query: patterns first, then the off-scope check, then the model. See ARCHITECTURE.md section 8.
export class AskService {
  // What a question asks for does not depend on the score, so the model's choice can be remembered; the answer never is.
  private readonly routes = new Map<string, { at: number; query: MatchQuery | null }>();
  private readonly s = { questions: 0, patterns: 0, routed: 0, cached: 0, refused: 0, unavailable: 0 };

  constructor(private readonly db: Pool, private readonly llm: LlmClient, private readonly o: { deadlineMs?: number; providerTimeoutMs?: number; now?: () => number } = {}) {}

  stats() {
    return { ...this.s };
  }

  async ask(matchId: string, question: string): Promise<AskOutcome> {
    const c = await loadContext(this.db, matchId);
    if (!c) return { status: 'no_match' };
    this.s.questions++;
    let query = matchPattern(c, question);
    if (query) this.s.patterns++;
    else if (offScope(c, question)) query = null;
    else {
      const routed = await this.route(c, question);
      if (routed === 'unavailable') {
        this.s.unavailable++;
        return { status: 'unavailable' };
      }
      query = routed;
    }
    if (!query) {
      this.s.refused++;
      return { status: 'ok', result: { answer: REFUSAL, answerable: false, evidence: [] } };
    }
    return { status: 'ok', result: { ...(await runQuery(this.db, c, query)), answerable: true } };
  }

  private async route(c: MatchContext, question: string): Promise<MatchQuery | null | 'unavailable'> {
    const now = (this.o.now ?? Date.now)();
    const key = `${c.id}|${normalise(question)}`;
    const hit = this.routes.get(key);
    if (hit && now - hit.at < CACHE_MS) {
      this.s.cached++;
      return hit.query;
    }
    let reply: string;
    try {
      reply = (await this.llm.complete({
        feature: 'ask', messages: routerMessages(c, question), maxTokens: 120, temperature: 0,
        deadlineMs: this.o.deadlineMs ?? 8000, providerTimeoutMs: this.o.providerTimeoutMs ?? 4000,
      })).text;
    } catch {
      return 'unavailable';
    }
    const query = parseRoute(c, question, reply);
    this.s.routed++;
    this.routes.delete(key);
    this.routes.set(key, { at: now, query });
    if (this.routes.size > CACHE_MAX) this.routes.delete(this.routes.keys().next().value as string);
    return query;
  }
}
