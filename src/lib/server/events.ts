import type { PoolClient } from 'pg';
import { brand } from './db';

export async function recordEvent(client: PoolClient, userId: string, name: string, properties: Record<string, unknown> = {}) {
  const { rows: [event] } = await client.query<{ id: string; tracker_click: string | null }>(`INSERT INTO analytics_events (brand_id, user_id, name, payload)
    SELECT brand_id, id, $3, $4::jsonb || jsonb_build_object('attribution', attribution, 'user_id', id)
    FROM users WHERE brand_id = $1 AND id = $2 RETURNING id, payload -> 'attribution' ->> 'subid' AS tracker_click`, [brand(), userId, name, properties]);
  const channels = name === 'first_deposit' || name === 'register' ? ['ads', 'analytics'] : ['analytics'];
  if (name === 'first_deposit' && event.tracker_click) channels.push('keitaro');
  await client.query(`INSERT INTO event_deliveries (brand_id, event_id, destination)
    SELECT $1, $2, unnest($3::text[])`, [brand(), event.id, channels]);
}
