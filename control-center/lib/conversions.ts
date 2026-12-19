import type { PoolClient } from 'pg';
import type { Environment } from './access';
import { database, RequestFailure, transaction } from './db';
import type { ReportFilters } from './reports';

export const conversionCodes = ['reg', 'ftd', 'rd', 'refund'] as const;
export type ConversionCode = typeof conversionCodes[number];
export const attributionModels = ['last_non_direct', 'first_touch'] as const;
type Model = typeof attributionModels[number];
export type ConversionRule = { project_id: string; environment: Environment; code: ConversionCode; version: number; attribution_model: Model; enabled: boolean };

export async function deriveConversion(client: PoolClient, project: string, environment: Environment, eventId: string) {
  await client.query(`WITH candidate AS (
      SELECT e.*, i.click_id AS player_click_id, r.code, r.version, r.enabled, r.attribution_model FROM project_events e
      LEFT JOIN project_click_identities i USING (project_id, environment, user_id)
      JOIN LATERAL (SELECT code, version, enabled, attribution_model FROM conversion_rules r
        WHERE (r.project_id, r.environment, r.event_type) = (e.project_id, e.environment, e.event_type)
        ORDER BY version DESC LIMIT 1) r ON true
      WHERE e.project_id = $1 AND e.environment = $2 AND e.event_id = $3
    ), created AS (
      INSERT INTO project_conversions (project_id, environment, code, rule_version, event_id, fact_key, occurred_at, click_id, attribution,
        transaction_id, amount_minor, currency)
      SELECT project_id, environment, code, version, event_id, COALESCE(CASE WHEN code IN ('reg','ftd') THEN user_id ELSE transaction_id END, event_id),
        occurred_at, COALESCE(player_click_id, first_touch->>'click_id', click_id, user_id),
        CASE WHEN attribution_model = 'first_touch' AND first_touch IS NOT NULL THEN first_touch->'attribution' ELSE attribution END,
        transaction_id, amount_minor, currency FROM candidate WHERE enabled ON CONFLICT DO NOTHING
      RETURNING id, project_id, environment, code, attribution
    )
    INSERT INTO postback_deliveries (route_id, conversion_id) SELECT r.id, c.id FROM created c
      JOIN postback_routes r ON (r.project_id, r.environment, r.conversion_code) = (c.project_id, c.environment, c.code)
      WHERE r.enabled AND (r.source = '' OR r.source = c.attribution->>'utm_source') ON CONFLICT DO NOTHING`, [project, environment, eventId]);
}

export async function currentRules() {
  return (await database().query<ConversionRule>(`SELECT DISTINCT ON (project_id, environment, code) project_id, environment, code, version,
    attribution_model, enabled FROM conversion_rules ORDER BY project_id, environment, code, version DESC`)).rows;
}

export async function updateRule(rule: Omit<ConversionRule, 'version'>) {
  return transaction(async client => {
    const project = await client.query('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [rule.project_id]);
    if (!project.rowCount) throw new RequestFailure('Проект не найден.', 404);
    const { rows: [last] } = await client.query<ConversionRule & { event_type: string }>(`SELECT * FROM conversion_rules
      WHERE project_id=$1 AND environment=$2 AND code=$3 ORDER BY version DESC LIMIT 1`, [rule.project_id, rule.environment, rule.code]);
    if (last.enabled === rule.enabled && last.attribution_model === rule.attribution_model) return last.version;
    const version = last.version + 1;
    await client.query(`INSERT INTO conversion_rules (project_id, environment, code, version, event_type, attribution_model, enabled)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`, [rule.project_id, rule.environment, rule.code, version, last.event_type, rule.attribution_model, rule.enabled]);
    await client.query("INSERT INTO control_audit (project_id, action, details) VALUES ($1, 'conversion.rule', $2)", [rule.project_id, { ...rule, version }]);
    return version;
  });
}

export type Conversion = { id: string; project_id: string; code: ConversionCode; rule_version: number; event_id: string; occurred_at: Date;
  click_id: string | null; external_click_id: string | null; source: string | null; transaction_id: string | null; amount_minor: string | null; currency: string | null };

export async function conversionPage(filters: ReportFilters, projects: string[] | null, page: number, code = '', clickId = '') {
  const { rows } = await database().query<Conversion>(`SELECT c.id, c.project_id, c.code, c.rule_version, c.event_id, c.occurred_at,
    COALESCE(i.click_id, c.click_id, e.user_id) AS click_id,
    COALESCE(c.attribution->>'external_click_id', c.attribution->>'subid') AS external_click_id, c.attribution->>'utm_source' AS source,
    c.transaction_id, c.amount_minor::text, c.currency FROM (
    SELECT * FROM project_conversions WHERE environment = $1 AND occurred_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
      AND occurred_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC')
      AND ($4::text IS NULL OR project_id = $4) AND ($5 = '' OR attribution->>'utm_source' = $5)
      AND ($6::text[] IS NULL OR project_id = ANY($6)) AND ($7 = '' OR code = $7)
    ) c JOIN project_events e USING (project_id, environment, event_id)
    LEFT JOIN project_click_identities i ON (i.project_id, i.environment, i.user_id) = (c.project_id, c.environment, e.user_id)
    WHERE ($8 = '' OR COALESCE(i.click_id, c.click_id, e.user_id) = $8)
    ORDER BY c.occurred_at DESC, c.project_id, c.id DESC LIMIT 51 OFFSET $9`,
    [filters.environment, filters.from, filters.to, filters.project, filters.source, projects, code, clickId, (page - 1) * 50]);
  return { entries: rows.slice(0, 50), next: rows.length > 50 };
}
