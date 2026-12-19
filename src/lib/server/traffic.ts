import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { NextResponse } from 'next/server';
import { z } from 'zod';
import { normalizeAttribution } from '../tracking';
import { brand, transaction } from './db';

export const trafficCookie = 'skinbump_visitor';
const visitSeconds = 90 * 24 * 60 * 60;
const validVisitor = (value?: string): value is string => !!value && /^[A-Za-z0-9_-]{43}$/.test(value);
const visitorDigest = (value: string) => createHash('sha256').update(value).digest('hex');
const newVisitor = () => randomBytes(32).toString('base64url');
export const touchInput = z.strictObject({
  navigationId: z.uuid(),
  path: z.string().min(1).max(160).regex(/^\/(?:[a-z0-9_%-]+(?:\/[a-z0-9_%-]+)*\/?)?$/i),
  attribution: z.record(z.string().max(60), z.string().max(256)),
});

type Touch = { id: string; occurred_at: Date; attribution: Record<string, string>; landing_path: string; user_id: string | null };

async function trafficEvent(client: PoolClient, touch: Touch, clickId: string, name: 'traffic_click' | 'traffic_linked') {
  await client.query(`INSERT INTO analytics_events (brand_id, user_id, name, payload, created_at)
    VALUES ($1, $2, $3, $4, $5)`, [brand(), touch.user_id, name, {
    click_id: clickId, touch_id: touch.id, landed_at: touch.occurred_at, landing_path: touch.landing_path, attribution: touch.attribution,
  }, name === 'traffic_click' ? touch.occurred_at : new Date()]);
}

export async function captureTouch(input: z.infer<typeof touchInput>, existing?: string, userId?: string) {
  let visitor = validVisitor(existing) ? existing : newVisitor();
  return transaction(async client => {
    let scope = [brand(), visitorDigest(visitor)];
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [scope.join(':')]);
    let playerClickId: string | undefined;
    if (userId) {
      const { rows: [player] } = await client.query<{ click_id: string }>('SELECT COALESCE(click_id, id) AS click_id FROM users WHERE brand_id = $1 AND id = $2', [brand(), userId]);
      playerClickId = player?.click_id;
      const otherPlayer = await client.query(`SELECT 1 FROM traffic_touches
        WHERE brand_id = $1 AND visitor_digest = $2 AND user_id IS NOT NULL AND user_id <> $3 LIMIT 1`, [...scope, userId]);
      if (otherPlayer.rowCount) {
        visitor = newVisitor();
        scope = [brand(), visitorDigest(visitor)];
      }
    }
    const { rows: [touch] } = await client.query<Touch>(`INSERT INTO traffic_touches
      (brand_id, visitor_digest, navigation_id, user_id, landing_path, attribution)
      VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (brand_id, visitor_digest, navigation_id) DO NOTHING RETURNING *`,
    [...scope, input.navigationId, userId ?? null, input.path, normalizeAttribution(Object.entries(input.attribution))]);
    const { rows: [first] } = await client.query<{ id: string }>(`SELECT id FROM traffic_touches
      WHERE brand_id = $1 AND visitor_digest = $2 ORDER BY occurred_at, id LIMIT 1`, scope);
    const clickId = playerClickId ?? first.id;
    if (touch) {
      await trafficEvent(client, touch, clickId, 'traffic_click');
      return { clickId, touchId: touch.id, visitor };
    }
    const { rows: [prior] } = await client.query<{ id: string }>(`SELECT id FROM traffic_touches
      WHERE brand_id = $1 AND visitor_digest = $2 AND navigation_id = $3`, [...scope, input.navigationId]);
    return { clickId, touchId: prior.id, visitor };
  });
}

export async function linkTouches(client: PoolClient, visitor: string | undefined, userId: string) {
  let linked: Touch[] = [];
  if (validVisitor(visitor)) {
    const scope = [brand(), visitorDigest(visitor)];
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [scope.join(':')]);
    const { rows } = await client.query<Touch>(`UPDATE traffic_touches SET user_id = $3
      WHERE brand_id = $1 AND visitor_digest = $2 AND user_id IS NULL AND occurred_at >= now() - interval '90 days'
        AND NOT EXISTS (SELECT 1 FROM traffic_touches prior WHERE prior.brand_id = $1 AND prior.visitor_digest = $2
          AND prior.user_id IS NOT NULL AND prior.user_id <> $3)
      RETURNING *`, [...scope, userId]);
    linked = rows;
  }
  const { rows: [player] } = await client.query<{ click_id: string }>(`UPDATE users u SET click_id = COALESCE(u.click_id, (
    SELECT t.id FROM traffic_touches t WHERE t.brand_id = u.brand_id AND t.user_id = u.id
    ORDER BY t.occurred_at, t.id LIMIT 1
  ), u.id) WHERE u.brand_id = $1 AND u.id = $2 RETURNING click_id`, [brand(), userId]);
  for (const touch of linked) await trafficEvent(client, touch, player.click_id, 'traffic_linked');
}

export function setTrafficVisitor(response: NextResponse, origin: string, visitor = '') {
  response.cookies.set(trafficCookie, visitor, { httpOnly: true, sameSite: 'lax', secure: origin.startsWith('https:'), path: '/',
    maxAge: visitor ? visitSeconds : 0 });
}
