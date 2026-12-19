import { z } from 'zod';
import { database, RequestFailure } from './db';
import { environments, type Environment } from './access';
import { projectId } from './events';

export type Project = { id: string; name: string; game: string; offer_url: string | null; operations_url: string | null };
export type ReportFilters = { project: string | null; environment: Environment; from: string; to: string; source: string };
export type ReportRow = {
  key: string; registrations: string; first_deposits: string; payments: string; refunds: string; rounds: string;
};
export type MoneyRow = { currency: string; deposits_minor: string; refunds_minor: string; net_minor: string };
export type EventRow = {
  event_id: string; project_id: string; event_type: string; occurred_at: Date; click_id: string | null; conversion_id: string | null;
  external_click_id: string | null; transaction_id: string | null; amount_minor: string | null; currency: string | null; source: string | null;
};

const filterSchema = z.object({
  project: projectId.nullable(), environment: z.enum(environments), from: z.iso.date(), to: z.iso.date(), source: z.string().max(256),
});

export function filtersFrom(params: URLSearchParams, project?: string, environment?: Environment): ReportFilters {
  const now = new Date();
  const start = new Date(now);
  start.setUTCDate(now.getUTCDate() - 29);
  const isoDate = (value: Date) => value.toISOString().slice(0, 10);
  const result = filterSchema.safeParse({ project: project ?? (params.get('project') || null), environment: environment ?? (params.get('environment') || 'sandbox'),
    from: params.get('from') || isoDate(start), to: params.get('to') || isoDate(now), source: params.get('source')?.trim() || '' });
  if (!result.success) throw new RequestFailure('Проверьте проект, среду или даты отчёта.');
  const { from, to } = result.data;
  const daysApart = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (daysApart < 0 || daysApart > 365) throw new RequestFailure('Выберите период от 1 до 366 календарных дней.');
  return result.data;
}

const where = `environment = $1 AND occurred_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
  AND occurred_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC')
  AND ($4::text IS NULL OR project_id = $4) AND ($5 = '' OR attribution->>'utm_source' = $5)
  AND ($6::text[] IS NULL OR project_id = ANY($6))`;
const parameters = (f: ReportFilters, allowed: string[] | null) => [f.environment, f.from, f.to, f.project, f.source, allowed];

export async function projects(allowed: string[] | null = null) {
  return (await database().query<Project>(`SELECT id, name, game, offer_url, operations_url FROM projects
    WHERE ($1::text[] IS NULL OR id = ANY($1)) ORDER BY name, id`, [allowed])).rows;
}

const counters = `count(*) FILTER (WHERE event_type = 'user.registered')::text AS registrations,
  count(*) FILTER (WHERE event_type = 'deposit.first')::text AS first_deposits,
  count(*) FILTER (WHERE event_type = 'payment.completed')::text AS payments,
  count(*) FILTER (WHERE event_type = 'payment.refunded')::text AS refunds,
  count(*) FILTER (WHERE event_type = 'game.completed')::text AS rounds`;

export async function report(filters: ReportFilters, allowed: string[] | null = null) {
  type Result = { totals: Omit<ReportRow, 'key'>; projects: ReportRow[]; sources: ReportRow[]; money: MoneyRow[] };
  const { rows: [results] } = await database().query<Result>(`WITH selected AS (
      SELECT project_id, event_type, attribution, amount_minor, currency FROM project_events WHERE ${where}
    ), totals AS (SELECT ${counters} FROM selected),
    project_totals AS (SELECT project_id AS key, ${counters} FROM selected GROUP BY project_id),
    source_totals AS (SELECT COALESCE(attribution->>'utm_source', 'Без метки') AS key, ${counters}, count(*) AS event_count
      FROM selected GROUP BY 1 ORDER BY event_count DESC, key LIMIT 250),
    money_totals AS (SELECT currency,
      COALESCE(sum(amount_minor) FILTER (WHERE event_type = 'payment.completed'), 0)::text AS deposits_minor,
      COALESCE(sum(amount_minor) FILTER (WHERE event_type = 'payment.refunded'), 0)::text AS refunds_minor,
      COALESCE(sum(CASE WHEN event_type = 'payment.refunded' THEN -amount_minor ELSE amount_minor END), 0)::text AS net_minor
      FROM selected WHERE event_type IN ('payment.completed', 'payment.refunded') GROUP BY currency)
    SELECT (SELECT to_jsonb(totals) FROM totals) AS totals,
      COALESCE((SELECT jsonb_agg(project_totals ORDER BY key) FROM project_totals), '[]') AS projects,
      COALESCE((SELECT jsonb_agg(to_jsonb(source_totals) - 'event_count' ORDER BY event_count DESC, key) FROM source_totals), '[]') AS sources,
      COALESCE((SELECT jsonb_agg(money_totals ORDER BY currency) FROM money_totals), '[]') AS money`, parameters(filters, allowed));
  return { filters, ...results };
}

export async function overviewActivity(filters: ReportFilters, allowed: string[] | null) {
  const params = parameters(filters, allowed);
  const [trend, recent] = await Promise.all([
    database().query<{ day: string; registrations: number; ftd: number }>(`SELECT days.day::date::text AS day, COALESCE(activity.registrations,0) AS registrations,
      COALESCE(activity.ftd,0) AS ftd FROM generate_series($2::date::timestamp,$3::date::timestamp,interval '1 day') AS days(day)
      LEFT JOIN (SELECT (occurred_at AT TIME ZONE 'UTC')::date AS day,
        count(*) FILTER (WHERE event_type='user.registered')::int AS registrations,
        count(*) FILTER (WHERE event_type='deposit.first')::int AS ftd
        FROM project_events WHERE ${where} AND event_type IN ('user.registered','deposit.first') GROUP BY 1) activity ON days.day::date=activity.day
      ORDER BY days.day`, params),
    database().query<{ event_type: string; received_at: Date }>(`SELECT event_type, max(received_at) AS received_at
      FROM project_events WHERE ${where} AND event_type IN ('user.registered','deposit.first','payment.completed','game.completed')
      GROUP BY event_type ORDER BY max(received_at) DESC`, params),
  ]);
  return { days: trend.rows, latest: recent.rows };
}

export async function recentEvents(filters: ReportFilters, category: 'payments' | 'events', allowed: string[] | null,
  eventType: string, clickId: string, page: number) {
  const eventTypes = category === 'payments'
    ? ['payment.created', 'payment.completed', 'payment.failed', 'payment.refunded']
    : null;
  const { rows } = await database().query<EventRow>(`SELECT e.event_id, e.project_id, e.event_type, e.occurred_at, c.id AS conversion_id,
    identity.click_id, COALESCE(e.attribution->>'external_click_id', e.attribution->>'subid') AS external_click_id, e.transaction_id,
    e.amount_minor::text, e.currency, e.attribution->>'utm_source' AS source
    FROM (SELECT * FROM project_events WHERE ${where} AND ($7::text[] IS NULL OR event_type = ANY($7)) AND ($8 = '' OR event_type = $8)) e
    LEFT JOIN project_clicks t ON t.project_id = e.project_id AND t.environment = e.environment
      AND e.event_type IN ('traffic.clicked', 'traffic.linked') AND t.click_id = COALESCE(e.touch_id, e.click_id)
    LEFT JOIN project_click_identities i ON (i.project_id, i.environment, i.user_id) = (e.project_id, e.environment, COALESCE(e.user_id, t.user_id))
    LEFT JOIN project_conversions c ON (c.project_id, c.environment, c.event_id) = (e.project_id, e.environment, e.event_id)
    CROSS JOIN LATERAL (SELECT COALESCE(i.click_id, e.first_touch->>'click_id', t.visitor_click_id, e.click_id, e.user_id) AS click_id) identity
    WHERE ($9 = '' OR identity.click_id = $9)
    ORDER BY e.received_at DESC, e.project_id, e.event_id DESC LIMIT 51 OFFSET $10`,
  [...parameters(filters, allowed), eventTypes, eventType, clickId, (page - 1) * 50]);
  return { events: rows.slice(0, 50), next: rows.length > 50 };
}

export type ClickEntry = { click_id: string; touch_id: string; project_id: string; user_id: string | null; landed_at: Date; landing_path: string;
  attribution: Record<string, string> };

export async function clickPage(filters: ReportFilters, allowed: string[] | null, user: string, page: number) {
  const { rows } = await database().query<ClickEntry>(`SELECT COALESCE(i.click_id, t.visitor_click_id, t.click_id) AS click_id,
    t.click_id AS touch_id, t.project_id, t.user_id, t.landed_at, t.landing_path, t.attribution
    FROM (SELECT * FROM project_clicks WHERE environment = $1 AND landed_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
      AND landed_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC')
      AND ($4::text IS NULL OR project_id = $4) AND ($5 = '' OR attribution->>'utm_source' = $5)
      AND ($6::text[] IS NULL OR project_id = ANY($6)) AND ($7 = '' OR user_id = $7)
    ORDER BY landed_at DESC, project_id, click_id DESC LIMIT 51 OFFSET $8) t
    LEFT JOIN project_click_identities i USING (project_id, environment, user_id)
    ORDER BY t.landed_at DESC, t.project_id, t.click_id DESC`,
  [...parameters(filters, allowed), user, (page - 1) * 50]);
  return { entries: rows.slice(0, 50), next: rows.length > 50 };
}
