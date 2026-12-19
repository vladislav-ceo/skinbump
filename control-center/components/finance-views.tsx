import Link from 'next/link';
import { depositPage, depositTotals, financeCohorts, reconcile, spendPage, spendTotals, type FinanceFilters } from '../lib/finance';
import { RequestFailure } from '../lib/db';
import { ExpenseReversal } from './finance-forms';
import { expenseNames } from '../lib/finance-labels';
import { Panel, Table, Pager, pageNumber } from './report-table';

const labels: Record<string, string> = { missing_center: 'Нет в центре', missing_product: 'Нет в продукте', missing_ledger: 'Нет записи в журнале Coins',
  mismatch: 'Поля различаются', currency: 'валюта', amount_minor: 'сумма', coins: 'Coins', first: 'FTD' };
const time = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });
const numbers = new Intl.NumberFormat('ru-RU');
const format = (value: string | bigint) => numbers.format(BigInt(value));
const noData = <p className="empty">За выбранный период записей нет.</p>;
type Options = { filters: FinanceFilters; query: URLSearchParams; allowed: string[] | null; names: Record<string, string> };

function download(path: string, query: URLSearchParams) {
  const params = new URLSearchParams(query);
  params.delete('page');
  params.delete('run');
  params.set('format', 'csv');
  return `/api/staff/finance/${path}?${params}`;
}

export async function FinanceSummary({ filters, allowed, names, query }: Options) {
  const [deposits, spending] = await Promise.all([depositTotals(filters, allowed), spendTotals(filters, allowed)]);
  const key = (entry: { project_id: string; currency: string }) => `${entry.project_id}:${entry.currency}`;
  const payments = new Map(deposits.map(entry => [key(entry), entry]));
  const costs = new Map(spending.map(entry => [key(entry), entry]));
  const groups = [...new Set([...payments.keys(), ...costs.keys()])].sort();
  const relative = (path: string) => query.size ? `/finance/${path}?${query}` : `/finance/${path}`;
  return <div className="report-stack">
    <Panel title="Движение средств">
      {groups.length ? <Table headings={['Проект', 'Валюта', 'Пополнения', 'Возвраты', 'После возвратов', 'Расходы', 'После учтённых расходов']}>
        {groups.map(group => {
          const payment = payments.get(group);
          const spend = costs.get(group);
          const project = payment?.project_id ?? spend?.project_id ?? '';
          return <tr key={group}><th scope="row">{names[project] ?? project}</th><td>{payment?.currency ?? spend?.currency}</td>
            <td>{format(payment?.deposited_minor ?? '0')}</td><td>{format(payment?.refunded_minor ?? '0')}</td><td>{format(payment?.net_minor ?? '0')}</td>
            <td>{format(spend?.net_minor ?? '0')}</td><td>{format(BigInt(payment?.net_minor ?? 0) - BigInt(spend?.net_minor ?? 0))}</td></tr>;
        })}
      </Table> : noData}
      <p className="table-note">Суммы указаны в минорных единицах отдельно по валютам. Последняя колонка показывает движение средств с учётом внесённых расходов.</p>
    </Panel>
    <Panel title="Детализация">
      <div className="controls">
        <Link className="secondary button" href={relative('deposits')}>Пополнения и возвраты</Link>
        <Link className="secondary button" href={relative('spend')}>Расходы и сторно</Link>
        <Link className="secondary button" href={relative('cohorts')}>Когорты FTD</Link>
        <Link className="secondary button" href="/finance/reconcile">Сверка с продуктом</Link>
      </div>
    </Panel>
  </div>;
}

export async function FinanceCohorts({ filters, allowed, names }: Options) {
  const rows = await financeCohorts(filters, allowed);
  return <Panel title="Повторные пополнения после FTD">
    {rows.length ? <Table headings={['Неделя FTD', 'Проект', 'Валюта FTD', 'Игроки', 'Повторили D7', 'Нетто D7', 'Повторили D30', 'Нетто D30']}>
      {rows.map(row => <tr key={`${row.week}:${row.project_id}:${row.currency}`}>
        <th scope="row">{row.week}</th><td>{names[row.project_id]}</td><td>{row.currency}</td><td>{format(row.users)}</td>
        <td>{row.observed_7 === '0' ? '—' : `${format(row.repeats_7)} / ${format(row.observed_7)}`}</td>
        <td>{row.net_7_minor === null ? '—' : format(row.net_7_minor)}</td>
        <td>{row.observed_30 === '0' ? '—' : `${format(row.repeats_30)} / ${format(row.observed_30)}`}</td>
        <td>{row.net_30_minor === null ? '—' : format(row.net_30_minor)}</td>
      </tr>)}
    </Table> : noData}
    <p className="table-note">В D7 и D30 учитываются только игроки с полным окном наблюдения. Повтор считается в любой валюте. Нетто — пополнения за вычетом возвратов в валюте FTD, в минорных единицах.</p>
  </Panel>;
}

export async function FinanceDeposits({ filters, allowed, names, query }: Options) {
  const page = pageNumber(query);
  const [totals, journal] = await Promise.all([depositTotals(filters, allowed), depositPage(filters, allowed, page)]);
  return <div className="report-stack">
    <Panel title="Сводка по пополнениям">
      {totals.length ? <Table headings={['Проект', 'Валюта', 'Пополнения', 'FTD', 'Возвраты', 'Зачислено', 'Возвращено', 'Итого']}>
        {totals.map(row => <tr key={`${row.project_id}:${row.currency}`}><th scope="row">{names[row.project_id]}</th>
          <td>{row.currency}</td><td>{format(row.deposits)}</td><td>{format(row.ftd)}</td><td>{format(row.refunds)}</td>
          <td>{format(row.deposited_minor)}</td><td>{format(row.refunded_minor)}</td><td>{format(row.net_minor)}</td></tr>)}
      </Table> : noData}
      <p className="table-note">Суммы в минорных единицах. FTD берётся из фактов зачисления проекта.</p>
      <a className="secondary button finance-export" href={download('deposits', query)}>Скачать сводку CSV</a>
    </Panel>
    <Panel title="Журнал денежных операций">
      {journal.entries.length ? <Table headings={['Операция', 'Проект', 'Метод', 'Сумма в мин. ед.', 'Источник', 'Время UTC']}>
        {journal.entries.map(row => <tr key={`${row.project_id}:${row.event_id}`}>
          <th scope="row">{row.kind === 'deposit' ? 'Пополнение' : 'Возврат'}<small>{row.payment_id}</small></th>
          <td>{names[row.project_id]}</td><td>{row.method ?? '—'}</td><td>{format(row.amount_minor)} {row.currency}</td>
          <td>{row.source ?? '—'}</td><td>{time.format(row.occurred_at)}</td>
        </tr>)}
      </Table> : noData}
      <Pager path="/finance/deposits" query={query} page={page} next={journal.next} />
    </Panel>
  </div>;
}

export async function FinanceSpend({ filters, allowed, names, query, writable }: Options & { writable: string[] | null }) {
  const page = pageNumber(query);
  const [totals, journal] = await Promise.all([spendTotals(filters, allowed), spendPage(filters, allowed, page)]);
  return <div className="report-stack">
    <Panel title="Сводка по расходам">
      {totals.length ? <Table headings={['Проект', 'Валюта', 'Реклама', 'Комиссии оплаты', 'Прочее', 'Итого']}>
        {totals.map(row => <tr key={`${row.project_id}:${row.currency}`}><th scope="row">{names[row.project_id]}</th>
          <td>{row.currency}</td><td>{format(row.traffic_minor)}</td><td>{format(row.fees_minor)}</td><td>{format(row.other_minor)}</td><td>{format(row.net_minor)}</td></tr>)}
      </Table> : noData}
      <p className="table-note">Суммы в минорных единицах с учётом сторно за выбранный период.</p>
      <a className="secondary button finance-export" href={download('spend', query)}>Скачать сводку CSV</a>
    </Panel>
    <Panel title="Журнал расходов">
      {journal.entries.length ? <Table headings={['Дата UTC', 'Проект', 'Расход', 'Источник', 'Сумма в мин. ед.', 'Действие']}>
        {journal.entries.map(row => <tr key={row.id}><td>{row.spent_on}</td><td>{names[row.project_id]}</td>
          <th scope="row">{row.reverses_id ? 'Сторно' : expenseNames[row.category]}<small>{row.reference ?? row.reverses_id}</small>{row.note && <small>{row.note}</small>}</th>
          <td>{row.source || '—'}{row.campaign && <small>{row.campaign}</small>}</td><td>{format(row.amount_minor)} {row.currency}</td>
          <td>{row.reversed ? 'Сторнирован' : !row.reverses_id && (writable === null || writable.includes(row.project_id)) ? <ExpenseReversal row={row} /> : '—'}</td>
        </tr>)}
      </Table> : noData}
      <Pager path="/finance/spend" query={query} page={page} next={journal.next} />
    </Panel>
  </div>;
}

export async function FinanceReconciliation({ filters, query }: Pick<Options, 'filters' | 'query'>) {
  if (query.get('run') !== '1' || !filters.project) return <Panel title="Сверка с журналом продукта">
    <p>Выберите проект, среду и период до 31 дня. Сверка сопоставит пополнения и возвраты по ID, валюте, сумме, Coins и признаку FTD.</p>
  </Panel>;
  try {
    const data = await reconcile(filters);
    return <div className="report-stack">
      <Panel title="Результат сверки">
        <p>В продукте {format(String(data.productCount))} операций, в центре {format(String(data.centerCount))}. Совпали {format(String(data.summary.match))}.</p>
        {data.byCurrency.length > 0 && <Table headings={['Валюта', 'Пополнено в продукте', 'Пополнено в центре', 'Возвращено в продукте', 'Возвращено в центре']}>
          {data.byCurrency.map(row => <tr key={row.currency}><th scope="row">{row.currency}</th><td>{format(row.product_deposited)}</td><td>{format(row.center_deposited)}</td>
            <td>{format(row.product_refunded)}</td><td>{format(row.center_refunded)}</td></tr>)}
        </Table>}
      </Panel>
      <Panel title={`Расхождения · ${format(String(data.differences.length))}`}>
        {data.differences.length ? <>
          <Table headings={['Операция', 'Причина', 'В продукте', 'В центре', 'Доставка']}>
            {data.differences.slice(0, 100).map(row => <tr key={row.key}><th scope="row">{row.key}</th>
              <td>{labels[row.status]}{row.fields.length > 0 && <small>{row.fields.map(field => labels[field]).join(', ')}</small>}</td>
              <td>{row.product ? `${format(row.product.amount_minor)} ${row.product.currency}` : '—'}</td>
              <td>{row.center ? `${format(row.center.amount_minor)} ${row.center.currency}` : '—'}</td><td>{row.product?.delivery ?? '—'}</td>
            </tr>)}
          </Table>
          {data.differences.length > 100 && <p className="table-note">Показаны первые 100 расхождений. Полный список доступен в CSV.</p>}
          <a className="secondary button finance-export" href={download('reconcile', query)}>Скачать расхождения CSV</a>
        </> : <p>{data.productCount ? 'Расхождений нет.' : 'За выбранный период операций нет.'}</p>}
      </Panel>
    </div>;
  } catch (error) {
    if (!(error instanceof RequestFailure)) throw error;
    return <Panel title="Сверка с журналом продукта"><p className="error" role="alert">{error.message}</p></Panel>;
  }
}
