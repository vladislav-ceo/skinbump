'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { Admin } from '../../src/components/admin';
import { AdminRouting } from '../../src/components/admin-routing';
import { RoundDetails } from '../../src/components/round-details';
import { NotificationToasts, useNotifications } from '../../src/components/notifications';
import type { Run } from '../../src/components/ui';
import { operationTabs } from '../lib/sections';

export function Operations({ project, section, round, writable }: { project: string; section: string; round?: string; writable: boolean }) {
  const base = `/projects/${project}/workspace`;
  const api = `/api/staff/projects/${project}/ops`;
  const assets = `/api/staff/projects/${project}/assets`;
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const lock = useRef(false);
  const retry = useRef<{ data: string; key: string } | null>(null);
  const inbox = useNotifications({ owner: project, persisted: false, revision: refresh, paused: false, pauseRef: lock });
  const run: Run = async <T extends object>(input: Record<string, unknown>, message?: string) => {
    if (lock.current || !writable) return null;
    lock.current = true;
    setBusy(true);
    const data = JSON.stringify(input);
    const key = retry.current?.data === data ? retry.current.key : crypto.randomUUID();
    retry.current = { data, key };
    try {
      const response = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, key }) });
      const result = await response.json();
      if (!response.ok) {
        if (response.status < 500) retry.current = null;
        throw new Error(result.error ?? 'Сервис проекта недоступен.');
      }
      retry.current = null;
      setRefresh(value => value + 1);
      if (message) inbox.publish({ category: 'system', tone: 'success', title: message });
      return result as T;
    } catch (error) {
      inbox.publish({ category: 'system', tone: 'error', title: 'Операция проекта не выполнена', detail: error instanceof Error ? error.message : '' });
      return null;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return <AdminRouting.Provider value={{ base, api, assets }}>
    <nav className="project-tabs" aria-label="Операции проекта">{operationTabs.map(([part, title]) => <Link key={part}
      href={base + part} aria-current={section === part || Boolean(part && section.startsWith(part + '/')) ? 'page' : undefined}>{title}</Link>)}</nav>
    {!writable && <p className="readonly-badge">Доступ на просмотр</p>}
    <div className="operations">
      {round ? <RoundDetails key={round} id={round} admin /> : <Admin key={section} path={`admin${section}`} refresh={refresh} run={run} busy={busy || !writable} />}
    </div>
    <NotificationToasts entries={inbox.toasts} dismiss={inbox.dismiss} />
  </AdminRouting.Provider>;
}
