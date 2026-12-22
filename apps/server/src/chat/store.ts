import type { Pool } from 'pg';
import { AppError } from '../errors';

// What the API and the WebSocket send: ids are strings (bigint), names only, never an email.
export interface ChatMessage { id: string; userId: string; name: string; text: string; ts: string }

interface Row { id: string; user_id: string; name: string; body: string; created_at: Date }
const toMessage = (r: Row): ChatMessage => ({ id: r.id, userId: r.user_id, name: r.name, text: r.body, ts: r.created_at.toISOString() });

export const CHAT_KEEP = 2000; // newest messages kept per match (D43)

// One round trip: the insert and the author's name come back together (the token carries no name).
export async function insertMessage(db: Pick<Pool, 'query'>, matchId: string, userId: string, text: string): Promise<ChatMessage> {
  try {
    const { rows } = await db.query<Row>(
      `WITH ins AS (INSERT INTO chat_messages (match_id, user_id, body) VALUES ($1, $2, $3) RETURNING id, user_id, body, created_at)
       SELECT ins.id::text AS id, ins.user_id, u.name, ins.body, ins.created_at FROM ins JOIN users u ON u.id = ins.user_id`,
      [matchId, userId, text],
    );
    return toMessage(rows[0]!);
  } catch (err) {
    // The author or the match disappeared between the checks and the insert.
    if ((err as { code?: string }).code === '23503') {
      if (/match/.test((err as { constraint?: string }).constraint ?? '')) throw new AppError(404, 'MATCH_NOT_FOUND', 'Match not found');
      throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid token');
    }
    throw err;
  }
}

// The newest `limit` messages older than `before` (all, if absent), oldest first inside the page.
export async function listMessages(db: Pick<Pool, 'query'>, matchId: string, limit: number, before?: string): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
  const { rows } = await db.query<Row>(
    `SELECT c.id::text AS id, c.user_id, u.name, c.body, c.created_at
       FROM chat_messages c JOIN users u ON u.id = c.user_id
      WHERE c.match_id = $1 AND ($2::bigint IS NULL OR c.id < $2::bigint)
      ORDER BY c.id DESC LIMIT $3`,
    [matchId, before ?? null, limit + 1],
  );
  return { messages: rows.slice(0, limit).reverse().map(toMessage), hasMore: rows.length > limit };
}

// Keeps the newest `keep` messages of every match (or of one match, for a test that must not touch the others). Returns how many rows went.
export async function trimChat(db: Pick<Pool, 'query'>, keep = CHAT_KEEP, matchId?: string): Promise<number> {
  const res = await db.query(
    `DELETE FROM chat_messages c USING (
       SELECT id, row_number() OVER (PARTITION BY match_id ORDER BY id DESC) AS rn FROM chat_messages WHERE ($2::text IS NULL OR match_id = $2)) x
      WHERE c.id = x.id AND x.rn > $1`,
    [keep, matchId ?? null],
  );
  return res.rowCount ?? 0;
}
