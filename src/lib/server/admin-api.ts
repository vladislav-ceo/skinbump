import { timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import type { Actor } from '../model';
import { analyticsDimension } from '../tracking';
import { brand, db, Rejected } from './db';
import { readProductFinance } from './finance';
import { readNotificationBroadcasts } from './notifications';
import { readAdmin, readAdminPlayer, readFtdDelivery, readRound } from './read';

export async function readAdminRoute(route: string[], params: URLSearchParams, actor: Actor) {
  if (!route.length) {
    const days = Number(params.get('days') || 30);
    if (![7, 14, 30].includes(days)) throw new Rejected('Неизвестный период.');
    return readAdmin(days, (params.get('q') ?? '').trim().toLowerCase().slice(0, 80), analyticsDimension(params.get('dimension') ?? ''));
  }
  if (route.length === 1 && route[0] === 'notifications') return readNotificationBroadcasts();
  if (route.length === 1 && route[0] === 'finance') return readProductFinance(params);
  if (route.length === 2) {
    const [kind, id] = route;
    if (kind === 'players') return readAdminPlayer(z.uuid().parse(id));
    if (kind === 'ftd') return readFtdDelivery(z.uuid().parse(id));
    if (kind === 'rounds') return readRound(z.uuid().parse(id), actor);
  }
  throw new Rejected('Адрес не найден.', 404);
}

export async function controlOperator(request: NextRequest): Promise<Actor> {
  const expected = process.env.CONTROL_OPERATIONS_TOKEN;
  if (!expected || expected.length < 32) throw new Rejected('Адрес не найден.', 404);
  const supplied = Buffer.from(request.headers.get('authorization') ?? '');
  const key = Buffer.from(`Bearer ${expected}`);
  if (supplied.length !== key.length || !timingSafeEqual(supplied, key)) throw new Rejected('Требуется ключ подключения.', 401);
  const lookup = async () => (await db.query<Actor>(`SELECT id, name, role, banned_at, withdrawal_blocked_at
    FROM users WHERE brand_id = $1 AND role = 'admin'`, [brand()])).rows[0];
  const existing = await lookup();
  if (existing) return existing;
  await db.query(`INSERT INTO users (brand_id, name, role) VALUES ($1, 'Control Center', 'admin') ON CONFLICT DO NOTHING`, [brand()]);
  const created = await lookup();
  if (!created) throw new Rejected('Операционный аккаунт проекта недоступен.', 503);
  return created;
}
