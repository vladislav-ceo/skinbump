'use client';

import { useState, type FormEvent } from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import type { Project } from '../lib/reports';

export async function post(path: string, body: object) {
  const response = await fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Панель временно недоступна.');
  return result;
}

export function Login({ path, invalid }: { path: string; invalid: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(invalid ? 'Проверьте код демо-доступа.' : '');
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get('code');
    setBusy(true);
    setError('');
    try { await post('session', { code }); router.refresh(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось войти.'); }
    finally { setBusy(false); }
  }
  return <main className="login">
    <form className="box fields" action="/api/session" method="post" onSubmit={login}>
      <div className="login-brand"><Image src="/brand/logo.png" alt="GameLab" width={2173} height={724} sizes="200px" /></div>
      <h1>Панель контроля данных проектов</h1>
      <input type="hidden" name="return_to" value={path} />
      <label>Код доступа<input type="password" name="code" autoComplete="current-password" required maxLength={256} /></label>
      {error && <p role="alert" className="error">{error}</p>}
      <button disabled={busy}>Войти</button>
    </form>
  </main>;
}

export function ProjectForm({ project }: { project?: Project }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true);
    setError('');
    try {
      await post(project ? 'staff/projects/update' : 'staff/projects', { id: fields.get('id'), name: fields.get('name'), game: fields.get('game'),
        offer_url: fields.get('offer_url') || null, operations_url: null });
      if (!project) form.reset();
      router.refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось создать проект.'); }
    finally { setBusy(false); }
  }
  return <form className="box fields" action="/api/staff/projects" method="post" onSubmit={create}>
    <h2>{project ? 'Настройки проекта' : 'Подключить проект'}</h2>
    <label>ID проекта<input name="id" required pattern="[a-z0-9][a-z0-9\-]{1,47}" maxLength={48} defaultValue={project?.id} readOnly={Boolean(project)} /></label>
    <label>Название<input name="name" required minLength={2} maxLength={100} defaultValue={project?.name} /></label>
    <label>Игра или направление<input name="game" required minLength={2} maxLength={100} defaultValue={project?.game} /></label>
    <label>Адрес витрины<input name="offer_url" type="url" defaultValue={project?.offer_url ?? ''} /></label>
    {error && <p role="alert" className="error">{error}</p>}
    <button disabled={busy}>{project ? 'Сохранить настройки' : 'Добавить проект'}</button>
  </form>;
}

export function KeyForm({ projects }: { projects: Project[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [secret, setSecret] = useState('');
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true);
    setError('');
    setSecret('');
    try {
      const result = await post('staff/keys', Object.fromEntries(fields));
      setSecret(result.secret);
      form.reset();
      router.refresh();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось создать ключ.'); }
    finally { setBusy(false); }
  }
  return <form className="box fields" action="/api/staff/keys" method="post" onSubmit={create}>
    <h2>Выпустить ключ</h2>
    <label>Проект<select name="project_id" required>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
    <label>Назначение<select name="scope"><option value="ingest">Приём событий</option><option value="report">Чтение отчётов</option>
      <option value="config">Чтение настроек оплаты</option><option value="finance">Чтение финансов</option></select></label>
    <label>Среда<select name="environment"><option value="sandbox">Sandbox</option><option value="production">Production</option></select></label>
    <label>Название подключения<input name="name" required minLength={2} maxLength={100} /></label>
    {error && <p role="alert" className="error">{error}</p>}
    {secret && <label className="secret">Сохраните ключ. Он показан один раз.<input value={secret} readOnly onFocus={event => event.target.select()} /></label>}
    <button disabled={busy}>Создать ключ</button>
  </form>;
}

export function RevokeKey({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function revoke() {
    setBusy(true);
    try { await post('staff/keys/revoke', { id }); router.refresh(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось отозвать ключ.'); }
    finally { setBusy(false); }
  }
  return <><button className="secondary" disabled={busy} onClick={() => void revoke()}>Отозвать</button>{error && <p role="alert" className="error">{error}</p>}</>;
}
