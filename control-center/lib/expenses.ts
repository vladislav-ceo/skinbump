import { z } from 'zod';
import { environments, type Staff } from './access';
import { RequestFailure, transaction } from './db';
import { projectId } from './events';

export const expenseCategories = ['traffic', 'payment_fee', 'other'] as const;
export type ExpenseCategory = typeof expenseCategories[number];
export const currencyCode = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
const scope = { project_id: projectId, environment: z.enum(environments) };
const fields = ['reference', 'spent_on', 'category', 'source', 'campaign', 'currency', 'amount_minor', 'note'] as const;
const expense = z.strictObject({
  reference: z.string().trim().min(1).max(100),
  spent_on: z.iso.date(),
  category: z.enum(expenseCategories),
  source: z.string().trim().max(256),
  campaign: z.string().trim().max(256),
  currency: currencyCode,
  amount_minor: z.string().trim().regex(/^[1-9][0-9]{0,15}$/),
  note: z.string().trim().max(240),
});
export const expenseInput = z.strictObject({ ...scope, entries: z.array(expense).min(1).max(100) });
export const importInput = z.strictObject({ ...scope, csv: z.string().min(1).max(64_000) });
export const reversalInput = z.strictObject({ ...scope, id: z.uuid(), spent_on: z.iso.date(), reason: z.string().trim().min(3).max(240) });

function columns(line: string, delimiter: string) {
  const result: string[] = [];
  let index = 0;
  while (index <= line.length) {
    let value = '';
    if (line[index] === '"') {
      index++;
      let ended = false;
      while (index < line.length) {
        if (line[index] !== '"') value += line[index++];
        else if (line[++index] === '"') { value += '"'; index++; }
        else { ended = true; break; }
      }
      if (!ended || (index < line.length && line[index] !== delimiter)) throw new Error('Неверные кавычки.');
    } else {
      while (index < line.length && line[index] !== delimiter) {
        if (line[index] === '"') throw new Error('Неверные кавычки.');
        value += line[index++];
      }
    }
    result.push(value.trim());
    index++;
  }
  return result;
}

export function readExpenseCsv(csv: string) {
  const lines = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const separator = lines[0].includes(';') ? ';' : ',';
  if (lines[0].split(separator).map(field => field.trim().replace(/^"|"$/g, '')).join(',') !== fields.join(',')) {
    throw new RequestFailure(`Заголовок CSV должен быть ${fields.join(',')}`);
  }
  if (lines.length < 2 || lines.length > 101) throw new RequestFailure('В CSV должно быть от 1 до 100 строк расходов.');
  return lines.slice(1).map((line, index) => {
    try {
      const values = columns(line, separator);
      if (values.length !== fields.length) throw new Error('Количество столбцов не совпадает с заголовком.');
      const parsed = expense.safeParse(Object.fromEntries(fields.map((field, column) => [field, values[column]])));
      if (!parsed.success) throw new Error(`Проверьте поле ${String(parsed.error.issues[0]?.path[0])}.`);
      return parsed.data;
    } catch (error) {
      throw new RequestFailure(`Строка ${index + 2}. ${error instanceof Error ? error.message : 'Некорректная запись.'}`);
    }
  });
}

const incoming = `jsonb_to_recordset($3::jsonb) AS i(reference text, spent_on date, category text, source text, campaign text, currency text,
  amount_minor bigint, note text)`;

export async function saveExpenses(data: z.infer<typeof expenseInput>, actor: Staff) {
  if (new Set(data.entries.map(row => row.reference)).size !== data.entries.length) throw new RequestFailure('ID расхода внутри партии должны быть уникальными.');
  const params = [data.project_id, data.environment, JSON.stringify(data.entries)];
  return transaction(async client => {
    const { rows } = await client.query<{ reference: string }>(`INSERT INTO finance_expenses
      (project_id, environment, reference, spent_on, category, source, campaign, currency, amount_minor, note)
      SELECT $1,$2,i.* FROM ${incoming} ORDER BY i.reference
      ON CONFLICT (project_id, environment, reference) DO NOTHING RETURNING reference`, params);
    const { rows: [conflict] } = await client.query<{ reference: string }>(`SELECT e.reference FROM ${incoming}
      JOIN finance_expenses e ON (e.project_id,e.environment,e.reference) = ($1,$2,i.reference)
      WHERE (e.spent_on,e.category,e.source,e.campaign,e.currency,e.amount_minor,e.note)
        IS DISTINCT FROM (i.spent_on,i.category,i.source,i.campaign,i.currency,i.amount_minor,i.note)
      ORDER BY e.reference LIMIT 1`, params);
    if (conflict) throw new RequestFailure(`ID «${conflict.reference}» уже используется для другого расхода. Для исправления выполните сторно.`, 409);
    if (rows.length) await client.query(`INSERT INTO control_audit (project_id, action, details, actor_id)
      VALUES ($1, 'finance.expenses_recorded', $2, $3)`, [data.project_id,
      { environment: data.environment, count: rows.length, references: rows.map(row => row.reference), actor: actor.name }, actor.id]);
    return { created: rows.length, duplicates: data.entries.length - rows.length };
  });
}

export async function reverseExpense(data: z.infer<typeof reversalInput>, actor: Staff) {
  return transaction(async client => {
    const params = [data.project_id, data.environment, data.id, data.spent_on, data.reason];
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO finance_expenses
      (project_id, environment, spent_on, category, source, campaign, currency, amount_minor, note, reverses_id)
      SELECT project_id,environment,$4,category,source,campaign,currency,amount_minor,$5,id FROM finance_expenses
      WHERE project_id=$1 AND environment=$2 AND id=$3 AND reverses_id IS NULL AND spent_on <= $4
      ON CONFLICT (reverses_id) DO NOTHING RETURNING id`, params);
    if (row) {
      await client.query(`INSERT INTO control_audit (project_id, action, details, actor_id) VALUES ($1,'finance.expense_reversed',$2,$3)`,
        [data.project_id, { expense_id: data.id, reversal_id: row.id, reason: data.reason, actor: actor.name, environment: data.environment }, actor.id]);
      return { id: row.id, duplicate: false };
    }
    const { rows: [prior] } = await client.query<{ id: string; same: boolean }>(`SELECT id, (spent_on = $4::date AND note = $5) AS same
      FROM finance_expenses WHERE project_id=$1 AND environment=$2 AND reverses_id=$3`, params);
    if (prior?.same) return { id: prior.id, duplicate: true };
    throw new RequestFailure(prior ? 'Этот расход уже сторнирован.' : 'Сторно доступно для расхода этого проекта и датой его внесения или позже.', 409);
  });
}
