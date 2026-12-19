import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import pg from 'pg';
import { postbackTargets } from '../lib/postback-targets.mjs';

const targets = postbackTargets();
const aliases = Object.keys(targets);
if (!aliases.length) { console.log('Postback destinations are not configured.'); process.exit(0); }
if (!process.env.CONTROL_DATABASE_URL) throw new Error('CONTROL_DATABASE_URL is required.');
const db = new pg.Pool({ connectionString: process.env.CONTROL_DATABASE_URL, max: 4 });
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; });

async function send(row) {
  const target = targets[row.target];
  const url = new URL(target.url);
  const clickId = row.click_id;
  const external = row.attribution.external_click_id ?? row.attribution.subid;
  const data = { id: row.conversion_id, event_id: row.event_id, project_id: row.project_id, environment: row.environment,
    code: row.code, rule_version: row.rule_version, occurred_at: row.occurred_at, click_id: clickId,
    external_click_id: external, source: row.attribution.utm_source,
    ...(row.include_amount && row.amount_minor !== null && { amount_minor: row.amount_minor, currency: row.currency }) };
  const headers = { 'Idempotency-Key': row.delivery_id };
  let body;
  if (target.type === 's2s') {
    const click = row.attribution.subid ?? external ?? clickId;
    const status = target.statuses[row.code];
    if (!click || !status) return { error: 'Нет подходящего Click ID или статуса', permanent: true };
    url.searchParams.set(target.clickParam, click);
    url.searchParams.set(target.statusParam, status);
    url.searchParams.set(target.idParam, row.conversion_id);
    if (row.include_amount && row.amount_minor !== null) {
      url.searchParams.set('amount_minor', row.amount_minor);
      url.searchParams.set('currency', row.currency);
    }
  } else {
    body = JSON.stringify(data);
    headers['Content-Type'] = 'application/json';
    headers['X-Event-Signature'] = `sha256=${createHmac('sha256', target.secret).update(body).digest('hex')}`;
  }
  try {
    const response = await fetch(url, { method: body ? 'POST' : 'GET', headers, body, redirect: 'manual', signal: AbortSignal.timeout(5000) });
    await response.body?.cancel();
    return { status: response.status, error: response.ok ? null : `HTTP ${response.status}`,
      permanent: !response.ok && response.status < 500 && ![408, 425, 429].includes(response.status) };
  } catch {
    return { error: 'Сеть или время ожидания', permanent: false };
  }
}

async function batch() {
  const claim = randomUUID();
  const { rows } = await db.query(`WITH ready AS (
      SELECT d.id FROM postback_deliveries d JOIN postback_routes r ON r.id = d.route_id
      JOIN unnest($1::text[], $3::text[]) AS configured(target, environment)
        ON (configured.target, configured.environment) = (r.target, r.environment)
      WHERE d.status IN ('pending', 'retry') AND d.available_at <= now() AND r.enabled
      ORDER BY d.available_at, d.id LIMIT 16 FOR UPDATE OF d SKIP LOCKED
    ), claimed AS (
      UPDATE postback_deliveries d SET claim_id = $2, available_at = now() + interval '60 seconds' FROM ready
      WHERE d.id = ready.id RETURNING d.id, d.route_id, d.conversion_id, d.attempts_cycle
    )
    SELECT c.*, a.id AS delivery_id, a.attempts_cycle, a.conversion_id, r.target, r.include_amount
      FROM claimed a JOIN project_conversions c ON c.id = a.conversion_id JOIN postback_routes r ON r.id = a.route_id`,
  [aliases, claim, aliases.map(alias => targets[alias].environment)]);
  await Promise.all(rows.map(async row => {
    const result = await send(row);
    const cycle = row.attempts_cycle + 1;
    const status = result.error ? (result.permanent || cycle >= 8 ? 'failed' : 'retry') : 'sent';
    const delay = Math.min(30 * 2 ** (cycle - 1), 3600);
    await db.query(`WITH changed AS (
      UPDATE postback_deliveries SET status = $3, attempts = attempts + 1, attempts_cycle = $4, last_error = $5,
        available_at = now() + make_interval(secs => $6), claim_id = NULL WHERE id = $1 AND claim_id = $2 RETURNING id, attempts
    ) INSERT INTO postback_attempts (delivery_id, sequence, http_status, error)
      SELECT id, attempts, $7, $5 FROM changed`, [row.delivery_id, claim, status, cycle, result.error ?? null, delay, result.status ?? null]);
  }));
  return rows.length;
}

try {
  do {
    const count = await batch();
    if (process.argv.includes('--once') || stopping) break;
    if (!count) await setTimeout(1500);
  } while (!stopping);
} finally { await db.end(); }
