import Link from 'next/link';
import { z } from 'zod';
import { environments } from '../lib/access';
import { RequestFailure } from '../lib/db';
import { arrangementStatus, availableOfferPartners, offerPage, offerPartners, partnerPage } from '../lib/partners';
import { arrangementStatuses, currencyDigits, displayUnits, payoutGoals,
  type ArrangementStatus, type Offer, type OfferTerms } from '../lib/partner-terms';
import type { Project } from '../lib/reports';
import { OfferForm, PartnerForm, PartnerOfferForm } from './partner-forms';
import { Pager, Panel, Table, pageNumber } from './report-table';

type CatalogProps = { available: Project[]; allowed: string[] | null; owner: boolean; query: URLSearchParams };
type Filters = {
  project: string | null; search: string; status: ArrangementStatus | null; page: number; environment: Offer['environment'];
};

function filtersFrom(query: URLSearchParams, available: Project[]): Filters {
  const project = query.get('project') || null;
  if (project && !available.some(entry => entry.id === project)) throw new RequestFailure('Проект не найден или недоступен.');
  return { project, search: (query.get('search') ?? '').trim().slice(0, 100), page: pageNumber(query),
    status: arrangementStatus.safeParse(query.get('status')).data ?? null,
    environment: z.enum(environments).safeParse(query.get('environment')).data ?? 'sandbox' };
}

function filterQuery(filters: Filters, offers = false) {
  const query = new URLSearchParams();
  if (filters.project) query.set('project', filters.project);
  if (filters.status) query.set('status', filters.status);
  if (filters.search) query.set('search', filters.search);
  if (offers) query.set('environment', filters.environment);
  return query;
}

function Status({ status }: { status: ArrangementStatus }) {
  return <span className={`status status--${status}`}>{arrangementStatuses[status]}</span>;
}

function rateLabel(terms: OfferTerms) {
  if (terms.model === 'RevShare') return `${displayUnits(String(terms.rate_bps), 2, ',')}%`;
  return payoutGoals.flatMap(goal => {
    const rate = terms.rates[goal];
    return rate ? [`${goal.toUpperCase()} ${displayUnits(rate, currencyDigits(terms.currency), ',')} ${terms.currency}`] : [];
  }).join(' · ');
}

function TermsSummary({ terms }: { terms: OfferTerms }) {
  return <dl className="offer-terms">
    <div><dt>Модель</dt><dd>{terms.model}</dd></div>
    <div><dt>Ставки</dt><dd>{rateLabel(terms)}</dd></div>
    <div><dt>GEO</dt><dd>{terms.countries.join(', ') || 'Все страны'}</dd></div>
    {terms.note && <div><dt>Дополнительные условия</dt><dd>{terms.note}</dd></div>}
  </dl>;
}

function CatalogFilter({ path, projects, filters, add }: { path: string; projects: Project[]; filters: Filters; add?: string }) {
  return <form className="box fields filter-toolbar" action={path} method="get">
    <h2>Фильтры</h2>
    <label>Название<input name="search" maxLength={100} defaultValue={filters.search} placeholder="Поиск по названию" /></label>
    <label>Проект<select name="project" defaultValue={filters.project ?? ''}>
      <option value="">Все проекты</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
    </select></label>
    {path === '/offers' && <label>Среда<select name="environment" defaultValue={filters.environment}>
      <option value="sandbox">Sandbox</option><option value="production">Production</option>
    </select></label>}
    <label>Статус<select name="status" defaultValue={filters.status ?? ''}>
      <option value="">Все статусы</option>{Object.entries(arrangementStatuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <div className="controls"><button>Найти</button><Link className="secondary button" href={path}>Сбросить</Link>
      {add && <Link className="button" href={add}>{path === '/partners' ? 'Добавить партнёра' : 'Добавить оффер'}</Link>}
    </div>
  </form>;
}

export async function Partners({ available, allowed, owner, query }: CatalogProps) {
  const filters = filtersFrom(query, available);
  const params = filterQuery(filters);
  const edit = owner ? query.get('edit') : null;
  const id = z.uuid().safeParse(edit).data;
  const href = (edit?: string) => {
    const target = new URLSearchParams(params);
    if (filters.page > 1) target.set('page', String(filters.page));
    if (edit) target.set('edit', edit);
    return target.size ? `/partners?${target}${edit ? '#partner-details' : ''}` : '/partners';
  };
  const [list, selected] = await Promise.all([
    partnerPage(filters, allowed),
    id ? partnerPage({ project: filters.project, search: '', status: null, page: 1, id }, allowed).then(result => result.rows[0]) : undefined,
  ]);
  const names = new Map(available.map(project => [project.id, project.name]));
  return <div className="report-stack">
    <CatalogFilter key={params.toString()} path="/partners" projects={available} filters={filters} add={owner && available.length ? href('new') : undefined} />
    <div className={edit ? 'workspace workspace--detail' : 'report-stack'}>
      <Panel title="Реестр партнёров">{list.rows.length ? <Table headings={['Партнёр', 'Проекты', 'Статус', ...(owner ? ['Действие'] : [])]}>
        {list.rows.map(row => <tr className={selected?.id === row.id ? 'selected-row' : undefined} key={row.id}>
          <th scope="row">{row.name}</th><td>{row.projects.map(project => names.get(project)).join(', ')}</td><td><Status status={row.status} /></td>
          {owner && <td><Link href={href(row.id)}>Изменить</Link></td>}
        </tr>)}
      </Table> : <p className="empty">Партнёров по выбранным фильтрам пока нет.</p>}
      <Pager path="/partners" query={params} page={filters.page} next={list.next} /></Panel>
      {edit && <aside id="partner-details" className="report-stack">
        <Link className="secondary button method-close" href={href()}>Закрыть настройки</Link>
        {available.length && (edit === 'new' || selected)
          ? <PartnerForm key={edit} projects={available} partner={selected} project={filters.project ?? undefined} />
          : <Panel title="Партнёр"><p className="empty">Партнёр или доступный проект не найден.</p></Panel>}
      </aside>}
    </div>
  </div>;
}

export async function Offers({ available, allowed, owner, query }: CatalogProps) {
  const filters = filtersFrom(query, available);
  const params = filterQuery(filters, true);
  const chosen = query.get('offer');
  const id = z.uuid().safeParse(chosen).data;
  const isNew = owner && chosen === 'new';
  const assignment = query.get('assignment');
  const href = (offer?: string, assignment?: string) => {
    const target = new URLSearchParams(params);
    if (filters.page > 1) target.set('page', String(filters.page));
    if (offer) target.set('offer', offer);
    if (assignment) target.set('assignment', assignment);
    return `/offers?${target}${offer ? '#offer-details' : ''}`;
  };
  const [list, selected] = await Promise.all([
    offerPage(filters, allowed),
    id ? offerPage({ ...filters, id, search: '', status: null, page: 1 }, allowed).then(result => result.rows[0]) : undefined,
  ]);
  const [assigned, choices] = selected ? await Promise.all([
    offerPartners(selected), owner && assignment === 'new' ? availableOfferPartners(selected) : [],
  ]) : [[], []];
  const individual = assigned.find(row => row.partner_id === assignment);
  const names = new Map(available.map(project => [project.id, project.name]));
  const creatingAssignment = owner && assignment === 'new';
  const visibleDetails = Boolean(chosen && (owner || id));
  return <div className="report-stack">
    <CatalogFilter key={params.toString()} path="/offers" projects={available} filters={filters} add={owner && available.length ? href('new') : undefined} />
    <div className={visibleDetails ? 'workspace workspace--detail' : 'report-stack'}>
      <div className="report-stack">
        <Panel title="Реестр офферов">{list.rows.length ? <Table headings={['Оффер', 'Проект', 'Модель', 'Ставки', 'GEO', 'Статус']}>
          {list.rows.map(offer => <tr className={selected?.id === offer.id ? 'selected-row' : undefined} key={offer.id}>
            <th scope="row"><Link href={href(offer.id)}>{offer.name}</Link></th><td>{names.get(offer.project_id)}</td>
            <td>{offer.terms.model}</td><td>{rateLabel(offer.terms)}</td><td>{offer.terms.countries.join(', ') || 'Все страны'}</td>
            <td><Status status={offer.status} /></td>
          </tr>)}
        </Table> : <p className="empty">Офферов по выбранным фильтрам пока нет.</p>}
        <Pager path="/offers" query={params} page={filters.page} next={list.next} /></Panel>
        {selected && <Panel title={`Партнёры оффера · ${selected.name}`}>
          {owner && <div className="controls offer-actions"><Link className="button" href={href(selected.id, 'new')}>Назначить партнёра</Link></div>}
          {assigned.length ? <Table headings={['Партнёр', 'Условия', 'Ставки', 'Статус']}>
            {assigned.map(row => <tr key={row.partner_id} className={individual?.partner_id === row.partner_id ? 'selected-row' : undefined}>
              <th scope="row"><Link href={href(selected.id, row.partner_id)}>{row.name}</Link></th>
              <td>{row.terms ? 'Индивидуальные' : 'Базовые'}</td><td>{rateLabel(row.terms ?? selected.terms)}</td>
              <td><Status status={row.status !== 'active' ? row.status : selected.status !== 'active' ? selected.status
                : row.enabled ? 'active' : 'paused'} /></td>
            </tr>)}
          </Table> : <p className="empty">Оффер пока не назначен партнёрам.</p>}
        </Panel>}
      </div>
      {visibleDetails && <aside id="offer-details" className="report-stack">
        <Link className="secondary button method-close" href={individual || creatingAssignment ? href(selected?.id) : href()}>
          {individual || creatingAssignment ? 'К условиям оффера' : 'Закрыть настройки'}
        </Link>
        {selected && <p className="eyebrow offer-context">{names.get(selected.project_id)} · {selected.environment === 'sandbox' ? 'Sandbox' : 'Production'}</p>}
        {selected && creatingAssignment ? choices.length
          ? <PartnerOfferForm key={`${selected.id}:new`} offer={selected} choices={choices} />
          : <Panel title="Назначить партнёра"><p className="empty">Свяжите ещё одного партнёра с проектом оффера.</p>
            <Link href={`/partners?project=${selected.project_id}`}>Открыть партнёров проекта</Link></Panel>
          : selected && individual
            ? owner
              ? <PartnerOfferForm key={`${selected.id}:${individual.partner_id}`} offer={selected} choices={[]} assignment={individual} />
              : <Panel title={individual.name}><TermsSummary terms={individual.terms ?? selected.terms} /></Panel>
            : owner && (selected || (isNew && available.length > 0))
              ? <OfferForm key={selected?.id ?? 'new'} projects={available} project={filters.project ?? undefined}
                environment={filters.environment} offer={selected} />
              : selected
                ? <Panel title="Условия оффера"><TermsSummary terms={selected.terms} /></Panel>
                : <Panel title="Оффер"><p className="empty">Оффер в выбранной среде не найден.</p></Panel>}
      </aside>}
    </div>
  </div>;
}
