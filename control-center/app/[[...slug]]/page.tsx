import type { ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowUpRight, BookOpen, Boxes, ChartColumn, ClipboardCheck, ClipboardList, CreditCard, Filter, Handshake, House, KeyRound, Layers, ListChecks, Radio, Receipt, Shield, Tag, Users, Wallet } from 'lucide-react';
import { accessibleProjects, currentStaff, projectRole } from '../../lib/access';
import { connectorEnabled } from '../../lib/connectors';
import { database, RequestFailure } from '../../lib/db';
import { filtersFrom, overviewActivity, projects, recentEvents, report, type EventRow, type Project, type ReportFilters, type ReportRow } from '../../lib/reports';
import { KeyForm, Login, ProjectForm, RevokeKey } from '../../components/forms';
import { AssignMethod, AssignStaff, CreateMethod, CreateStaff, RevokeStaff, type Member, type Method, type MethodAssignment } from '../../components/settings-forms';
import { Operations } from '../../components/operations';
import { TrackingLink } from '../../components/marketing-forms';
import { ConversionHistory, ConversionRules, Postbacks, TouchHistory, conversionLabels } from '../../components/marketing-views';
import { Panel, Table, Pager, pageNumber } from '../../components/report-table';
import { operationTabs } from '../../lib/sections';
import { roundIdPattern } from '../../../src/lib/game-draft';
import { financeFilters } from '../../lib/finance';
import { ExpenseEditor } from '../../components/finance-forms';
import { FinanceSummary, FinanceDeposits, FinanceSpend, FinanceCohorts, FinanceReconciliation } from '../../components/finance-views';
import { WorkspaceToolbar } from '../../components/workspace-toolbar';
import { DailyChart } from '../../components/daily-chart';
import { Offers, Partners } from '../../components/partner-views';

export const dynamic = 'force-dynamic';
const navigation = [
  ['Управление', [['/', 'Обзор проектов', House], ['/projects', 'Проекты', Boxes], ['/users', 'Пользователи', Users],
    ['/access', 'Роли и доступы', Shield], ['/audit', 'Журнал действий', ClipboardList]]],
  ['Маркетинг', [['/statistics', 'Аналитика', ListChecks], ['/traffic', 'Источники трафика', Radio], ['/conversions', 'Конверсии', Layers],
    ['/partners', 'Партнёры', Handshake], ['/offers', 'Офферы', Tag], ['/conversion-rules', 'Правила конверсий', Filter], ['/postbacks', 'Постбэки', Radio]]],
  ['Финансы', [['/finance', 'Финансовая сводка', Wallet], ['/finance/deposits', 'Пополнения', Wallet], ['/finance/spend', 'Расходы', Receipt],
    ['/finance/cohorts', 'Когорты FTD', ChartColumn], ['/finance/reconcile', 'Сверка', ClipboardCheck], ['/payments', 'Платежи', CreditCard],
    ['/methods', 'Платёжные методы', CreditCard], ['/transactions', 'Транзакции', Receipt]]],
  ['Система', [['/events', 'События', Radio], ['/integrations', 'API и интеграции', KeyRound],
    ['/docs', 'Документация', BookOpen], ['/roadmap', 'План работ', BookOpen]]],
] as const;
const routes = navigation.flatMap(([, entries]) => [...entries]);
const ownerPages = ['/integrations', '/access', '/methods', '/conversion-rules', '/postbacks'];
const inlineFilters = ['/', '/events', '/conversions', '/payments', '/finance', '/finance/deposits'];

const number = new Intl.NumberFormat('ru-RU');
const time = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });
const counts = [['registrations', 'Регистрации'], ['first_deposits', 'FTD'], ['payments', 'Пополнения'], ['refunds', 'Возвраты'], ['rounds', 'Раунды']] as const;
const eventLabels: Record<string, string> = { 'user.registered': 'Регистрация', 'deposit.first': 'Первое пополнение', 'deposit.repeat': 'Повторное пополнение',
  'payment.created': 'Заявка', 'payment.completed': 'Зачислено', 'payment.failed': 'Отклонено', 'payment.refunded': 'Возврат',
  'user.logged_in': 'Вход игрока', 'game.completed': 'Раунд завершён', 'inventory.sold': 'Продажа предмета', 'bonus.credited': 'Бонус начислен',
  'bonus.wager_updated': 'Вейджер изменён', 'account.restriction_changed': 'Ограничение аккаунта', 'account.withdrawal_changed': 'Ограничение вывода',
  'traffic.clicked': 'Переход на витрину', 'traffic.linked': 'Касание привязано к игроку' };

const amount = (value: string) => number.format(BigInt(value));

function Filters({ path, filters, available, query }: { path: string; filters: ReportFilters; available: Project[]; query: URLSearchParams }) {
  const reconciliation = path === '/finance/reconcile';
  const finance = path === '/finance' || path.startsWith('/finance/');
  return <form className={inlineFilters.includes(path) ? 'box fields filter-toolbar' : 'box fields'} action={path} method="get">
    <h2><Filter size={16} /> Фильтры</h2>
    <label>Проект<select name="project" defaultValue={filters.project ?? ''} required={reconciliation}>
      <option value="" disabled={reconciliation}>{reconciliation ? 'Выберите проект' : 'Все проекты'}</option>
      {available.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
    </select></label>
    <label>Среда<select name="environment" defaultValue={filters.environment}><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
    <fieldset><legend>Период по UTC</legend>
      <label>С<input type="date" name="from" required defaultValue={filters.from} /></label>
      <label>По<input type="date" name="to" required defaultValue={filters.to} /></label>
    </fieldset>
    {!reconciliation && <label>Источник трафика<input name="source" placeholder="utm_source" maxLength={256} defaultValue={filters.source} /></label>}
    {finance && !reconciliation && <label>Валюта<input name="currency" pattern="[A-Za-z]{3}" maxLength={3} placeholder="Все валюты"
      defaultValue={query.get('currency') ?? ''} /></label>}
    {path === '/events' && <label>Тип события<select name="event" defaultValue={query.get('event') ?? ''}>
      <option value="">Все события</option>{Object.entries(eventLabels).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
    </select></label>}
    {path === '/conversions' && <label>Тип конверсии<select name="code" defaultValue={query.get('code') ?? ''}>
      <option value="">Все конверсии</option>{Object.entries(conversionLabels).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
    </select></label>}
    {['/events', '/conversions'].includes(path) && <label>Click ID<input name="click_id" maxLength={256} defaultValue={query.get('click_id') ?? ''} /></label>}
    {path === '/traffic' && <label>ID игрока<input name="user" maxLength={128} defaultValue={query.get('user') ?? ''} /></label>}
    <div className="controls"><button name={reconciliation ? 'run' : undefined} value="1">{reconciliation ? 'Сверить' : 'Применить'}</button>
      <Link className="secondary button" href={path}>Сбросить</Link></div>
  </form>;
}

function Summary({ rows, label, names = {} }: { rows: ReportRow[]; label: string; names?: Record<string, string> }) {
  return rows.length ? <Table headings={[label, ...counts.map(([, name]) => name)]}>
    {rows.map(row => <tr key={row.key} className={row.key === 'Итого' ? 'total-row' : undefined}>
      <th scope="row">{names[row.key] ?? row.key}</th>{counts.map(([field]) => <td key={field}>{amount(row[field])}</td>)}</tr>)}
  </Table> : <p className="empty">За выбранный период данных нет.</p>;
}

function EventTable({ events, names, filters, payments }: {
  events: EventRow[]; names: Record<string, string>; filters: ReportFilters; payments: boolean;
}) {
  return events.length ? <Table headings={['Событие', 'Проект', payments ? 'ID платежа' : 'Операция (Conversion ID)',
    'Click ID', 'Click ID трекера', 'Сумма в мин. ед.', 'Источник', 'Время UTC']}>
    {events.map(event => <tr key={`${event.project_id}:${event.event_id}`}>
      <th scope="row">{eventLabels[event.event_type] ?? event.event_type}<small>{event.event_id}</small></th>
      <td>{names[event.project_id]}</td><td>{(payments ? event.transaction_id : event.conversion_id) ?? '—'}</td>
      <td>{event.click_id ? <Link href={`/events?${new URLSearchParams({ project: event.project_id, environment: filters.environment,
        from: filters.from, to: filters.to, click_id: event.click_id })}`}>{event.click_id}</Link> : '—'}</td>
      <td>{event.external_click_id ?? '—'}</td>
      <td>{event.amount_minor !== null ? `${amount(event.amount_minor)} ${event.currency}` : '—'}</td>
      <td>{event.source ?? '—'}</td><td>{time.format(event.occurred_at)}</td>
    </tr>)}
  </Table> : <p className="empty">За выбранный период событий нет.</p>;
}

async function Reports({ path, filters, available, allowed, query }: {
  path: string; filters: ReportFilters; available: Project[]; allowed: string[] | null; query: URLSearchParams;
}) {
  const names = Object.fromEntries(available.map(project => [project.id, project.name]));
  if (path === '/conversions') return <ConversionHistory filters={filters} names={names} allowed={allowed} query={query} />;
  if (path === '/payments' || path === '/events') {
    const page = pageNumber(query);
    const { events, next } = await recentEvents(filters, path === '/payments' ? 'payments' : 'events',
      allowed, path === '/events' ? (query.get('event') ?? '').slice(0, 80) : '',
      path === '/events' ? (query.get('click_id') ?? '').trim().slice(0, 256) : '', page);
    return <div className="report-stack">
      {path === '/payments' && <Panel title="Управление платежами"><ProjectLinks available={available.filter(project => !filters.project || project.id === filters.project)} section="/payments" /></Panel>}
      <Panel title={path === '/payments' ? 'События платежей' : 'Журнал событий'}>
        <EventTable events={events} names={names} filters={filters} payments={path === '/payments'} />
        <Pager path={path} query={query} page={page} next={next} />
      </Panel>
    </div>;
  }
  const [data, activity] = await Promise.all([report(filters, allowed), path === '/' ? overviewActivity(filters, allowed) : null]);
  if (path === '/traffic') return <div className="report-stack"><Panel title="Отчёт по источникам"><Summary rows={data.sources} label="Источник" /></Panel>
    <TouchHistory filters={filters} names={names} allowed={allowed} query={query} /></div>;
  return <div className="report-stack">
    {activity && <div className="box metrics metrics--strip">{counts.map(([key, label]) => <div className="metric" key={key}>
      <strong>{amount(data.totals[key])}</strong><span>{label}</span>
    </div>)}</div>}
    <Panel title="Отчёт по проектам"><Summary label="Проект" names={names}
      rows={data.projects.length ? [...data.projects, { key: 'Итого', ...data.totals }] : []} />
      {path === '/' && <ProjectLinks available={available.filter(project => !filters.project || project.id === filters.project)} />}
    </Panel>
    {activity && <div className="overview-detail">
      <Panel title="Регистрации и FTD по дням"><DailyChart days={activity.days} /></Panel>
      <Panel title="Последние события">
        {activity.latest.length ? <ul className="activity-list">{activity.latest.map(row => <li key={row.event_type}>
          <span>{eventLabels[row.event_type]}</span><time dateTime={row.received_at.toISOString()}>{time.format(row.received_at)} UTC</time>
        </li>)}</ul> : <p className="empty">За выбранный период событий нет.</p>}
      </Panel>
    </div>}
    <Panel title="Движение платежей по валютам">
      {data.money.length ? <Table headings={['Валюта', 'Пополнения', 'Возвраты', 'Пополнения за вычетом возвратов']}>
        {data.money.map(row => <tr key={row.currency}><th scope="row">{row.currency}</th><td>{amount(row.deposits_minor)}</td>
          <td>{amount(row.refunds_minor)}</td><td>{amount(row.net_minor)}</td></tr>)}
      </Table> : <p className="empty">Подтверждённых платежей и возвратов за период нет.</p>}
      {data.money.length > 0 && <p className="table-note">Суммы в минорных единицах валюты.</p>}
    </Panel>
  </div>;
}

async function FinancePage({ path, available, allowed, query, writable }: {
  path: string; available: Project[]; allowed: string[] | null; query: URLSearchParams; writable: string[] | null;
}) {
  const filters = financeFilters(query);
  if (filters.project && !available.some(project => project.id === filters.project)) throw new RequestFailure('Выбранный проект не найден.');
  const names = Object.fromEntries(available.map(project => [project.id, project.name]));
  const props = { filters, query, names, allowed };
  const editorProjects = available.filter(project => (writable === null || writable.includes(project.id)) && (!filters.project || filters.project === project.id));
  return <div className={inlineFilters.includes(path) ? 'workspace workspace--inline' : 'workspace'}>
    <div className="report-stack">
      <Filters key={query.toString()} path={path} filters={filters} available={available} query={query} />
      {path === '/finance/spend' && editorProjects.length > 0 && <ExpenseEditor key={`${filters.project ?? ''}:${filters.environment}`} projects={editorProjects} filters={filters} />}
    </div>
    {path === '/finance/deposits' ? <FinanceDeposits {...props} /> : path === '/finance/spend' ? <FinanceSpend {...props} writable={writable} />
      : path === '/finance/cohorts' ? <FinanceCohorts {...props} />
        : path === '/finance/reconcile' ? <FinanceReconciliation filters={filters} query={query} /> : <FinanceSummary {...props} />}
  </div>;
}

function ProjectLinks({ available, section = '' }: { available: Project[]; section?: string }) {
  const connected = available.filter(project => connectorEnabled(project.id));
  return connected.length ? <div className="controls project-links">{connected.map(project => <Link className="secondary button" key={project.id}
    href={`/projects/${project.id}/workspace${section}`}>{project.name}<ArrowUpRight size={14} /></Link>)}</div>
    : <p className="empty">Нет проектов с подключёнными операциями.</p>;
}

async function ProjectRegistry({ available, owner }: { available: Project[]; owner: boolean }) {
  const { rows } = await database().query<{ project_id: string; last_received: Date }>(`
    SELECT project_id, max(received_at) AS last_received FROM project_events
    WHERE environment = 'sandbox' GROUP BY project_id`);
  const received = new Map(rows.map(row => [row.project_id, row.last_received]));
  return <div className={owner ? 'workspace' : 'report-stack'}>
    {owner && <ProjectForm />}
    <Panel title="Реестр проектов">
      <Table headings={['Проект', 'Игра', 'Последнее событие Sandbox', 'Переходы']}>
        {available.map(project => <tr key={project.id}>
          <th scope="row">{project.name}<small>{project.id}</small></th><td>{project.game}</td>
          <td>{received.has(project.id) ? time.format(received.get(project.id)) : 'Ожидаем данные'}</td>
          <td><div className="controls">
            <Link href={`/statistics?project=${project.id}`}>Отчёт</Link>
            {project.offer_url && <a href={project.offer_url}>Витрина <ArrowUpRight size={13} /></a>}
            {connectorEnabled(project.id) && <Link href={`/projects/${project.id}/workspace`}>Управление <ArrowUpRight size={13} /></Link>}
            {owner && <Link href={`/projects/${project.id}`}>Настройки</Link>}
          </div></td>
        </tr>)}
      </Table>
    </Panel>
  </div>;
}

async function Integrations({ available }: { available: Project[] }) {
  const { rows } = await database().query<{ id: string; name: string; project_id: string; environment: string; scope: string; last_used_at: Date | null; revoked_at: Date | null }>(`
    SELECT id, name, project_id, environment, scope, last_used_at, revoked_at FROM project_credentials ORDER BY created_at DESC, id LIMIT 100`);
  const names = Object.fromEntries(available.map(project => [project.id, project.name]));
  return <div className="workspace"><KeyForm projects={available} /><div className="report-stack">
    <Panel title="Ключи проектов">
      {rows.length ? <Table headings={['Подключение', 'Проект', 'Среда', 'Назначение', 'Последний запрос UTC', 'Статус']}>
        {rows.map(key => <tr key={key.id}><th scope="row">{key.name}</th><td>{names[key.project_id]}</td><td>{key.environment}</td>
          <td>{{ ingest: 'Приём событий', report: 'Чтение отчётов', config: 'Настройки оплаты', finance: 'Чтение финансов' }[key.scope] ?? key.scope}</td><td>{key.last_used_at ? time.format(key.last_used_at) : '—'}</td>
          <td>{key.revoked_at ? 'Отозван' : <RevokeKey id={key.id} />}</td></tr>)}
      </Table> : <p className="empty">Ключей пока нет.</p>}
    </Panel>
    <Panel title="Подключение проекта"><Link href="/docs">Открыть документацию Product API</Link></Panel>
  </div></div>;
}

async function Audit({ allowed }: { allowed: string[] | null }) {
  const { rows } = await database().query<{ id: string; project_id: string; action: string; details: { name?: string; key_id?: string }; created_at: Date }>(`
    SELECT id, project_id, action, details, created_at FROM control_audit WHERE ($1::text[] IS NULL OR project_id = ANY($1))
    ORDER BY created_at DESC, id LIMIT 100`, [allowed]);
  const names: Record<string, string> = { 'project.created': 'Создание проекта', 'project.updated': 'Настройки проекта', 'key.created': 'Выпуск ключа',
    'key.revoked': 'Отзыв ключа', 'payment.assignment': 'Настройки оплаты', 'staff.created': 'Аккаунт создан', 'staff.access_changed': 'Права изменены',
    'staff.revoked': 'Доступ сотрудника отозван', 'finance.expenses_recorded': 'Расходы внесены', 'finance.expense_reversed': 'Сторно расхода' };
  return <Panel title="Операции управления">
    {rows.length ? <Table headings={['Действие', 'Проект', 'Запись', 'Время UTC']}>
      {rows.map(row => <tr key={row.id}><th scope="row">{names[row.action] ?? row.action}</th><td>{row.project_id}</td>
        <td>{row.details.name ?? row.details.key_id ?? ('actor' in row.details ? String(row.details.actor) : '—')}</td><td>{time.format(row.created_at)}</td></tr>)}
    </Table> : <p className="empty">Операций пока нет.</p>}
  </Panel>;
}

async function PaymentConfiguration({ available, query }: { available: Project[]; query: URLSearchParams }) {
  const db = database();
  const { project, environment } = filtersFrom(query);
  if (project && !available.some(entry => entry.id === project)) throw new RequestFailure('Выбранный проект не найден.');
  const [{ rows: methods }, { rows: assignments }] = await Promise.all([
    db.query<Method>('SELECT id, name, kind FROM payment_methods ORDER BY name, id'),
    db.query<MethodAssignment & { project: string; method: string }>(`
      SELECT p.id AS project_id, p.name AS project, m.name AS method, m.id AS method_id, a.environment, a.enabled, a.priority
      FROM project_payment_methods a JOIN projects p ON p.id = a.project_id JOIN payment_methods m ON m.id = a.method_id
      WHERE a.environment = $1 AND ($2::text IS NULL OR p.id = $2) ORDER BY p.name, p.id, a.priority, m.id`, [environment, project]),
  ]);
  const assignment = project ? assignments.find(row => row.method_id === query.get('assignment')) : undefined;
  const kindNames = { mir: 'Карты МИР', sbp: 'СБП', crypto: 'Crypto' };
  return <div className="workspace workspace--detail">
    <div className="report-stack">
      <Panel title="Назначения по проектам" id="payment-assignments">{assignments.length ? <Table headings={['Проект', 'Метод', 'Среда', 'Порядок', 'Статус', 'Действие']}>
        {assignments.map(row => <tr key={`${row.project_id}:${row.method_id}`} className={row === assignment ? 'selected-row' : undefined}>
          <th scope="row">{row.project}</th><td>{row.method}<small>{row.method_id}</small></td>
          <td>{row.environment === 'sandbox' ? 'Sandbox' : 'Production'}</td><td>{row.priority}</td>
          <td><span className={row.enabled ? 'status status--active' : 'status'}>{row.enabled ? 'Опубликован' : 'Скрыт'}</span></td>
          <td><Link href={`/methods?${new URLSearchParams({ project: row.project_id, environment, assignment: row.method_id })}#method-settings`}>Изменить</Link></td>
        </tr>)}</Table> : <p className="empty">В выбранной среде пока нет назначений.</p>}</Panel>
      <Panel title="Каталог методов">{methods.length ? <Table headings={['ID', 'Название', 'Тип']}>{methods.map(method => <tr key={method.id}>
        <th scope="row">{method.id}</th><td>{method.name}</td><td>{kindNames[method.kind]}</td></tr>)}</Table>
        : <p className="empty">Каталог пока пуст.</p>}</Panel>
    </div>
    <aside className="report-stack" id="method-settings" aria-label="Настройки платёжных методов">
      {assignment && <Link className="secondary button method-close"
        href={`/methods?${new URLSearchParams({ project: assignment.project_id, environment })}`}>Закрыть настройки</Link>}
      {available.length > 0 && methods.length > 0 && <AssignMethod key={`${project}:${environment}:${assignment?.method_id ?? ''}`}
        projects={available} methods={methods} project={project ?? undefined} environment={environment} assignment={assignment} />}
      <CreateMethod />
    </aside>
  </div>;
}

async function AccessSettings({ available }: { available: Project[] }) {
  const db = database();
  const [{ rows: members }, { rows: grants }] = await Promise.all([
    db.query<Member>('SELECT id, name, revoked_at::text FROM control_staff ORDER BY name, id'),
    db.query<{ staff_id: string; project_id: string; role: string }>('SELECT staff_id, project_id, role FROM staff_project_access ORDER BY project_id'),
  ]);
  const names = new Map(available.map(project => [project.id, project.name]));
  const byStaff = Map.groupBy(grants, grant => grant.staff_id);
  return <div className="workspace">
    <div className="report-stack"><CreateStaff projects={available} />{members.some(member => !member.revoked_at) && <AssignStaff projects={available} staff={members} />}</div>
    <Panel title="Сотрудники и доступ к проектам">
      {members.length ? <Table headings={['Сотрудник', 'Проекты и роли', 'Действие']}>{members.map(member => <tr key={member.id}>
        <th scope="row">{member.name}</th><td>{(byStaff.get(member.id) ?? []).map(row => `${names.get(row.project_id)} · ${row.role === 'operator' ? 'оператор' : 'просмотр'}`).join(', ') || '—'}</td>
        <td>{member.revoked_at ? 'Доступ отозван' : <RevokeStaff id={member.id} />}</td>
      </tr>)}</Table> : <p className="empty">Сотрудники ещё не добавлены.</p>}
    </Panel>
  </div>;
}

function Documentation() {
  return <div className="workspace">
    <Panel title="Разделы"><nav aria-label="Содержание документации" className="docs-navigation">
      <Link href="#panel-guide">Работа с панелью</Link><Link href="#product-api">Product API v1</Link>
    </nav></Panel>
    <div className="report-stack">
    <Panel title="Работа с панелью" id="panel-guide"><div className="prose">
      <p>Откройте <Link href="/projects">проекты</Link> и выберите «Управление». Там находятся игроки, тестовые платежи, каталог, раунды, ограничения, бонусы и рассылки выбранного продукта.</p>
      <p>В <Link href="/access">доступах</Link> владелец выдаёт сотруднику личный код и назначает роль по проектам. Просмотр даёт доступ к отчётам и данным, оператор может проводить действия проекта.</p>
      <p>В <Link href="/methods">платёжных методах</Link> зарегистрируйте способ, выберите проект и среду, опубликуйте назначение. Продукт обновляет список оплаты через конфигурационный API. Тестовые заявки подтверждаются во вкладке «Платежи» проекта.</p>
      <p>В <Link href="/partners">«Партнёрах»</Link> привяжите партнёра к проектам. В <Link href="/offers">«Офферах»</Link> выберите проект и среду,
        сохраните базовые ставки и назначьте оффер партнёру. Для назначения можно оставить базовые условия или задать индивидуальные.</p>
    </div></Panel>
    <Panel title="Product API v1" id="product-api"><div className="prose">
      <p>Передавайте <code>Authorization: Bearer &lt;ключ&gt;</code>. У ключа один проект, среда и назначение. Ключи выпускаются и отзываются в разделе <Link href="/integrations">«API и интеграции»</Link>.</p>
      <Table headings={['Маршрут', 'Ключ', 'Ответ']}>
        <tr><th scope="row"><code>POST /api/v1/events</code></th><td>Приём событий</td><td>201 при приёме, 200 при повторе, 409 при конфликте факта. Тело JSON.</td></tr>
        <tr><th scope="row"><code>GET /api/v1/payment-methods</code></th><td>Настройки оплаты</td><td>Проект, среда, версия и доступные методы с ID, названием и типом.</td></tr>
        <tr><th scope="row"><code>GET /api/v1/reports</code></th><td>Чтение отчётов</td><td>Показатели, источники и платежи по валютам. Параметры from, to и source.</td></tr>
        <tr><th scope="row"><code>GET /api/v1/conversions</code></th><td>Чтение отчётов</td><td>REG, FTD, RD и возвраты. Click ID, версия правила, фильтры code, source, from, to и page.</td></tr>
        <tr><th scope="row"><code>GET /api/v1/finance/deposits</code></th><td>Чтение финансов</td><td>Пополнения, возвраты и FTD. Отдельная сводка и постраничный журнал.</td></tr>
        <tr><th scope="row"><code>GET /api/v1/finance/spend</code></th><td>Чтение финансов</td><td>Затраты и сторно. Обе финансовые выборки поддерживают from, to, source, currency, page и format=csv для сводки.</td></tr>
        <tr><th scope="row"><code>GET /api/v1/finance/cohorts</code></th><td>Чтение финансов</td><td>Когорты по неделе FTD, повторные платежи и нетто D7/D30. Фильтры from, to, source и currency.</td></tr>
        <tr><th scope="row"><code>GET /api/v1/projects</code></th><td>Чтение отчётов</td><td>Карточка и среда проекта ключа.</td></tr>
      </Table>
      <p>Событие включает event_id, event_type, schema_version, project_id, environment и occurred_at. Для платежей передаются transaction_id и user_id. Суммы хранятся в минорных единицах и сопровождаются currency.</p>
      <p>На вкладке <Link href="/traffic">«Источники трафика»</Link> можно собрать ссылку на витрину и открыть историю касаний.
        Поле <code>click_id</code> содержит постоянный ID первого визита, закреплённый за игроком после входа.
        Для отдельного касания передавайте <code>touch_id</code>, а метку трекера указывайте в <code>attribution.external_click_id</code> или <code>attribution.subid</code>.</p>
      <p>Проект отправляет факты в <Link href="/events">журнал событий</Link>. Созданные по правилам <Link href="/conversions">конверсии</Link> хранят версию правила и выбранную атрибуцию.
        В <Link href="/postbacks">постбэках</Link> владелец назначает получателей для новых конверсий и проверяет попытки отправки.</p>
    </div></Panel>
    </div>
  </div>;
}

function Roadmap() {
  const stages = [
    ['P0', 'Фундамент', 'Проекты, ключи, приём событий, отчёты и подключение SkinBump'],
    ['P1', 'Трекинг и конверсии', 'Первичные Click ID, история атрибуции и правила конверсий'],
    ['P2', 'Интеграции', 'Настройка Webhook и S2S Postback, журнал и очередь доставки'],
    ['P3', 'Финансы', 'Платёжные провайдеры, сверка, расходы, когорты и экспорт'],
    ['P4', 'Партнёрская система и права', 'Реестр партнёров, офферы и индивидуальные условия. Далее — начисления и кабинеты партнёров'],
    ['P5', 'Масштабирование', 'Product SDK, мониторинг и проверка нагрузки'],
  ];
  return <Panel title="Этапы разработки"><Table headings={['Код', 'Этап', 'Состав работ']}>
    {stages.map(([code, stage, work]) => <tr key={code}><th scope="row">{code}</th><td>{stage}</td><td>{work}</td></tr>)}
  </Table></Panel>;
}

export default async function Page({ params, searchParams }: {
  params: Promise<{ slug?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const parts = (await params).slug ?? [];
  const path = `/${parts.join('/')}`;
  const insideProject = parts[0] === 'projects' && Boolean(parts[1]);
  const section = parts.length > 3 ? `/${parts.slice(3).join('/')}` : '';
  const round = section.startsWith('/games/') && parts.length === 5 && roundIdPattern.test(parts[4]) ? parts[4] : undefined;
  const operation = insideProject && parts[2] === 'workspace' && (Boolean(round) || section === '/docs/api' || operationTabs.some(([tab]) => tab === section));
  const current = routes.find(([href]) => href === path);
  if (!current && !(insideProject && (parts.length === 2 || operation))) notFound();
  const search = await searchParams;
  const actor = await currentStaff();
  if (!actor) return <Login path={path} invalid={search.access === 'invalid'} />;
  const owner = actor.id === null;
  const allowed = await accessibleProjects(actor);
  const available = await projects(allowed);
  const activeProject = insideProject ? available.find(project => project.id === parts[1]) : undefined;
  if (insideProject && !activeProject) notFound();
  const query = new URLSearchParams(Object.entries(search).flatMap(([field, value]) => typeof value === 'string' ? [[field, value]] : []));
  let content: ReactNode;
  try {
    if (!owner && ownerPages.includes(path)) content = <Panel title="Доступ"><p>Этот раздел доступен владельцу панели.</p></Panel>;
    else if (operation && activeProject) {
      const role = await projectRole(actor, activeProject.id);
      content = connectorEnabled(activeProject.id)
        ? <Operations key={activeProject.id} project={activeProject.id} section={section} round={round} writable={role === 'operator'} />
        : <Panel title="Подключение проекта"><p>Операционный API ещё не настроен.</p><Link href={`/statistics?project=${activeProject.id}`}>Открыть отчёт проекта</Link></Panel>;
    } else if (activeProject) content = owner ? <ProjectForm project={activeProject} /> : <ProjectLinks available={[activeProject]} />;
    else if (path === '/projects') content = <ProjectRegistry available={available} owner={owner} />;
    else if (path === '/users' || path === '/transactions') content = <Panel title="Выберите проект"><ProjectLinks available={available} section={path} /></Panel>;
    else if (path === '/integrations') content = <Integrations available={available} />;
    else if (path === '/conversion-rules') content = <ConversionRules projects={available} />;
    else if (path === '/postbacks') content = <Postbacks projects={available} />;
    else if (path === '/partners') content = await Partners({ available, allowed, owner, query });
    else if (path === '/offers') content = await Offers({ available, allowed, owner, query });
    else if (path === '/methods') content = await PaymentConfiguration({ available, query });
    else if (path === '/access') content = <AccessSettings available={available} />;
    else if (path === '/audit') content = <Audit allowed={allowed} />;
    else if (path === '/docs') content = <Documentation />;
    else if (path === '/roadmap') content = <Roadmap />;
    else if (path === '/finance' || path.startsWith('/finance/')) {
      content = await FinancePage({ path, available, allowed, query, writable: path === '/finance/spend' ? await accessibleProjects(actor, true) : [] });
    }
    else {
      const filters = filtersFrom(query);
      if (filters.project && !available.some(project => project.id === filters.project)) throw new RequestFailure('Выбранный проект не найден.');
      content = <div className={inlineFilters.includes(path) ? 'workspace workspace--inline' : 'workspace'}><div className="report-stack"><Filters key={query.toString()} path={path} filters={filters} available={available} query={query} />
        {path === '/traffic' && <TrackingLink projects={available} />}</div>
        <Reports path={path} filters={filters} available={available} allowed={allowed} query={query} /></div>;
    }
  } catch (error) {
    if (!(error instanceof RequestFailure)) throw error;
    content = <Panel title="Фильтры отчёта"><p role="alert" className="error">{error.message}</p><Link href={path}>Сбросить фильтры</Link></Panel>;
  }
  const filterable = ['/', '/statistics', '/traffic', '/events', '/conversions', '/payments', '/methods', '/finance'].includes(path) || path.startsWith('/finance/');
  const project = available.find(entry => entry.id === query.get('project'))?.id ?? '';
  const category = navigation.find(([, entries]) => entries.some(([href]) => href === path))?.[0];
  return <div className="shell">
    <aside className="sidebar">
      <Link className="identity" href="/">
        <Image src="/brand/logo.png" alt="GameLab" width={2173} height={724} sizes="180px" />
      </Link>
      <nav aria-label="Разделы панели">{navigation.map(([label, entries]) => <div className="nav-group" key={label}>
        <p>{label}</p>{entries.filter(([href]) => owner || !ownerPages.includes(href)).map(([href, title, Icon]) => <Link href={href} key={href}
          aria-current={path === href || (href === '/projects' && insideProject) ? 'page' : undefined}><Icon size={16} aria-hidden="true" />{title}</Link>)}
      </div>)}</nav>
    </aside>
    <main className="surface">
      <WorkspaceToolbar path={path} name={actor.name} projects={available} project={project}
        environment={query.get('environment') === 'production' ? 'production' : 'sandbox'} search={query.toString()} filterable={filterable} />
      <div className="surface-body">
        <header className="surface-header">
          {path !== '/' && <p className="eyebrow">{insideProject ? <Link href="/projects">Проекты</Link> : category}</p>}
          <h1>{activeProject?.name ?? current?.[1]}</h1>
        </header>
        {content}
      </div>
    </main>
  </div>;
}
