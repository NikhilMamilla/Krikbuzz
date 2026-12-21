import type { Pool } from 'pg';
import type { Config } from './config';
import type { PasswordService } from './auth/password';
import { findUserByEmail } from './users';

export type SeedAction = 'created' | 'updated' | 'unchanged';

// Creates the public test accounts (see README "Test logins"). Safe to run on every boot:
//  - missing account: created;
//  - account exists and the env password still matches: left exactly as it is;
//  - account exists but the env password changed: password and role are reset to the seeded values.
export async function seedUsers(
  db: Pool,
  passwords: PasswordService,
  config: Pick<Config, 'ADMIN_EMAIL' | 'ADMIN_PASSWORD' | 'FAN_EMAIL' | 'FAN_PASSWORD'>,
): Promise<Record<string, SeedAction>> {
  const wanted = [
    { email: config.ADMIN_EMAIL, password: config.ADMIN_PASSWORD, name: 'Admin', role: 'admin' },
    { email: config.FAN_EMAIL, password: config.FAN_PASSWORD, name: 'Fan', role: 'fan' },
  ];
  const result: Record<string, SeedAction> = {};
  for (const w of wanted) {
    if (!w.email || !w.password) continue;
    const existing = await findUserByEmail(db, w.email);
    if (existing && (await passwords.verify(w.password, existing.password_hash))) {
      result[w.email] = 'unchanged';
      continue;
    }
    const hash = await passwords.hash(w.password);
    if (existing) {
      await db.query('UPDATE users SET password_hash = $1, role = $2 WHERE id = $3', [hash, w.role, existing.id]);
      result[w.email] = 'updated';
    } else {
      // ON CONFLICT covers two instances booting at once
      const ins = await db.query('INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING', [w.email, w.name, hash, w.role]);
      result[w.email] = ins.rowCount ? 'created' : 'unchanged';
    }
  }
  return result;
}
