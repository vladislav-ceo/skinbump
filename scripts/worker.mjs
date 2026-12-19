import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import pg from 'pg';
import { connectionConfig } from './connection.mjs';
import { loadDestinations } from './delivery-adapters.mjs';

const destinations = loadDestinations();
if (destinations.length === 0) {
  console.log('Delivery is disabled. Events are retained in PostgreSQL.');
  process.exit(0);
}

const pool = new pg.Pool(connectionConfig());
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; });

async function sendBatch(config) {
  const claimId = randomUUID();
  const { rows } = await pool.query(`
    WITH ready AS (
      SELECT brand_id, event_id FROM event_deliveries
      WHERE destination = $1 AND status IN ('pending', 'retry') AND available_at <= now()
        AND ($3::text IS NULL OR brand_id = $3)
      ORDER BY available_at LIMIT 10 FOR UPDATE SKIP LOCKED
    ), claimed AS (
      UPDATE event_deliveries d SET claim_id = $2, available_at = now() + interval '60 seconds'
      FROM ready WHERE (d.brand_id, d.event_id) = (ready.brand_id, ready.event_id) AND d.destination = $1
      RETURNING d.brand_id, d.event_id, d.attempts
    )
    SELECT e.brand_id, e.id, e.name, e.user_id, e.created_at, claimed.attempts,
      CASE WHEN refund.id IS NULL THEN e.payload ELSE e.payload || jsonb_build_object(
        'amount_minor', refund.amount_minor, 'currency', refund.currency, 'country', refund.country
      ) END AS payload
    FROM claimed JOIN analytics_events e ON (e.brand_id, e.id) = (claimed.brand_id, claimed.event_id)
    LEFT JOIN deposits refund ON $1 = 'control_center' AND e.name = 'deposit_refunded'
      AND refund.brand_id = e.brand_id AND refund.id::text = e.payload->>'deposit_id'`, [config.name, claimId, config.brand ?? null]);

  await Promise.all(rows.map(async row => {
    let error = null;
    try {
      error = await config.send(row);
    } catch {
      error = 'Не удалось доставить событие';
    }
    const attempts = row.attempts + 1;
    const delay = Math.min(60 * 2 ** (attempts - 1), 3600);
    const centerUnavailable = config.name === 'control_center' && error !== null
      && (error === 'Не удалось доставить событие' || /^HTTP (429|5\d{2})$/.test(error));
    await pool.query(`UPDATE event_deliveries SET attempts = $5, status = $6, last_error = $7, last_attempt_at = now(),
      available_at = now() + make_interval(secs => $8), claim_id = NULL,
      sent_at = CASE WHEN $6 = 'sent' THEN now() END
      WHERE brand_id = $1 AND event_id = $2 AND destination = $3 AND claim_id = $4`,
    [row.brand_id, row.id, config.name, claimId, attempts, error ? (attempts >= 7 && !centerUnavailable ? 'failed' : 'retry') : 'sent', error, delay]);
  }));
  return rows.length;
}

try {
  const control = destinations.find(destination => destination.name === 'control_center');
  if (control) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(953924119)');
      const { rowCount } = await client.query('SELECT 1 FROM control_center_sources WHERE brand_id = $1', [control.brand]);
      if (!rowCount) {
        await client.query('LOCK TABLE analytics_events IN SHARE ROW EXCLUSIVE MODE');
        await client.query('INSERT INTO control_center_sources (brand_id) VALUES ($1)', [control.brand]);
        await client.query(`INSERT INTO event_deliveries (brand_id, event_id, destination)
          SELECT brand_id, id, 'control_center' FROM analytics_events WHERE brand_id = $1 ON CONFLICT DO NOTHING`, [control.brand]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
  do {
    const counts = await Promise.all(destinations.map(sendBatch));
    if (process.argv.includes('--once') || stopping) break;
    if (counts.every(count => count === 0)) await setTimeout(2000);
  } while (!stopping);
} finally {
  await pool.end();
}
