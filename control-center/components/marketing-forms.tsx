'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { Project } from '../lib/reports';
import { post } from './forms';
import { ProjectSelect, SettingsForm } from './settings-forms';

const codeLabels = { reg: 'REG', ftd: 'FTD', rd: 'RD', refund: 'Возврат' };
const eventOption = () => <label>Конверсия<select name="code">{Object.entries(codeLabels).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>;
const environment = () => <label>Среда<select name="environment"><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>;

export function TrackingLink({ projects }: { projects: Project[] }) {
  const [link, setLink] = useState('');
  const available = projects.filter(project => project.offer_url);
  if (!available.length) return null;

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const project = available.find(item => item.id === form.get('project_id'));
    if (!project?.offer_url) return;
    const url = new URL(project.offer_url);
    for (const name of ['utm_source', 'utm_campaign', 'subid']) {
      const value = String(form.get(name) ?? '').trim();
      if (value) url.searchParams.set(name, value);
      else url.searchParams.delete(name);
    }
    setLink(url.href);
  }
  return <form className="box fields" method="get" onSubmit={create}>
    <h2>Ссылка на витрину</h2><ProjectSelect projects={available} />
    <label>Источник<input name="utm_source" required maxLength={256} /></label>
    <label>Кампания<input name="utm_campaign" maxLength={256} /></label>
    <label>Click ID трекера<input name="subid" maxLength={256} /></label>
    <button>Собрать ссылку</button>
    {link && <label>Готовая ссылка<input value={link} readOnly onFocus={event => event.target.select()} /></label>}
  </form>;
}

export function RuleForm({ projects }: { projects: Project[] }) {
  return <SettingsForm title="Опубликовать правило" button="Сохранить правило" path="staff/conversion-rules"
    body={fields => ({ ...fields, enabled: fields.enabled === 'on' })}>
    <ProjectSelect projects={projects} />{environment()}{eventOption()}
    <label>Атрибуция<select name="attribution_model"><option value="last_non_direct">Последнее непрямое касание</option>
      <option value="first_touch">Первое касание</option></select></label>
    <label className="check-field"><input name="enabled" type="checkbox" defaultChecked /> Создавать конверсии</label>
  </SettingsForm>;
}

export function PostbackForm({ projects, targets }: { projects: Project[]; targets: string[] }) {
  if (!targets.length) return <section className="box"><h2>Получатели постбэков</h2><p className="empty">Добавьте получателя в конфигурацию сервера панели, чтобы создать маршрут.</p></section>;
  return <SettingsForm title="Новый маршрут" button="Подключить" path="staff/postbacks"
    body={fields => ({ ...fields, include_amount: fields.include_amount === 'on' })}>
    <ProjectSelect projects={projects} />{environment()}
    <label>Название<input name="name" minLength={2} maxLength={100} required /></label>
    <label>Получатель<select name="target" required>{targets.map(alias => <option key={alias} value={alias}>{alias}</option>)}</select></label>
    {eventOption()}<label>Только источник<input name="source" maxLength={256} placeholder="Любой источник" /></label>
    <label className="check-field"><input name="include_amount" type="checkbox" /> Передавать сумму и валюту</label>
  </SettingsForm>;
}

export function PostbackAction({ id, enabled }: { id: string; enabled?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit() {
    setBusy(true);
    setError('');
    try {
      if (enabled === undefined) await post('staff/postbacks/retry', { id });
      else await post('staff/postbacks/status', { id, enabled: !enabled });
      router.refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Операция не выполнена.'); }
    finally { setBusy(false); }
  }
  return <><button className="secondary" type="button" disabled={busy} onClick={() => void submit()}>
    {enabled === undefined ? 'Повторить' : enabled ? 'Выключить' : 'Включить'}
  </button>{error && <small role="alert">{error}</small>}</>;
}
