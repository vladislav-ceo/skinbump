import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../model';
import { normalizeAttribution } from '../tracking';
import { brand, db, Rejected, transaction } from './db';
import { recordEvent } from './events';

export const cookieName = 'upgrader_session';
export const sessionSeconds = 12 * 60 * 60;
export const demoEnabled = () => process.env.DEMO_ENABLED === '1';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const loginSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('player'), attribution: z.record(z.string().max(60), z.string().max(256)).optional() }),
  z.object({ role: z.literal('admin'), code: z.string().min(1).max(256) }),
]);

export async function activeUser(token?: string) {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const { rows } = await db.query<Actor>(`SELECT u.id, u.name, u.role, u.banned_at, u.withdrawal_blocked_at
    FROM sessions s JOIN users u ON (s.brand_id, s.user_id) = (u.brand_id, u.id)
    WHERE s.digest = $1 AND s.brand_id = $2 AND s.expires_at > now()`, [digest(token), brand()]);
  return rows[0] ?? null;
}

export async function signOut(token?: string) {
  if (token) await db.query('DELETE FROM sessions WHERE brand_id = $1 AND digest = $2', [brand(), digest(token)]);
}

export async function signIn(input: z.infer<typeof loginSchema>) {
  if (!demoEnabled()) throw new Rejected('Демо-вход отключён.', 403);
  if (input.role === 'admin') {
    const secret = process.env.DEMO_ADMIN_KEY;
    if (!secret || secret.length < 16 || !timingSafeEqual(Buffer.from(digest(secret), 'hex'), Buffer.from(digest(input.code), 'hex'))) {
      throw new Rejected('Неверный или недоступный код админки.', 401);
    }
  }
  const token = randomBytes(32).toString('base64url');
  const id = brand();

  await transaction(async client => {
    let userId: string;
    if (input.role === 'admin') {
      const { rows: [user] } = await client.query<{ id: string }>(`INSERT INTO users (brand_id, name, role)
        VALUES ($1, 'Демо-администратор', 'admin') ON CONFLICT (brand_id) WHERE role = 'admin'
        DO UPDATE SET last_seen_at = now() RETURNING id`, [id]);
      userId = user.id;
    } else {
      const attribution = normalizeAttribution(Object.entries(input.attribution ?? {}));
      const name = `Игрок ${randomBytes(3).toString('hex').toUpperCase()}`;
      const { rows: [user] } = await client.query<{ id: string }>(`INSERT INTO users (brand_id, name, attribution)
        VALUES ($1, $2, $3) RETURNING id`, [id, name, attribution]);
      userId = user.id;
      await client.query('INSERT INTO wallets (brand_id, user_id) VALUES ($1, $2)', [id, userId]);
      const starter = id === 'skinup' ? ['rust-wooden-crate', 'rust-supply-box', 'rust-hatchet-rusty'] : ['field-kit', 'repair-tool', 'scout-vest'];
      await client.query(`INSERT INTO inventory (brand_id, user_id, item_id)
        SELECT brand_id, $2, items.id FROM items WHERE brand_id = $1 AND active
          AND items.id = ANY($3::text[])`, [id, userId, starter]);
      await recordEvent(client, userId, 'register');
    }
    await client.query(`INSERT INTO sessions (digest, brand_id, user_id, expires_at)
      VALUES ($1, $2, $3, now() + make_interval(secs => $4))`, [digest(token), id, userId, sessionSeconds]);
  });
  return token;
}
