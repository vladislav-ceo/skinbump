import type { PoolClient } from 'pg';
import { brand } from './db';

export async function recordEvent(client: PoolClient, userId: string, name: string, properties: Record<string, unknown> = {}, controlOnly = false,
  occurredAt?: Date | string | null) {
  const { rows: [event] } = await client.query<{ id: string; tracker_click: string | null }>(`INSERT INTO analytics_events (brand_id, user_id, name, payload, created_at)
    SELECT u.brand_id, u.id, $3, $4::jsonb || jsonb_build_object('attribution', u.attribution, 'user_id', u.id, 'click_id', COALESCE(u.click_id, u.id)) ||
      CASE WHEN initial.id IS NOT NULL THEN
        CASE WHEN initial.payload ? 'tracking' THEN jsonb_build_object('tracking', initial.payload->'tracking') ELSE '{}'::jsonb END
      WHEN first.id IS NOT NULL THEN jsonb_build_object('tracking', jsonb_build_object(
        'click_id', latest.id, 'attribution', latest.attribution, 'first_click_id', first.id, 'first_attribution', first.attribution))
      ELSE '{}'::jsonb END, COALESCE($5::timestamptz, now())
    FROM users u
    LEFT JOIN LATERAL (SELECT a.id, a.payload FROM analytics_events a WHERE $3 <> 'deposit_pending' AND a.brand_id = u.brand_id
      AND a.name = 'deposit_pending' AND a.payload->>'deposit_id' = $4::jsonb->>'deposit_id' ORDER BY a.created_at, a.id LIMIT 1) initial ON true
    LEFT JOIN LATERAL (SELECT t.id, t.attribution FROM traffic_touches t WHERE t.brand_id = u.brand_id AND t.user_id = u.id
      ORDER BY t.occurred_at, t.id LIMIT 1) first ON initial.id IS NULL
    LEFT JOIN LATERAL (SELECT t.id, t.attribution FROM traffic_touches t WHERE t.brand_id = u.brand_id AND t.user_id = u.id
      AND t.occurred_at >= now() - interval '90 days'
      ORDER BY (t.attribution <> '{}') DESC, t.occurred_at DESC, t.id DESC LIMIT 1) latest ON initial.id IS NULL
    WHERE u.brand_id = $1 AND u.id = $2 RETURNING id, payload -> 'attribution' ->> 'subid' AS tracker_click`, [brand(), userId, name, properties, occurredAt ?? null]);
  const channels = name === 'first_deposit' || name === 'register' ? ['ads', 'analytics'] : ['analytics'];
  if (controlOnly) return;
  if (name === 'first_deposit' && event.tracker_click) channels.push('keitaro');
  await client.query(`INSERT INTO event_deliveries (brand_id, event_id, destination)
    SELECT $1, $2, unnest($3::text[])`, [brand(), event.id, channels]);
}
