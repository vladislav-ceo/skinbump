import type { Actor, AdminPlayer, AdminSnapshot, BonusWager, Brand, Deposit, FtdDelivery, InventoryItem, Item, Ledger, Player, PublicRound, RestrictionRecord, Round, Snapshot, WagerProgress } from '../model';
import { brand, db, Rejected } from './db';
import { isSubField } from '../tracking';
import { demoEnabled } from './session';

export async function readState(me: Actor | null): Promise<Snapshot> {
  const id = brand();
  const [theme, catalog, recent] = await Promise.all([
    db.query<Brand>('SELECT id, label, game FROM brands WHERE id = $1', [id]),
    db.query<Item>('SELECT id, label, kind, tier, price, active, art_index FROM items WHERE brand_id = $1 AND active ORDER BY price, id', [id]),
    db.query<PublicRound>(`SELECT jsonb_build_object('id', i.id, 'label', r.target_label, 'kind', i.kind,
      'tier', r.target_tier, 'price', r.target_price, 'active', i.active, 'art_index', i.art_index) AS item,
      r.chance_bp AS chance, r.won FROM rounds r JOIN items i ON (r.brand_id, r.target_id) = (i.brand_id, i.id)
      WHERE r.brand_id = $1 ORDER BY r.created_at DESC, r.id DESC LIMIT 8`, [id]),
  ]);
  if (!theme.rows[0]) throw new Rejected('Бренд не настроен.', 404);
  const base = { brand: theme.rows[0], demo: demoEnabled(), me, catalog: catalog.rows, recentRounds: recent.rows };
  if (me?.role !== 'player') return { ...base, player: null };
  const player = await readPlayer(me.id);
  await db.query(`UPDATE users SET last_seen_at = now()
    WHERE brand_id = $1 AND id = $2 AND last_seen_at < now() - interval '5 minutes'`, [id, me.id]);
  return { ...base, player };
}

async function readPlayer(userId: string): Promise<Player> {
  const params = [brand(), userId];
  const [wallet, inventory, ledger, rounds, deposits, wagers, progress] = await Promise.all([
    db.query<{ balance: number; bonus_balance: number }>('SELECT balance, bonus_balance FROM wallets WHERE brand_id = $1 AND user_id = $2', params),
    db.query<InventoryItem>(`SELECT i.id AS "inventoryId", p.id, p.label, p.kind, p.tier, p.price, p.active, p.art_index
      FROM inventory i JOIN items p ON (i.brand_id, i.item_id) = (p.brand_id, p.id)
      WHERE i.brand_id = $1 AND i.user_id = $2 AND i.state = 'owned' ORDER BY p.price, i.acquired_at`, params),
    db.query<Ledger>('SELECT * FROM coins_ledger WHERE brand_id = $1 AND user_id = $2 ORDER BY created_at DESC, id LIMIT 100', params),
    db.query<Round>('SELECT * FROM rounds WHERE brand_id = $1 AND user_id = $2 ORDER BY created_at DESC, id LIMIT 100', params),
    db.query<Deposit>(`SELECT id, country, currency, amount_minor, coins, method, method_id, method_name, state, is_first, created_at
      FROM deposits WHERE brand_id = $1 AND user_id = $2 ORDER BY created_at DESC, id LIMIT 100`, params),
    db.query<BonusWager>(`SELECT id, bonus_coins, multiplier_hundredths, required_coins::float8, played_coins::float8, created_at
      FROM bonus_wagers WHERE brand_id = $1 AND user_id = $2
      ORDER BY (played_coins < required_coins) DESC, created_at DESC, id LIMIT 100`, params),
    db.query<WagerProgress>(`SELECT COALESCE(sum(required_coins), 0)::float8 AS required,
      COALESCE(sum(LEAST(played_coins, required_coins)), 0)::float8 AS played
      FROM bonus_wagers WHERE brand_id = $1 AND user_id = $2`, params),
  ]);
  return { balance: wallet.rows[0]?.balance ?? 0, bonusBalance: wallet.rows[0]?.bonus_balance ?? 0,
    inventory: inventory.rows, ledger: ledger.rows, rounds: rounds.rows, deposits: deposits.rows,
    wagers: wagers.rows, wagerProgress: progress.rows[0] };
}

export async function readAdminPlayer(userId: string): Promise<AdminPlayer> {
  const { rows: [account] } = await db.query<AdminPlayer['account']>(`SELECT id, name, role, banned_at, withdrawal_blocked_at, attribution, created_at, last_seen_at
    FROM users WHERE brand_id = $1 AND id = $2 AND role = 'player'`, [brand(), userId]);
  if (!account) throw new Rejected('Игрок не найден.', 404);
  const [player, { rows }] = await Promise.all([readPlayer(userId), db.query<RestrictionRecord & { action: string }>(`SELECT a.action, a.reason, operator.name AS actor
    FROM audit_log a JOIN users operator ON (a.brand_id, a.actor_id) = (operator.brand_id, operator.id)
    JOIN users player ON (a.brand_id, a.target_id) = (player.brand_id, player.id)
    WHERE a.brand_id = $1 AND a.target_id = $2 AND (
      (a.action = 'ban' AND a.created_at = player.banned_at)
      OR (a.action = 'withdrawal_block' AND a.created_at = player.withdrawal_blocked_at))`, [brand(), userId])]);
  const ban = rows.find(entry => entry.action === 'ban');
  const withdrawal = rows.find(entry => entry.action === 'withdrawal_block');
  return { account, ...player, restrictions: {
    ban: ban ? { reason: ban.reason, actor: ban.actor } : null,
    withdrawal: withdrawal ? { reason: withdrawal.reason, actor: withdrawal.actor } : null,
  } };
}

export async function readRound(id: string, actor: Actor) {
  const { rows: [round] } = await db.query<Round & { name: string }>(`SELECT r.*, u.name FROM rounds r
    JOIN users u ON (r.brand_id, r.user_id) = (u.brand_id, u.id)
    WHERE r.brand_id = $1 AND r.id = $2 AND ($3 OR r.user_id = $4)`, [brand(), id, actor.role === 'admin', actor.id]);
  if (!round) throw new Rejected('Раунд не найден.', 404);
  return round;
}

export async function readFtdDelivery(depositId: string): Promise<FtdDelivery> {
  const id = brand();
  const { rows: [deposit] } = await db.query<{ event_id: string | null }>(`SELECT e.id AS event_id
    FROM deposits d LEFT JOIN analytics_events e ON e.brand_id = d.brand_id
      AND e.name = 'first_deposit' AND e.payload ->> 'deposit_id' = d.id::text
    WHERE d.brand_id = $1 AND d.id = $2`, [id, depositId]);
  if (!deposit) throw new Rejected('Пополнение не найдено.', 404);
  if (!deposit.event_id) return { eventId: null, deliveries: [] };
  const { rows } = await db.query<FtdDelivery['deliveries'][number]>(`SELECT destination, status, attempts, last_attempt_at, sent_at, last_error
    FROM event_deliveries WHERE brand_id = $1 AND event_id = $2 ORDER BY destination`, [id, deposit.event_id]);
  return { eventId: deposit.event_id, deliveries: rows };
}

export async function readAdmin(days: number, query: string, dimension: string): Promise<AdminSnapshot> {
  const id = brand();
  const period = `(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - make_interval(days => $2::int - 1)`;
  const [stats, trend, users, ledger, deposits, rounds, audit, catalog, deliveries, sources, subFields] = await Promise.all([
    db.query<AdminSnapshot['counts']>(`SELECT
      (SELECT count(*)::int FROM users WHERE brand_id = $1 AND role = 'player') AS users,
      (SELECT count(*)::int FROM users WHERE brand_id = $1 AND role = 'player'
        AND last_seen_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')) AS today,
      count(*) FILTER (WHERE state = 'succeeded')::int AS deposits,
      count(*) FILTER (WHERE is_first)::int AS ftd,
      COALESCE(sum(coins) FILTER (WHERE state = 'succeeded'), 0)::float8 AS volume,
      (SELECT count(*)::int FROM rounds WHERE brand_id = $1 AND created_at >= ${period}) AS games
      FROM deposits WHERE brand_id = $1 AND COALESCE(reviewed_at, created_at) >= ${period}`, [id, days]),
    db.query<AdminSnapshot['trend'][number]>(`WITH days AS (
      SELECT generate_series((now() AT TIME ZONE 'UTC')::date - ($2::int - 1), (now() AT TIME ZONE 'UTC')::date, '1 day')::date AS day
    ) SELECT days.day::text, COALESCE(sum(d.coins), 0)::float8 AS volume, count(d.id)::int AS deposits
      FROM days LEFT JOIN deposits d ON d.brand_id = $1 AND d.state = 'succeeded' AND COALESCE(d.reviewed_at, d.created_at) >= ${period}
      AND (COALESCE(d.reviewed_at, d.created_at) AT TIME ZONE 'UTC')::date = days.day GROUP BY days.day ORDER BY days.day`, [id, days]),
    db.query<AdminSnapshot['users'][number]>(`SELECT u.id, u.name, u.role, u.banned_at, u.withdrawal_blocked_at,
      u.created_at, w.balance, u.attribution ->> 'utm_source' AS source
      FROM users u JOIN wallets w ON (u.brand_id, u.id) = (w.brand_id, w.user_id)
      WHERE u.brand_id = $1 AND u.role = 'player' AND ($2 = '' OR strpos(lower(u.name), $2) > 0 OR strpos(u.id::text, $2) > 0)
      ORDER BY u.created_at DESC LIMIT 100`, [id, query]),
    db.query<AdminSnapshot['ledger'][number]>(`SELECT l.*, u.name FROM coins_ledger l JOIN users u ON (l.brand_id, l.user_id) = (u.brand_id, u.id)
      WHERE l.brand_id = $1 AND l.created_at >= ${period}
        AND ($3 = '' OR strpos(lower(u.name), $3) > 0 OR strpos(u.id::text, $3) > 0 OR strpos(l.id::text, $3) > 0)
      ORDER BY l.created_at DESC, l.id LIMIT 100`, [id, days, query]),
    db.query<AdminSnapshot['deposits'][number]>(`SELECT d.*, u.name FROM deposits d JOIN users u ON (d.brand_id, d.user_id) = (u.brand_id, u.id)
      WHERE d.brand_id = $1 AND (d.state = 'pending' OR COALESCE(d.reviewed_at, d.created_at) >= ${period})
        AND ($3 = '' OR strpos(lower(u.name), $3) > 0 OR strpos(u.id::text, $3) > 0 OR strpos(d.id::text, $3) > 0)
      ORDER BY (d.state = 'pending') DESC, d.created_at DESC, d.id LIMIT 100`, [id, days, query]),
    db.query<AdminSnapshot['rounds'][number]>(`SELECT r.*, u.name FROM rounds r JOIN users u ON (r.brand_id, r.user_id) = (u.brand_id, u.id)
      WHERE r.brand_id = $1 AND r.created_at >= ${period}
        AND ($3 = '' OR strpos(lower(u.name), $3) > 0 OR strpos(u.id::text, $3) > 0 OR strpos(r.id::text, $3) > 0)
      ORDER BY r.created_at DESC, r.id LIMIT 100`, [id, days, query]),
    db.query<AdminSnapshot['audit'][number]>(`SELECT a.id, a.action, a.reason, a.created_at, actor.name AS actor, target.name AS target
      FROM audit_log a JOIN users actor ON (a.brand_id, a.actor_id) = (actor.brand_id, actor.id)
      LEFT JOIN users target ON (a.brand_id, a.target_id) = (target.brand_id, target.id)
      WHERE a.brand_id = $1 AND a.created_at >= ${period} ORDER BY a.created_at DESC, a.id LIMIT 100`, [id, days]),
    db.query<Item>('SELECT id, label, kind, tier, price, active, art_index FROM items WHERE brand_id = $1 ORDER BY active DESC, price, id', [id]),
    db.query<AdminSnapshot['deliveries'][number]>(`SELECT destination, status, count(*)::int AS total
      FROM event_deliveries WHERE brand_id = $1 GROUP BY destination, status ORDER BY destination, status`, [id]),
    db.query<AdminSnapshot['sources'][number]>(`SELECT COALESCE(
        CASE WHEN $3::text = 'country' THEN payload ->> 'country' ELSE payload -> 'attribution' ->> $3::text END,
        CASE WHEN $3::text = 'utm_source' THEN 'Прямой' ELSE 'Без метки' END) AS source,
      count(*) FILTER (WHERE name = 'register')::int AS registrations, count(*) FILTER (WHERE name = 'first_deposit')::int AS ftd
      FROM analytics_events WHERE brand_id = $1 AND created_at >= ${period} AND name IN ('register', 'first_deposit')
        AND ($3::text <> 'country' OR name = 'first_deposit')
      GROUP BY 1 ORDER BY ftd DESC, registrations DESC, source LIMIT 100`, [id, days, dimension]),
    db.query<{ field: string }>(`SELECT DISTINCT field FROM analytics_events
      CROSS JOIN LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(payload -> 'attribution') = 'object'
        THEN payload -> 'attribution' ELSE '{}'::jsonb END) AS params(field)
      WHERE brand_id = $1 AND created_at >= ${period} AND name IN ('register', 'first_deposit')
        AND field LIKE 'sub%' ORDER BY field LIMIT 100`, [id, days]),
  ]);
  return { counts: stats.rows[0], trend: trend.rows, users: users.rows, ledger: ledger.rows, deposits: deposits.rows,
    rounds: rounds.rows, audit: audit.rows, catalog: catalog.rows, deliveries: deliveries.rows, sources: sources.rows,
    subFields: subFields.rows.map(row => row.field).filter(isSubField) };
}
