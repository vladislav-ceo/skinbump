'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import Link from 'next/link';
import { Bell, Check, CircleAlert, CircleX, Coins, Gift, Info, Package, Shield, Timer, X, Zap } from 'lucide-react';
import type { NotificationCategory, NotificationEntry, NotificationInbox, NotificationMessage } from '@/lib/notifications';

const categoryIcon = { payment: Coins, round: Zap, inventory: Package, bonus: Gift, account: Shield, system: Bell } satisfies Record<NotificationCategory, typeof Bell>;
const toneIcon = { success: Check, error: CircleX, warning: CircleAlert, info: Info, pending: Timer };
const toastCount = 3;

type ScopedEntries = { owner: string; entries: NotificationEntry[] };
function withEntries(current: ScopedEntries | undefined, owner: string, entries: NotificationEntry[], limit: number): ScopedEntries {
  const currentEntries = current?.owner === owner ? current.entries : [];
  return { owner, entries: [...entries, ...currentEntries].slice(0, limit) };
}

export function useNotifications({ owner, persisted, revision, paused, pauseRef }: {
  owner: string; persisted: boolean; revision: number; paused: boolean; pauseRef: RefObject<boolean>;
}) {
  const [remote, setRemote] = useState<{ owner: string; box: NotificationInbox }>();
  const [local, setLocal] = useState<ScopedEntries>();
  const [toasts, setToasts] = useState<ScopedEntries>();
  const [failed, setFailed] = useState('');
  const reading = useRef(false);
  const serial = useRef(0);
  const delivered = useRef<{ owner: string; ids: Set<string> }>(undefined);

  const accept = useCallback((box: NotificationInbox) => {
    const key = `skinbump:notifications:${owner}`;
    if (delivered.current?.owner !== owner) {
      let saved: string | null = null;
      try { saved = sessionStorage.getItem(key); } catch { /* The inbox still works without browser storage. */ }
      const recentlySignedIn = box.entries.filter(entry => entry.category === 'account' && entry.title === 'Вход в аккаунт'
        && !entry.read_at && Date.now() - Date.parse(entry.created_at) < 15_000);
      const ids = saved === null
        ? new Set(box.entries.filter(entry => !recentlySignedIn.includes(entry)).map(entry => entry.id))
        : new Set(saved.split(','));
      delivered.current = { owner, ids };
    }
    const deliveredIds = delivered.current.ids;
    const fresh = box.entries.filter(entry => !entry.read_at && !deliveredIds.has(entry.id)).slice(0, toastCount);
    for (const entry of box.entries) deliveredIds.add(entry.id);
    const recentIds = [...deliveredIds].slice(-180);
    delivered.current.ids = new Set(recentIds);
    try { sessionStorage.setItem(key, recentIds.join(',')); } catch { /* Delivery is still deduplicated in memory. */ }
    setRemote({ owner, box });
    if (fresh.length) setToasts(current => withEntries(current, owner, fresh, toastCount));
  }, [owner]);

  useEffect(() => {
    if (!persisted || paused) return;
    const controller = new AbortController();
    let loading = false;
    async function refresh() {
      if (loading || reading.current || pauseRef.current || document.visibilityState === 'hidden') return;
      loading = true;
      const current = serial.current;
      try {
        const response = await fetch('/api/notifications', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Inbox unavailable');
        const next: NotificationInbox = await response.json();
        if (!controller.signal.aborted && !pauseRef.current && serial.current === current) { accept(next); setFailed(''); }
      } catch {
        if (!controller.signal.aborted && serial.current === current) setFailed(owner);
      } finally { loading = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 6000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort(); window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [accept, owner, pauseRef, paused, persisted, revision]);

  const publish = useCallback((message: NotificationMessage) => {
    const entry = { ...message, id: window.crypto.randomUUID(), created_at: new Date().toISOString(), read_at: null };
    setLocal(current => withEntries(current, owner, [entry], 30));
    setToasts(current => withEntries(current, owner, [entry], toastCount));
  }, [owner]);

  const dismiss = useCallback((id: string) => {
    setToasts(current => current ? { ...current, entries: current.entries.filter(entry => entry.id !== id) } : current);
  }, []);

  const box = persisted && remote?.owner === owner ? remote.box : undefined;
  const localEntries = local?.owner === owner ? local.entries : [];
  const localUnread = localEntries.filter(entry => !entry.read_at);
  const sorted = (entries: NotificationEntry[]) => [...entries].sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));

  async function markRead(id?: string) {
    const unread = box?.unreadEntries.some(entry => entry.id === id);
    if (local?.owner === owner) {
      const readAt = new Date().toISOString();
      setLocal(current => current?.owner === owner ? { owner, entries: current.entries.map(entry =>
        (!id || entry.id === id) && !entry.read_at ? { ...entry, read_at: readAt } : entry) } : current);
    }
    if (!box || (id ? !unread : !box.unread) || reading.current || pauseRef.current) return;
    const current = ++serial.current;
    reading.current = true;
    try {
      const response = await fetch('/api/notifications', { method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-Upgrader-Request': '1',
      }, body: JSON.stringify(id ? { id } : { through: box.asOf }) });
      if (!response.ok) throw new Error('Inbox unavailable');
      const next: NotificationInbox = await response.json();
      if (serial.current === current && !pauseRef.current) { accept(next); setFailed(''); }
    } catch { setFailed(owner); }
    finally { reading.current = false; }
  }

  return { entries: sorted([...(box?.entries ?? []), ...localEntries]), unreadEntries: sorted([...(box?.unreadEntries ?? []), ...localUnread]),
    unread: (box?.unread ?? 0) + localUnread.length, failed: failed === owner, markRead, publish, dismiss,
    toasts: toasts?.owner === owner ? toasts.entries : [] };
}

type Inbox = Pick<ReturnType<typeof useNotifications>, 'entries' | 'unreadEntries' | 'unread' | 'failed' | 'markRead'>;

const relative = new Intl.RelativeTimeFormat('ru', { numeric: 'auto' });
function entryTime(createdAt: string) {
  const minutes = Math.floor((Date.now() - Date.parse(createdAt)) / 60_000);
  if (minutes <= 0) return 'только что';
  if (minutes < 60) return relative.format(-minutes, 'minute');
  if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), 'hour');
  return new Date(createdAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

export function NotificationBell({ inbox }: { inbox: Inbox }) {
  const [open, setOpen] = useState(false);
  const [onlyNew, setOnlyNew] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) { if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false); }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      if (root.current?.contains(document.activeElement)) trigger.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);

  const entries = onlyNew ? inbox.unreadEntries : inbox.entries;
  return <div className="notification-menu" ref={root}>
    <button type="button" ref={trigger} className="notification-bell" aria-label={inbox.unread ? `Уведомления, новых ${inbox.unread}` : 'Уведомления'}
      aria-expanded={open} aria-controls={open ? 'notification-panel' : undefined} onClick={() => setOpen(value => !value)}>
      <Bell size={20} aria-hidden="true" />{inbox.unread > 0 && <span className="notification-dot" aria-hidden="true" />}
    </button>
    {open && <section className="notification-panel" id="notification-panel" aria-labelledby="notification-title">
      <div className="notification-head"><h2 id="notification-title">Уведомления</h2>
        <button type="button" className="notification-mark" disabled={!inbox.unread} onClick={() => void inbox.markRead()}>Прочитать все</button></div>
      <div className="notification-tabs" role="group" aria-label="Фильтр уведомлений">
        <button type="button" aria-pressed={!onlyNew} onClick={() => setOnlyNew(false)}>Все</button>
        <button type="button" aria-pressed={onlyNew} onClick={() => setOnlyNew(true)}>Новые{inbox.unread > 0 && <> · {inbox.unread > 99 ? '99+' : inbox.unread}</>}</button>
      </div>
      {inbox.failed && <p className="notification-empty" role="status">Не удалось обновить уведомления. Повторим автоматически.</p>}
      {entries.length ? <ul className="notification-list">{entries.map(entry => {
        const Icon = categoryIcon[entry.category];
        const content = <><span className="notification-glyph"><Icon size={19} aria-hidden="true" /></span>
          <span className="notification-copy"><strong>{entry.title}</strong>{entry.detail && <small>{entry.detail}</small>}</span>
          <span className="notification-meta"><time dateTime={entry.created_at}>{entryTime(entry.created_at)}</time>
            {!entry.read_at && <span className="notification-unread"><span className="sr-only">Новое</span></span>}</span></>;
        return <li key={entry.id}>{entry.href
          ? <Link className="notification-row" href={entry.href} onClick={() => { void inbox.markRead(entry.id); setOpen(false); }}>{content}</Link>
          : <button type="button" className="notification-row" onClick={() => void inbox.markRead(entry.id)}>{content}</button>}</li>;
      })}</ul> : !inbox.failed && <p className="notification-empty">{onlyNew ? 'Новых уведомлений нет.' : 'Уведомлений пока нет.'}</p>}
    </section>}
  </div>;
}

function Toast({ entry, dismiss }: { entry: NotificationEntry; dismiss: (id: string) => void }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => dismiss(entry.id), entry.tone === 'error' ? 8500 : 5500);
    return () => window.clearTimeout(timer);
  }, [dismiss, entry.id, entry.tone, paused]);
  const Icon = toneIcon[entry.tone];
  return <article className="notification-toast" data-tone={entry.tone} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
    onFocus={() => setPaused(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false); }}>
    <span className="toast-glyph"><Icon size={20} aria-hidden="true" /></span>
    <div className="notification-copy" role={entry.category === 'round' ? undefined : entry.tone === 'error' ? 'alert' : 'status'}>
      <strong>{entry.title}</strong>{entry.detail && <small>{entry.detail}</small>}
    </div>
    <button type="button" className="toast-close" aria-label="Закрыть уведомление" onClick={() => dismiss(entry.id)}><X size={15} aria-hidden="true" /></button>
  </article>;
}

export function NotificationToasts({ entries, dismiss }: { entries: NotificationEntry[]; dismiss: (id: string) => void }) {
  return entries.length ? <aside className="notification-toasts" aria-label="Всплывающие уведомления">{entries.map(entry => <Toast key={entry.id} entry={entry} dismiss={dismiss} />)}</aside> : null;
}
