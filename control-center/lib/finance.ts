import { z } from 'zod';
import type { Environment } from './access';
import { contactProduct } from './connectors';
import { database, RequestFailure } from './db';
import { currencyCode, type ExpenseCategory } from './expenses';
import { filtersFrom } from './reports';

export type FinanceFilters = ReturnType<typeof financeFilters>;
export const financeKinds = ['deposits', 'spend'] as const;
export type FinanceKind = typeof financeKinds[number];

export function financeFilters(params: URLSearchParams, project?: string, environment?: Environment) {
  const code = params.get('currency')?.trim();
  const parsed = currencyCode.safeParse(code || undefined);
  if (code && !parsed.success) throw new RequestFailure('Введите трёхбуквенный код валюты.');
  return { ...filtersFrom(params, project, environment), currency: parsed.data ?? '' };
}

const args = (f: FinanceFilters, allowed: string[] | null) => [f.environment, f.from, f.to, f.project, f.source, allowed, f.currency];
const common = `environment = $1 AND ($4::text IS NULL OR project_id = $4)
  AND ($6::text[] IS NULL OR project_id = ANY($6)) AND ($7 = '' OR currency = $7)`;
const paymentFilter = `${common} AND occurred_at >= ($2::date::timestamp AT TIME ZONE 'UTC')
  AND occurred_at < (($3::date + 1)::timestamp AT TIME ZONE 'UTC') AND ($5 = '' OR attribution->>'utm_source' = $5)`;
const expenseFilter = `${common} AND spent_on BETWEEN $2::date AND $3::date AND ($5 = '' OR source = $5)`;
const signedAmount = `CASE WHEN reverses_id IS NULL THEN amount_minor ELSE -amount_minor END`;

export type DepositTotal = { project_id: string; currency: string; deposits: string; refunds: string; ftd: string;
  deposited_minor: string; refunded_minor: string; net_minor: string };
export type SpendTotal = { project_id: string; currency: string; traffic_minor: string; fees_minor: string; other_minor: string; net_minor: string };
export type PaymentEntry = { project_id: string; event_id: string; payment_id: string; kind: 'deposit' | 'refund'; occurred_at: Date;
  currency: string; amount_minor: string; source: string | null; method: string | null };
export type SpendEntry = { id: string; project_id: string; environment: Environment; reference: string | null; spent_on: string; category: ExpenseCategory;
  source: string; campaign: string; currency: string; amount_minor: string; note: string; reverses_id: string | null; reversed: boolean };
export type Cohort = { project_id: string; currency: string; week: string; users: string; observed_7: string; observed_30: string;
  repeats_7: string; repeats_30: string; net_7_minor: string | null; net_30_minor: string | null };

export async function depositTotals(filters: FinanceFilters, allowed: string[] | null) {
  return (await database().query<DepositTotal>(`SELECT project_id,currency,
    count(*) FILTER (WHERE event_type='payment.completed')::text AS deposits,
    count(*) FILTER (WHERE event_type='payment.refunded')::text AS refunds,
    count(*) FILTER (WHERE event_type='deposit.first')::text AS ftd,
    COALESCE(sum(amount_minor) FILTER (WHERE event_type='payment.completed'),0)::text AS deposited_minor,
    COALESCE(sum(amount_minor) FILTER (WHERE event_type='payment.refunded'),0)::text AS refunded_minor,
    sum(CASE event_type WHEN 'payment.completed' THEN amount_minor WHEN 'payment.refunded' THEN -amount_minor ELSE 0 END)::text AS net_minor
    FROM project_events WHERE ${paymentFilter} AND event_type IN ('payment.completed','payment.refunded','deposit.first')
    GROUP BY project_id,currency ORDER BY project_id,currency`, args(filters, allowed))).rows;
}

export async function spendTotals(filters: FinanceFilters, allowed: string[] | null) {
  return (await database().query<SpendTotal>(`SELECT project_id,currency,
    COALESCE(sum(${signedAmount}) FILTER (WHERE category='traffic'),0)::text AS traffic_minor,
    COALESCE(sum(${signedAmount}) FILTER (WHERE category='payment_fee'),0)::text AS fees_minor,
    COALESCE(sum(${signedAmount}) FILTER (WHERE category='other'),0)::text AS other_minor,
    sum(${signedAmount})::text AS net_minor FROM finance_expenses WHERE ${expenseFilter}
    GROUP BY project_id,currency ORDER BY project_id,currency`, args(filters, allowed))).rows;
}

export async function depositPage(filters: FinanceFilters, allowed: string[] | null, page: number) {
  const { rows } = await database().query<PaymentEntry>(`SELECT project_id,event_id,transaction_id AS payment_id,occurred_at,currency,
    amount_minor::text,attribution->>'utm_source' AS source,COALESCE(data->>'method_id',data->>'method') AS method,
    CASE WHEN event_type='payment.completed' THEN 'deposit' ELSE 'refund' END AS kind
    FROM project_events WHERE ${paymentFilter} AND event_type IN ('payment.completed','payment.refunded')
    ORDER BY occurred_at DESC,project_id,event_id DESC LIMIT 51 OFFSET $8`, [...args(filters, allowed), (page - 1) * 50]);
  return { entries: rows.slice(0, 50), next: rows.length > 50 };
}

export async function spendPage(filters: FinanceFilters, allowed: string[] | null, page: number) {
  const { rows } = await database().query<SpendEntry>(`WITH entries AS (
    SELECT id,project_id,environment,reference,spent_on::text,category,source,campaign,currency,(${signedAmount})::text AS amount_minor,note,
      reverses_id,created_at FROM finance_expenses WHERE ${expenseFilter}
    ORDER BY spent_on DESC, created_at DESC, id DESC LIMIT 51 OFFSET $8
  ) SELECT entries.*, EXISTS (SELECT 1 FROM finance_expenses reversal WHERE reversal.reverses_id = entries.id) AS reversed
    FROM entries ORDER BY spent_on DESC, created_at DESC, id DESC`,
  [...args(filters, allowed), (page - 1) * 50]);
  return { entries: rows.slice(0, 50), next: rows.length > 50 };
}

export async function financeCohorts(filters: FinanceFilters, allowed: string[] | null) {
  const { rows } = await database().query<Cohort>(`WITH first_deposits AS (
    SELECT project_id,environment,user_id,transaction_id,currency,occurred_at,
      date_trunc('week',occurred_at AT TIME ZONE 'UTC')::date::text AS week,
      occurred_at + interval '168 hours' AS until_7, occurred_at + interval '720 hours' AS until_30
    FROM project_events WHERE ${paymentFilter} AND event_type='deposit.first' AND user_id IS NOT NULL
  ), activity AS (
    SELECT f.*, flow.repeat_7, flow.repeat_30, flow.net_7, flow.net_30 FROM first_deposits f
    CROSS JOIN LATERAL (
      SELECT
        bool_or(p.event_type='payment.completed' AND p.transaction_id <> f.transaction_id AND p.occurred_at < f.until_7) AS repeat_7,
        bool_or(p.event_type='payment.completed' AND p.transaction_id <> f.transaction_id) AS repeat_30,
        COALESCE(sum(CASE WHEN p.event_type='payment.completed' THEN p.amount_minor ELSE -p.amount_minor END)
          FILTER (WHERE p.currency=f.currency AND p.occurred_at < f.until_7),0) AS net_7,
        COALESCE(sum(CASE WHEN p.event_type='payment.completed' THEN p.amount_minor ELSE -p.amount_minor END)
          FILTER (WHERE p.currency=f.currency),0) AS net_30
      FROM project_events p WHERE (p.project_id,p.environment,p.user_id) = (f.project_id,f.environment,f.user_id)
        AND p.event_type IN ('payment.completed','payment.refunded') AND p.occurred_at >= f.occurred_at AND p.occurred_at < f.until_30
    ) flow
  )
  SELECT project_id,currency,week,count(*)::text AS users,
    count(*) FILTER (WHERE until_7 <= now())::text AS observed_7,
    count(*) FILTER (WHERE until_30 <= now())::text AS observed_30,
    count(*) FILTER (WHERE until_7 <= now() AND repeat_7)::text AS repeats_7,
    count(*) FILTER (WHERE until_30 <= now() AND repeat_30)::text AS repeats_30,
    sum(net_7) FILTER (WHERE until_7 <= now())::text AS net_7_minor,
    sum(net_30) FILTER (WHERE until_30 <= now())::text AS net_30_minor
  FROM activity GROUP BY project_id,currency,week ORDER BY week DESC,project_id,currency`, args(filters, allowed));
  return rows;
}

const movement = z.object({
  payment_id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/), kind: z.enum(['deposit', 'refund']), currency: currencyCode,
  amount_minor: z.string().regex(/^[0-9]+$/), coins: z.string().regex(/^[0-9]+$/).nullable(),
  occurred_at: z.iso.datetime({ offset: true }), first: z.boolean(),
  delivery: z.enum(['pending', 'retry', 'sent', 'failed']).nullable().optional(),
});
type Movement = z.infer<typeof movement>;
const sourceResponse = z.object({ environment: z.enum(['sandbox','production']), from: z.iso.date(), to: z.iso.date(), entries: z.array(movement).max(5000) });
type Status = 'match' | 'missing_center' | 'missing_product' | 'missing_ledger' | 'mismatch';
type Difference = { key: string; status: Exclude<Status, 'match'>; fields: string[]; product: Movement | null; center: Movement | null };

export async function reconcile(filters: FinanceFilters) {
  if (!filters.project) throw new RequestFailure('Выберите один проект для сверки.');
  if (filters.currency || filters.source) throw new RequestFailure('Для сверки используются проект, среда и период.');
  if ((Date.parse(filters.to) - Date.parse(filters.from)) / 86_400_000 > 30) throw new RequestFailure('Сократите период сверки до 31 дня.');
  const search = new URLSearchParams({ from: filters.from, to: filters.to, environment: filters.environment });
  const { rows: entries } = await database().query<Movement>(`SELECT e.transaction_id AS payment_id,
    CASE WHEN e.event_type='payment.completed' THEN 'deposit' ELSE 'refund' END AS kind,
    e.currency, e.amount_minor::text, e.data->>'coins' AS coins, e.occurred_at,
    (e.event_type='payment.completed' AND EXISTS (SELECT 1 FROM project_events f
      WHERE f.project_id=e.project_id AND f.environment=e.environment AND f.transaction_id=e.transaction_id AND f.event_type='deposit.first')) AS first
    FROM project_events e WHERE e.project_id=$1 AND e.environment=$2
      AND e.occurred_at >= ($3::date::timestamp AT TIME ZONE 'UTC') AND e.occurred_at < (($4::date + 1)::timestamp AT TIME ZONE 'UTC')
      AND e.event_type IN ('payment.completed','payment.refunded') LIMIT 5001`, [filters.project, filters.environment, filters.from, filters.to]);
  if (entries.length > 5000) throw new RequestFailure('В интервале больше 5 000 операций. Сократите период сверки.', 422);
  const response = await contactProduct(filters.project, `/api/control/v1/admin/finance?${search}`);
  if (response.status === 409) throw new RequestFailure('Подключённый сервер проекта обслуживает другую среду.', 409);
  if (response.status === 422) throw new RequestFailure('Сократите период. В журнале продукта больше 5 000 операций.', 422);
  if (!response.ok) throw new RequestFailure('Сервер проекта не предоставил платёжный журнал.', 502);
  const raw = await response.json().catch(() => null);
  const found = sourceResponse.safeParse(raw);
  if (!found.success || found.data.from !== filters.from || found.data.to !== filters.to || found.data.environment !== filters.environment) {
    throw new RequestFailure('Сервер проекта вернул некорректный платёжный журнал.', 502);
  }
  const key = (row: Movement) => `${row.kind}:${row.payment_id}`;
  const productRows = new Map(found.data.entries.map(row => [key(row), row]));
  const centerRows = new Map(entries.map(row => [key(row), row]));
  if (productRows.size !== found.data.entries.length) throw new RequestFailure('В журнале продукта повторяется ID операции.', 502);
  const summary: Record<Status, number> = { match: 0, missing_center: 0, missing_product: 0, missing_ledger: 0, mismatch: 0 };
  const differences: Difference[] = [];
  const amounts = new Map<string, { product_deposited: bigint; product_refunded: bigint; center_deposited: bigint; center_refunded: bigint }>();
  for (const [side, movements] of [['product', productRows.values()], ['center', centerRows.values()]] as const) {
    for (const item of movements) {
      const total = amounts.get(item.currency) ?? { product_deposited: 0n, product_refunded: 0n, center_deposited: 0n, center_refunded: 0n };
      const column = `${side}_${item.kind === 'deposit' ? 'deposited' : 'refunded'}` as const;
      total[column] += BigInt(item.amount_minor);
      amounts.set(item.currency, total);
    }
  }
  for (const id of new Set([...productRows.keys(), ...centerRows.keys()])) {
    const product = productRows.get(id) ?? null;
    const center = centerRows.get(id) ?? null;
    const fields = product && center ? (['currency', 'amount_minor', 'coins', 'first'] as const).filter(field => product[field] !== center[field]) : [];
    const status = !product ? 'missing_product' : product.coins === null ? 'missing_ledger' : !center ? 'missing_center' : fields.length ? 'mismatch' : 'match';
    summary[status]++;
    if (status !== 'match') differences.push({ key: id, product, center, status, fields });
  }
  differences.sort((a, b) => a.key.localeCompare(b.key));
  const byCurrency = [...amounts].sort(([a], [b]) => a.localeCompare(b)).map(([currency, row]) => ({ currency,
    product_deposited: String(row.product_deposited), product_refunded: String(row.product_refunded),
    center_deposited: String(row.center_deposited), center_refunded: String(row.center_refunded) }));
  return { summary, productCount: productRows.size, centerCount: centerRows.size, differences, byCurrency };
}

export function financeCsv(rows: (DepositTotal | SpendTotal)[], kind: FinanceKind) {
  const csv = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const headers = kind === 'deposits'
    ? ['project_id', 'currency', 'deposits', 'refunds', 'ftd', 'deposited_minor', 'refunded_minor', 'net_minor']
    : ['project_id', 'currency', 'traffic_minor', 'fees_minor', 'other_minor', 'net_minor'];
  const lines = rows.map(row => headers.map(key => csv((row as Record<string, string>)[key] ?? '')).join(','));
  return '\uFEFF' + [headers.join(','), ...lines].join('\r\n') + '\r\n';
}

export function reconciliationCsv(report: Awaited<ReturnType<typeof reconcile>>) {
  const columns = ['status', 'payment_id', 'kind', 'fields', 'product_currency', 'product_amount_minor', 'product_coins', 'product_ftd',
    'center_currency', 'center_amount_minor', 'center_coins', 'center_ftd', 'delivery'];
  const values = (movement: Movement | null) => [movement?.currency, movement?.amount_minor, movement?.coins, movement?.first];
  const rows = report.differences.map(row => {
    const payment = row.product ?? row.center;
    return [row.status, payment?.payment_id, payment?.kind, row.fields.join(' '), ...values(row.product), ...values(row.center), row.product?.delivery]
      .map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',');
  });
  return '\uFEFF' + [columns.join(','), ...rows].join('\r\n') + '\r\n';
}
