import Link from 'next/link';
import { conversionPage, currentRules, type ConversionCode } from '../lib/conversions';
import { database } from '../lib/db';
import { clickPage, type Project, type ReportFilters } from '../lib/reports';
import { postbackTargets } from '../lib/postback-targets.mjs';
import { PostbackAction, PostbackForm, RuleForm } from './marketing-forms';
import { Panel, Table, Pager, pageNumber } from './report-table';

const time = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });
export const conversionLabels: Record<ConversionCode, string> = { reg: 'REG', ftd: 'FTD', rd: 'RD', refund: 'Возврат' };
const deliveryLabels: Record<string, string> = { pending: 'В очереди', retry: 'Ожидает повтора', failed: 'Ошибка', sent: 'Отправлено' };

type ReportArgs = { filters: ReportFilters; names: Record<string, string>; allowed: string[] | null; query: URLSearchParams };

export async function TouchHistory({ filters, names, allowed, query }: ReportArgs) {
  const page = pageNumber(query);
  const { entries, next } = await clickPage(filters, allowed, (query.get('user') ?? '').trim().slice(0, 128), page);
  return <Panel title="История касаний">
    {entries.length ? <Table headings={['Время UTC', 'Проект', 'Click ID', 'ID касания', 'Click ID трекера', 'Источник / кампания', 'Путь входа', 'Игрок']}>
      {entries.map(row => <tr key={`${row.project_id}:${row.touch_id}`}>
        <td>{time.format(row.landed_at)}</td><td>{names[row.project_id]}</td><td><code>{row.click_id}</code></td><td><code>{row.touch_id}</code></td>
        <td>{row.attribution.external_click_id ?? row.attribution.subid ?? '—'}</td>
        <td>{row.attribution.utm_source ?? 'Прямой'}{row.attribution.utm_campaign && <small>{row.attribution.utm_campaign}</small>}</td>
        <td>{row.landing_path}</td><td>{row.user_id ? <Link href={`/traffic?${new URLSearchParams({ ...Object.fromEntries(query),
          project: row.project_id, user: row.user_id, page: '1' })}`}>{row.user_id}</Link> : 'Гость'}</td>
      </tr>)}</Table> : <p className="empty">За выбранный период касаний нет.</p>}
    <Pager path="/traffic" query={query} page={page} next={next} />
  </Panel>;
}

export async function ConversionHistory({ filters, names, allowed, query }: ReportArgs) {
  const page = pageNumber(query);
  const { entries, next } = await conversionPage(filters, allowed, page, (query.get('code') ?? '').slice(0, 10),
    (query.get('click_id') ?? '').trim().slice(0, 256));
  return <Panel title="Конверсии">
    {entries.length ? <Table headings={['Тип', 'Проект', 'Click ID', 'Click ID трекера', 'Источник', 'Операция (Conversion ID)', 'Мин. ед.', 'Время UTC']}>
      {entries.map(row => <tr key={row.id}>
        <th scope="row">{conversionLabels[row.code]} <small>Правило v{row.rule_version}</small></th><td>{names[row.project_id]}</td>
        <td>{row.click_id ? <Link href={`/events?${new URLSearchParams({ project: row.project_id, environment: filters.environment,
          from: filters.from, to: filters.to, click_id: row.click_id })}`}>{row.click_id}</Link> : '—'}</td>
        <td>{row.external_click_id ?? '—'}</td><td>{row.source ?? '—'}</td>
        <td>{row.id}</td><td>{row.amount_minor === null ? '—' : `${row.amount_minor} ${row.currency}`}</td>
        <td>{time.format(row.occurred_at)}</td>
      </tr>)}</Table> : <p className="empty">За выбранный период конверсий нет.</p>}
    <Pager path="/conversions" query={query} page={page} next={next} />
  </Panel>;
}

export async function ConversionRules({ projects }: { projects: Project[] }) {
  const rules = await currentRules();
  const names = Object.fromEntries(projects.map(project => [project.id, project.name]));
  return <div className="workspace"><RuleForm projects={projects} /><Panel title="Действующие правила">
    <Table headings={['Проект', 'Среда', 'Тип', 'Модель', 'Версия', 'Статус']}>
      {rules.map(row => <tr key={`${row.project_id}:${row.environment}:${row.code}`}>
        <th scope="row">{names[row.project_id]}</th><td>{row.environment}</td><td>{conversionLabels[row.code]}</td>
        <td>{row.attribution_model === 'first_touch' ? 'Первое касание' : 'Последнее непрямое касание'}</td><td>{row.version}</td>
        <td>{row.enabled ? 'Активно' : 'Отключено'}</td>
      </tr>)}
    </Table>
  </Panel></div>;
}

type RouteEntry = { id: string; project_id: string; environment: string; name: string; target: string; conversion_code: ConversionCode; source: string; enabled: boolean };
type DeliveryEntry = { id: string; route: string; status: string; enabled: boolean; attempts: number; event_id: string; last_error: string | null;
  created_at: Date; history: { seq: number; time: string; http: number | null; error: string | null }[] };

export async function Postbacks({ projects }: { projects: Project[] }) {
  const aliases = Object.keys(postbackTargets());
  const names = Object.fromEntries(projects.map(project => [project.id, project.name]));
  const [routes, deliveries] = await Promise.all([
    database().query<RouteEntry>('SELECT * FROM postback_routes ORDER BY project_id, environment, name, id'),
    database().query<DeliveryEntry>(`SELECT d.id, r.name AS route, r.enabled, d.status, d.attempts, d.last_error, d.created_at, c.event_id,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('seq', seq.sequence, 'time', seq.attempted_at, 'http', seq.http_status, 'error', seq.error)
        ORDER BY seq.sequence DESC) FROM (SELECT * FROM postback_attempts a WHERE a.delivery_id = d.id ORDER BY sequence DESC LIMIT 8) seq), '[]') AS history
      FROM postback_deliveries d JOIN postback_routes r ON r.id = d.route_id JOIN project_conversions c ON c.id = d.conversion_id
      ORDER BY d.created_at DESC, d.id LIMIT 100`),
  ]);
  return <div className="workspace"><PostbackForm projects={projects} targets={aliases} /><div className="report-stack">
    <Panel title="Маршруты">
      {routes.rows.length ? <Table headings={['Маршрут', 'Проект', 'Конверсия', 'Источник', 'Состояние']}>
        {routes.rows.map(row => <tr key={row.id}><th scope="row">{row.name}<small>{row.target}</small></th>
          <td>{names[row.project_id]}<small>{row.environment}</small></td><td>{conversionLabels[row.conversion_code]}</td>
          <td>{row.source || 'Все'}</td><td>{!aliases.includes(row.target) && <small>Получатель недоступен</small>}
            <PostbackAction id={row.id} enabled={row.enabled} /></td>
        </tr>)}
      </Table> : <p className="empty">Маршрутов пока нет.</p>}
    </Panel>
    <Panel title="Журнал доставки">
      {deliveries.rows.length ? <Table headings={['Маршрут', 'Событие', 'Статус', 'Попытки', 'Время UTC']}>
        {deliveries.rows.map(row => <tr key={row.id}><th scope="row">{row.route}</th><td>{row.event_id}</td>
          <td>{deliveryLabels[row.status] ?? row.status}{row.last_error && <small>{row.last_error}</small>}
            {row.status === 'failed' && row.enabled && <PostbackAction id={row.id} />}</td>
          <td>{row.history.length ? <details><summary>{row.attempts}</summary>
            {row.history.map(entry => <small key={entry.seq}>{time.format(new Date(entry.time))} · {entry.error ?? entry.http}</small>)}</details> : row.attempts}</td>
          <td>{time.format(row.created_at)}</td>
        </tr>)}
      </Table> : <p className="empty">Доставок пока нет.</p>}
    </Panel>
  </div></div>;
}
