import type { Pool } from 'pg';
import type { User } from '@krikbuzz/shared';
import { AppError } from './errors';

export interface UserRow extends User {
  password_hash: string;
}

const COLUMNS = 'id, email, name, role, password_hash';

// Never spread a row into a response: only these four fields leave the server.
export const publicUser = (u: User): User => ({ id: u.id, email: u.email, name: u.name, role: u.role });

export async function insertUser(
  db: Pool,
  u: { email: string; name: string; passwordHash: string; role: User['role'] },
): Promise<UserRow> {
  try {
    const { rows } = await db.query<UserRow>(
      `INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
      [u.email, u.name, u.passwordHash, u.role],
    );
    return rows[0]!;
  } catch (err) {
    // The unique index on the case-insensitive email column is the real guard, not a prior SELECT.
    if ((err as { code?: string }).code === '23505') throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    throw err;
  }
}

export async function findUserByEmail(db: Pool, email: string): Promise<UserRow | undefined> {
  return (await db.query<UserRow>(`SELECT ${COLUMNS} FROM users WHERE email = $1`, [email])).rows[0];
}

export async function findUserById(db: Pool, id: string): Promise<UserRow | undefined> {
  // A malformed uuid would make Postgres throw; treat it as "no such user".
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  return (await db.query<UserRow>(`SELECT ${COLUMNS} FROM users WHERE id = $1`, [id])).rows[0];
}
