'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { post } from './forms';
import type { Project } from '../lib/reports';

export type Member = { id: string; name: string; revoked_at: string | null };
export type Method = { id: string; name: string; kind: 'mir' | 'sbp' | 'crypto' };
export type MethodAssignment = { project_id: string; method_id: string; environment: string; enabled: boolean; priority: number };

export function SettingsForm({ title, button, path, body, children, onSaved }: {
  title: string; button: string; path: string; body?: (values: Record<string, FormDataEntryValue>, form: FormData) => object; children: ReactNode;
  onSaved?: (result: { id?: string; secret?: string }, values: FormData) => void;
}) {
  const router = useRouter();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setSecret('');
    setError('');
    setMessage('');
    try {
      const fields = Object.fromEntries(values);
      const result = await post(path, body ? body(fields, values) : fields);
      if (result.secret) setSecret(result.secret);
      else setMessage('Сохранено.');
      onSaved?.(result, values);
      router.refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Операция не выполнена.'); }
    finally { setBusy(false); }
  }
  return <form className="box fields" action={`/api/${path}`} method="post" onSubmit={submit}>
    <h2>{title}</h2>{children}
    {error && <p className="error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {secret && <label className="secret">Код входа сотрудника. Сохраните его.<input value={secret} readOnly onFocus={event => event.target.select()} /></label>}
    <button disabled={busy}>{button}</button>
  </form>;
}

export function ProjectSelect({ projects, selected }: { projects: Project[]; selected?: string }) {
  return <label>Проект<select name="project_id" defaultValue={selected} required>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>;
}

function RoleSelect({ removable = false }: { removable?: boolean }) {
  return <label>Роль<select name="role"><option value="viewer">Просмотр</option><option value="operator">Оператор</option>
    {removable && <option value="remove">Снять доступ</option>}</select></label>;
}

export function CreateStaff({ projects }: { projects: Project[] }) {
  return <SettingsForm title="Добавить сотрудника" button="Выдать личный код" path="staff/accounts">
    <label>Имя<input name="name" required minLength={2} maxLength={100} /></label><ProjectSelect projects={projects} /><RoleSelect />
  </SettingsForm>;
}

export function AssignStaff({ projects, staff }: { projects: Project[]; staff: Member[] }) {
  return <SettingsForm title="Доступ к проекту" button="Сохранить права" path="staff/accounts/access">
    <label>Сотрудник<select name="staff_id" required>{staff.filter(member => !member.revoked_at)
      .map(member => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>
    <ProjectSelect projects={projects} /><RoleSelect removable />
  </SettingsForm>;
}

export function RevokeStaff({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function revoke() {
    setBusy(true);
    try { await post('staff/accounts/revoke', { id }); router.refresh(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Операция не выполнена.'); }
    finally { setBusy(false); }
  }
  return <><button className="secondary" disabled={busy} onClick={() => void revoke()}>Отозвать доступ</button>{error && <small role="alert">{error}</small>}</>;
}

export function CreateMethod() {
  return <SettingsForm title="Добавить метод" button="Создать метод" path="staff/payment-methods">
    <label>ID метода<input name="id" required pattern="[a-z0-9][a-z0-9\-]{1,47}" maxLength={48} /></label>
    <label>Название на витрине<input name="name" required minLength={2} maxLength={100} /></label>
    <label>Тип Sandbox<select name="kind"><option value="mir">Карты МИР</option><option value="sbp">СБП</option><option value="crypto">Crypto</option></select></label>
  </SettingsForm>;
}

export function AssignMethod({ projects, methods, project, environment, assignment }: {
  projects: Project[]; methods: Method[]; project?: string; environment: string; assignment?: MethodAssignment;
}) {
  return <SettingsForm title={assignment ? 'Настройки метода' : 'Назначить метод проекту'}
    button={assignment ? 'Сохранить настройки' : 'Опубликовать'} path="staff/payment-assignments"
    body={values => ({ ...values, enabled: values.enabled === 'on', priority: Number(values.priority) })}>
    <ProjectSelect projects={projects} selected={project} />
    <label>Метод<select name="method_id" defaultValue={assignment?.method_id} required>{methods.map(method => <option key={method.id} value={method.id}>{method.name}</option>)}</select></label>
    <label>Среда<select name="environment" defaultValue={environment}><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
    <label>Порядок показа<input name="priority" type="number" min={0} max={999} defaultValue={assignment?.priority ?? 0} required /></label>
    <label className="check-field"><input name="enabled" type="checkbox" defaultChecked={assignment?.enabled ?? true} /> Доступен на витрине</label>
  </SettingsForm>;
}
