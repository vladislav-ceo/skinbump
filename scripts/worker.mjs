import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import pg from 'pg';
import { connectionConfig } from './connection.mjs';
import { loadDestinations } from './delivery-adapters.mjs';

const destinations = loadDestinations();
if (destinations.length === 0) {
  console.log('Sandbox delivery is disabled. Events are retained in PostgreSQL.');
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
      ORDER BY available_at LIMIT 10 FOR UPDATE SKIP LOCKED
    ), claimed AS (
      UPDATE event_deliveries d SET claim_id = $2, available_at = now() + interval '60 seconds'
      FROM ready WHERE (d.brand_id, d.event_id) = (ready.brand_id, ready.event_id) AND d.destination = $1
      RETURNING d.brand_id, d.event_id, d.attempts
    )
    SELECT e.*, claimed.attempts FROM claimed JOIN analytics_events e
      ON (e.brand_id, e.id) = (claimed.brand_id, claimed.event_id)`, [config.name, claimId]);

  await Promise.all(rows.map(async row => {
    let error = null;
    try {
      error = await config.send(row);
    } catch {
      error = 'Не удалось доставить событие';
    }
    const attempts = row.attempts + 1;
    const delay = Math.min(60 * 2 ** (attempts - 1), 3600);
    await pool.query(`UPDATE event_deliveries SET attempts = $5, status = $6, last_error = $7, last_attempt_at = now(),
      available_at = now() + make_interval(secs => $8), claim_id = NULL,
      sent_at = CASE WHEN $6 = 'sent' THEN now() END
      WHERE brand_id = $1 AND event_id = $2 AND destination = $3 AND claim_id = $4`,
    [row.brand_id, row.id, config.name, claimId, attempts, error ? (attempts >= 7 ? 'failed' : 'retry') : 'sent', error, delay]);
  }));
  return rows.length;
}

try {
  do {
    const counts = await Promise.all(destinations.map(sendBatch));
    if (process.argv.includes('--once') || stopping) break;
    if (counts.every(count => count === 0)) await setTimeout(2000);
  } while (!stopping);
} finally {
  await pool.end();
}
