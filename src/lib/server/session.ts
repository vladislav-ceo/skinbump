import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { NextResponse } from 'next/server';
import { z } from 'zod';
import type { Actor } from '../model';
import { normalizeAttribution } from '../tracking';
import { brand, db, Rejected, transaction } from './db';
import { recordEvent } from './events';
import { notifyPlayer } from './notifications';
import { linkTouches } from './traffic';

export const cookieName = 'upgrader_session';
export const sessionSeconds = 12 * 60 * 60;
export const demoPlayerCookie = 'skinbump_demo_player';
const rememberedSeconds = 90 * 24 * 60 * 60;
export const demoEnabled = () => process.env.DEMO_ENABLED === '1';
export const digest = (text: string) => createHash('sha256').update(text).digest('hex');
export const isSessionToken = (value?: string): value is string => !!value && /^[A-Za-z0-9_-]{43}$/.test(value);
export type SignInProvider = 'google' | 'steam';
export const loginSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('player'), attribution: z.record(z.string().max(60), z.string().max(256)).optional() }),
  z.object({ role: z.literal('admin'), code: z.string().min(1).max(256) }),
]);

export async function activeUser(token?: string) {
  if (!isSessionToken(token)) return null;
  const { rows } = await db.query<Actor>(`SELECT u.id, u.name, u.role, u.banned_at, u.withdrawal_blocked_at
    FROM sessions s JOIN users u ON (s.brand_id, s.user_id) = (u.brand_id, u.id)
    WHERE s.digest = $1 AND s.brand_id = $2 AND s.expires_at > now()`, [digest(token), brand()]);
  return rows[0] ?? null;
}

export async function signOut(token?: string) {
  if (token) await db.query('DELETE FROM sessions WHERE brand_id = $1 AND digest = $2', [brand(), digest(token)]);
}

export function setSession(response: NextResponse, origin: string, scope: 'player' | 'admin', token = '', maxAge = 0) {
  response.cookies.set(`${cookieName}_${scope}`, token, { httpOnly: true, sameSite: 'strict', secure: origin.startsWith('https:'), path: '/', maxAge });
  return response;
}

export function setDemoPlayer(response: NextResponse, origin: string, token: string) {
  response.cookies.set(demoPlayerCookie, token, { httpOnly: true, sameSite: 'lax', secure: origin.startsWith('https:'), path: '/', maxAge: rememberedSeconds });
}

export async function rememberDemoPlayer(userId: string, remembered?: string) {
  if (!demoEnabled() || isSessionToken(remembered)) return;
  const token = randomBytes(32).toString('base64url');
  const result = await db.query(`INSERT INTO player_identities (brand_id, provider, subject, user_id)
    SELECT u.brand_id, 'demo', $3, u.id FROM users u WHERE u.brand_id = $1 AND u.id = $2 AND u.role = 'player'
    AND NOT EXISTS (SELECT 1 FROM player_identities i WHERE i.brand_id = u.brand_id AND i.user_id = u.id AND i.provider <> 'demo')`,
  [brand(), userId, digest(token)]);
  return result.rowCount ? token : undefined;
}

async function createSession(client: PoolClient, userId: string, provider?: SignInProvider | 'demo') {
  const token = randomBytes(32).toString('base64url');
  await client.query(`INSERT INTO sessions (digest, brand_id, user_id, expires_at)
    VALUES ($1, $2, $3, now() + make_interval(secs => $4))`, [digest(token), brand(), userId, sessionSeconds]);
  if (provider) await notifyPlayer(client, userId, { category: 'account', tone: 'info', title: 'Вход в аккаунт',
    detail: provider === 'demo' ? 'Открыта тестовая сессия.' : `Новый сеанс через ${provider === 'steam' ? 'Steam' : 'Google'}.`, href: '/profile' });
  return token;
}

export async function signInPlayer(provider: SignInProvider | 'demo', subject: string, attribution: Record<string, string>, displayName?: string, visitor?: string) {
  const id = brand();
  return transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${id}:${provider}:${subject}`]);
    const { rows: [identity] } = await client.query<{ user_id: string }>(`SELECT user_id FROM player_identities
      WHERE brand_id = $1 AND provider = $2 AND subject = $3`, [id, provider, subject]);
    if (identity) {
      await client.query('UPDATE users SET last_seen_at = now() WHERE brand_id = $1 AND id = $2', [id, identity.user_id]);
      await linkTouches(client, visitor, identity.user_id);
      await recordEvent(client, identity.user_id, 'logged_in', {}, true);
      return createSession(client, identity.user_id, provider);
    }
    const name = displayName?.trim().slice(0, 80) || `Игрок ${randomBytes(3).toString('hex').toUpperCase()}`;
    const { rows: [user] } = await client.query<{ id: string }>(`INSERT INTO users (brand_id, name, attribution)
      VALUES ($1, $2, $3) RETURNING id`, [id, name, normalizeAttribution(Object.entries(attribution))]);
    await client.query('INSERT INTO player_identities (brand_id, provider, subject, user_id) VALUES ($1, $2, $3, $4)', [id, provider, subject, user.id]);
    await client.query('INSERT INTO wallets (brand_id, user_id) VALUES ($1, $2)', [id, user.id]);
    if (demoEnabled()) {
      const starter = id === 'skinup' ? ['rust-wooden-crate', 'rust-supply-box', 'rust-hatchet-rusty'] : ['field-kit', 'repair-tool', 'scout-vest'];
      await client.query(`INSERT INTO inventory (brand_id, user_id, item_id)
        SELECT brand_id, $2, items.id FROM items WHERE brand_id = $1 AND active
          AND items.id = ANY($3::text[])`, [id, user.id, starter]);
    }
    await linkTouches(client, visitor, user.id);
    await recordEvent(client, user.id, 'register');
    return createSession(client, user.id, provider);
  });
}

export async function signIn(input: z.infer<typeof loginSchema>, remembered?: string, visitor?: string): Promise<{ token: string; remembered?: string }> {
  if (!demoEnabled()) throw new Rejected('Демо-вход отключён.', 403);
  if (input.role === 'player') {
    const browser = isSessionToken(remembered) ? remembered : randomBytes(32).toString('base64url');
    return { token: await signInPlayer('demo', digest(browser), input.attribution ?? {}, undefined, visitor), remembered: browser };
  }
  const secret = process.env.DEMO_ADMIN_KEY;
  if (!secret || secret.length < 16 || !timingSafeEqual(Buffer.from(digest(secret), 'hex'), Buffer.from(digest(input.code), 'hex'))) {
    throw new Rejected('Неверный или недоступный код админки.', 401);
  }
  const token = await transaction(async client => {
    const { rows: [user] } = await client.query<{ id: string }>(`INSERT INTO users (brand_id, name, role)
      VALUES ($1, 'Демо-администратор', 'admin') ON CONFLICT (brand_id) WHERE role = 'admin'
      DO UPDATE SET last_seen_at = now() RETURNING id`, [brand()]);
    return createSession(client, user.id);
  });
  return { token };
}
