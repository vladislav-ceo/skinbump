'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { FinanceFilters, SpendEntry } from '../lib/finance';
import type { Project } from '../lib/reports';
import { expenseNames } from '../lib/finance-labels';
import { post } from './forms';

const sample = 'reference,spent_on,category,source,campaign,currency,amount_minor,note\nexp-001,2026-12-19,traffic,partner-a,winter,USD,1500,Кампания';
const todayUTC = () => new Date().toISOString().slice(0, 10);

export function ExpenseEditor({ projects, filters }: { projects: Project[]; filters: FinanceFilters }) {
  const router = useRouter();
  const [mode, setMode] = useState<'manual' | 'csv'>('manual');
  const [csv, setCsv] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [state, setState] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setState('');
    const form = event.currentTarget;
    const { project_id, environment, ...entry } = Object.fromEntries(new FormData(form));
    try {
      const result = await post(mode === 'manual' ? 'staff/finance/expenses' : 'staff/finance/import',
        { project_id, environment, ...(mode === 'manual' ? { entries: [entry] } : { csv }) });
      setState(`Добавлено ${result.created}. Повторных строк ${result.duplicates}.`);
      router.refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось сохранить расход.'); }
    finally { setBusy(false); }
  }

  async function upload(file?: File) {
    if (!file) return;
    if (file.size > 64_000) { setError('Файл должен быть меньше 64 КБ.'); return; }
    try {
      setCsv(await file.text());
      setError('');
    } catch { setError('Не удалось прочитать CSV.'); }
  }

  return <section className="box">
    <h2>Учёт расходов</h2>
    <div className="controls finance-mode" aria-label="Способ ввода">
      <button type="button" disabled={busy} aria-pressed={mode === 'manual'} className={mode === 'manual' ? '' : 'secondary'}
        onClick={() => setMode('manual')}>Один расход</button>
      <button type="button" disabled={busy} aria-pressed={mode === 'csv'} className={mode === 'csv' ? '' : 'secondary'}
        onClick={() => setMode('csv')}>Импорт CSV</button>
    </div>
    <form className="fields" method="post" action={mode === 'manual' ? '/api/staff/finance/expenses' : '/api/staff/finance/import'} onSubmit={submit}>
      <label>Проект<select name="project_id" required defaultValue={filters.project ?? undefined}>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
      <label>Среда<select name="environment" defaultValue={filters.environment}><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
      {mode === 'manual' ? <>
        <label>ID расхода<input name="reference" required maxLength={100} /></label>
        <label>Дата UTC<input name="spent_on" required type="date" defaultValue={todayUTC()} /></label>
        <label>Категория<select name="category">{Object.entries(expenseNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label>Источник<input name="source" maxLength={256} defaultValue={filters.source} /></label>
        <label>Кампания<input name="campaign" maxLength={256} /></label>
        <div className="finance-field-pair">
          <label>Валюта<input name="currency" required pattern="[A-Za-z]{3}" maxLength={3} defaultValue={filters.currency} placeholder="USD" /></label>
          <label>Мин. ед.<input name="amount_minor" inputMode="numeric" required pattern="[1-9][0-9]{0,15}" maxLength={16} placeholder="1500" /></label>
        </div>
        <label>Комментарий<input name="note" maxLength={240} /></label>
      </> : <>
        <label>Файл CSV<input type="file" accept=".csv,text/csv" onChange={event => void upload(event.target.files?.[0])} /></label>
        <label>Содержимое CSV<textarea rows={6} maxLength={64_000} required value={csv} onChange={event => setCsv(event.target.value)} placeholder={sample} /></label>
        <a download="expenses-template.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(sample)}`}>Скачать шаблон CSV</a>
      </>}
      {state && <p role="status">{state}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <button disabled={busy}>{mode === 'manual' ? 'Записать расход' : 'Импортировать'}</button>
    </form>
  </section>;
}

export function ExpenseReversal({ row }: { row: SpendEntry }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await post('staff/finance/reverse', { id: row.id, project_id: row.project_id, environment: row.environment,
        ...Object.fromEntries(new FormData(event.currentTarget)) });
      router.refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось выполнить сторно.'); }
    finally { setBusy(false); }
  }

  return <details><summary>Сторно</summary>
    <form className="fields finance-reversal" method="post" action="/api/staff/finance/reverse" onSubmit={submit}>
      <label>Дата UTC<input type="date" name="spent_on" min={row.spent_on} defaultValue={todayUTC() < row.spent_on ? row.spent_on : todayUTC()} required /></label>
      <label>Причина<input name="reason" minLength={3} maxLength={240} required /></label>
      <button className="secondary" disabled={busy}>Записать сторно</button>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  </details>;
}
