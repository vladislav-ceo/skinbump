import type { PoolClient } from 'pg';
import type { NotificationBroadcasts, NotificationEntry, NotificationInbox, NotificationMessage } from '../notifications';
import { brand, db } from './db';

export async function notifyPlayer(client: PoolClient, userId: string, message: NotificationMessage) {
  await client.query(`INSERT INTO player_notifications (brand_id, user_id, category, tone, title, detail, href)
    VALUES ($1, $2, $3, $4, $5, $6, $7)`,
  [brand(), userId, message.category, message.tone, message.title, message.detail ?? null, message.href ?? null]);
}

export async function broadcastPlayerNotification(client: PoolClient, title: string, detail: string) {
  const { rowCount } = await client.query(`INSERT INTO player_notifications (brand_id, user_id, category, tone, title, detail)
    SELECT brand_id, id, 'system', 'info', $2, $3 FROM users WHERE brand_id = $1 AND role = 'player'`,
  [brand(), title, detail]);
  return rowCount ?? 0;
}

export async function readNotificationBroadcasts(): Promise<NotificationBroadcasts> {
  const params = [brand()];
  const [players, history] = await Promise.all([
    db.query<{ total: number }>(`SELECT count(*)::int AS total FROM users WHERE brand_id = $1 AND role = 'player'`, params),
    db.query<NotificationBroadcasts['entries'][number]>(`SELECT a.id, a.created_at, u.name AS actor,
      a.details->>'title' AS title, a.details->>'detail' AS detail, (a.details->>'recipients')::int AS recipients
      FROM audit_log a JOIN users u ON (u.brand_id, u.id) = (a.brand_id, a.actor_id)
      WHERE a.brand_id = $1 AND a.action = 'notification_broadcast' ORDER BY a.created_at DESC, a.id DESC LIMIT 30`, params),
  ]);
  return { players: players.rows[0].total, entries: history.rows };
}

export async function readNotifications(userId: string): Promise<NotificationInbox> {
  const { rows: [inbox] } = await db.query<NotificationInbox>(`SELECT
    COALESCE((SELECT jsonb_agg(recent ORDER BY recent.created_at DESC, recent.id DESC) FROM (SELECT id, category, tone, title, detail, href, created_at, read_at
      FROM player_notifications WHERE brand_id = $1 AND user_id = $2 ORDER BY created_at DESC, id DESC LIMIT 60) recent), '[]') AS entries,
    COALESCE((SELECT jsonb_agg(recent ORDER BY recent.created_at DESC, recent.id DESC) FROM (SELECT id, category, tone, title, detail, href, created_at, read_at
      FROM player_notifications WHERE brand_id = $1 AND user_id = $2 AND read_at IS NULL
      ORDER BY created_at DESC, id DESC LIMIT 60) recent), '[]') AS "unreadEntries",
    (SELECT count(*)::int FROM player_notifications WHERE brand_id = $1 AND user_id = $2 AND read_at IS NULL) AS unread,
    to_char(statement_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "asOf"`, [brand(), userId]);
  return inbox;
}

export async function readNotification(userId: string, selection: { id: NotificationEntry['id'] } | { through: string }) {
  const match = 'id' in selection ? 'id = $3::uuid' : 'created_at <= $3::timestamptz';
  await db.query(`UPDATE player_notifications SET read_at = clock_timestamp()
    WHERE brand_id = $1 AND user_id = $2 AND read_at IS NULL AND ${match}`,
  [brand(), userId, 'id' in selection ? selection.id : selection.through]);
  return readNotifications(userId);
}
