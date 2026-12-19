import { z } from 'zod';
import { brand, db, Rejected } from './db';

const input = z.object({ from: z.iso.date(), to: z.iso.date(), environment: z.enum(['sandbox', 'production']) });

export async function readProductFinance(params: URLSearchParams) {
  const { from, to, environment } = input.parse(Object.fromEntries(params));
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (days < 0 || days > 30) throw new Rejected('Сверка доступна за период от 1 до 31 дня.');
  if (environment !== (process.env.CONTROL_CENTER_ENVIRONMENT || 'sandbox')) throw new Rejected('Среда проекта не совпадает со средой запроса.', 409);
  const { rows } = await db.query(`WITH payments AS (
    SELECT d.brand_id, d.id, d.user_id, d.currency, d.amount_minor, COALESCE(d.reviewed_at, d.created_at) AS occurred_at,
      'deposit' AS kind, 'deposit_succeeded' AS event_name, d.is_first AS first
    FROM deposits d WHERE d.brand_id = $1 AND d.state IN ('succeeded','refunded')
      AND COALESCE(d.reviewed_at, d.created_at) >= ($2::date::timestamp AT TIME ZONE 'UTC')
      AND COALESCE(d.reviewed_at, d.created_at) < (($3::date + 1)::timestamp AT TIME ZONE 'UTC')
    UNION ALL
    SELECT d.brand_id, d.id, d.user_id, d.currency, d.amount_minor, d.refunded_at, 'refund', 'deposit_refunded', false
    FROM deposits d WHERE d.brand_id = $1 AND d.state = 'refunded'
      AND d.refunded_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
      AND d.refunded_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC')
  )
  SELECT p.id::text AS payment_id, p.kind, p.currency, p.amount_minor::text, abs(l.amount)::text AS coins,
    p.occurred_at, p.first, delivery.status AS delivery
  FROM payments p LEFT JOIN coins_ledger l ON (l.brand_id, l.kind, l.reference_id, l.user_id) = (p.brand_id, p.kind, p.id, p.user_id)
  LEFT JOIN LATERAL (
    SELECT d.status FROM analytics_events e JOIN event_deliveries d ON (d.brand_id, d.event_id) = (e.brand_id, e.id)
    WHERE e.brand_id = p.brand_id AND e.name IN ('deposit_succeeded','deposit_refunded')
      AND e.name = p.event_name AND e.payload->>'deposit_id' = p.id::text AND d.destination = 'control_center'
    ORDER BY e.created_at DESC, e.id LIMIT 1
  ) delivery ON true
  ORDER BY p.occurred_at, p.id, p.kind LIMIT 5001`, [brand(), from, to]);
  if (rows.length > 5000) throw new Rejected('В интервале больше 5 000 операций. Сократите период сверки.', 422);
  return { environment, from, to, entries: rows };
}
