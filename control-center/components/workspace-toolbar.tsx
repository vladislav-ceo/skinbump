'use client';

import { useTransition } from 'react';
import { ChevronDown, FlaskConical, LogOut } from 'lucide-react';
import { useRouter } from 'next/navigation';

export function WorkspaceToolbar({ path, name, projects, project, environment, search, filterable }: {
  path: string; name: string; projects: { id: string; name: string }[]; project: string; environment: string; search: string; filterable: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toUpperCase();
  function update(field: 'project' | 'environment', value: string) {
    const params = new URLSearchParams(search);
    if (value) params.set(field, value);
    else params.delete(field);
    params.delete('page');
    params.delete('run');
    params.delete('assignment');
    start(() => router.push(params.size ? `${path}?${params}` : path));
  }
  return <div className="workspace-toolbar">
    {filterable && <div className="toolbar-filters" aria-label="Контекст отчёта">
      <label className="toolbar-project"><span className="sr-only">Проект в шапке</span>
        <select value={project} disabled={pending} onChange={event => update('project', event.target.value)}>
          <option value="">Все проекты</option>
          {projects.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
      </label>
      <button type="button" role="switch" aria-label="Sandbox" aria-checked={environment === 'sandbox'} className="environment-switch"
        disabled={pending} onClick={() => update('environment', environment === 'sandbox' ? 'production' : 'sandbox')}>
        <FlaskConical size={15} aria-hidden="true" /><span>{environment === 'sandbox' ? 'Sandbox' : 'Production'}</span>
        <span className="switch-track" aria-hidden="true" />
      </button>
    </div>}
    <details className="operator-menu">
      <summary><span className="operator-avatar" aria-hidden="true">{initials}</span><span className="operator-name">{name}</span><ChevronDown size={15} aria-hidden="true" /></summary>
      <form action="/api/session/logout" method="post"><button className="signout"><LogOut size={15} /> Выйти</button></form>
    </details>
  </div>;
}
