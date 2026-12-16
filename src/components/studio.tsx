'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Activity, ArrowLeft, ArrowRight, Boxes, CircleDollarSign, ClipboardList, CreditCard, FlaskConical,
  LayoutDashboard, LogOut, UserRound, Users, Zap } from 'lucide-react';
import { accountBlockedMessage, withdrawalBlockedMessage, type AccountRestrictions, type PublicRound, type Snapshot } from '@/lib/model';
import { gameHref, type GameDraft } from '@/lib/game-draft';
import { normalizeAttribution } from '@/lib/tracking';
import { Admin } from './admin';
import { DepositPage, History, Inventory, Profile, Upgrade } from './player';
import { RoundDetails } from './round-details';
import { BrandLogo, SiteShell } from './site-shell';
import { PageTitle, type Run, type SaleFeedback } from './ui';
import { Withdrawal } from './withdrawal';

const adminNav = [
  ['admin', 'Обзор', LayoutDashboard], ['admin/users', 'Пользователи', Users], ['admin/transactions', 'Транзакции', CircleDollarSign],
  ['admin/payments', 'Платежи', CreditCard], ['admin/games', 'Апгрейды', Zap], ['admin/catalog', 'Каталог', Boxes], ['admin/analytics', 'Аналитика', Activity],
  ['admin/audit', 'Журнал действий', ClipboardList],
] as const;

function attribution() {
  const current = normalizeAttribution(new URLSearchParams(window.location.search));
  try {
    const previous = sessionStorage.getItem('upgrader-attribution');
    if (previous) return JSON.parse(previous) as Record<string, string>;
    if (Object.keys(current).length) sessionStorage.setItem('upgrader-attribution', JSON.stringify(current));
  } catch { /* attribution from the URL is still available */ }
  return current;
}

class RequestError extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...options });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new RequestError(body.error ?? 'Сервис временно недоступен.', response.status);
  return body as T;
}

const mutationHeaders = { 'Content-Type': 'application/json', 'X-Upgrader-Request': '1' };

export function Studio({ path, roundId, draft }: { path: string; roundId?: string; draft: GameDraft }) {
  const admin = path === 'admin' || path.startsWith('admin/');
  const scope = admin ? '?scope=admin' : '';
  const [state, setState] = useState<Snapshot>();
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [heldRoundFeed, holdRoundFeed] = useState<PublicRound[] | null>(null);
  const [sale, setSale] = useState<SaleFeedback>();
  const inFlight = useRef(false);
  const retry = useRef<{ data: string; key: string }>(null);
  const load = useCallback((signal?: AbortSignal) => request<Snapshot>(`/api/state${scope}`, { signal }), [scope]);
  const playerId = !admin && state?.me?.role === 'player' ? state.me.id : null;

  useEffect(() => {
    const controller = new AbortController();
    if (!admin) attribution();
    setState(undefined); setNotice(undefined); setSale(undefined); setLoadError('');
    load(controller.signal).then(setState).catch(error => { if (error.name !== 'AbortError') setLoadError(error.message); });
    return () => controller.abort();
  }, [admin, load]);

  useEffect(() => {
    if (!sale) return;
    const timer = window.setTimeout(() => setSale(undefined), 3600);
    return () => window.clearTimeout(timer);
  }, [sale]);

  useEffect(() => {
    if (!playerId) return;
    const controller = new AbortController();
    let checking = false;
    async function checkRestrictions() {
      if (checking || controller.signal.aborted || document.visibilityState === 'hidden') return;
      checking = true;
      try {
        const next = await request<AccountRestrictions>('/api/restrictions', { signal: controller.signal });
        setState(current => {
          if (!current?.me || current.me.id !== playerId) return current;
          if (current.me.banned_at === next.banned_at && current.me.withdrawal_blocked_at === next.withdrawal_blocked_at) return current;
          return { ...current, me: { ...current.me, ...next } };
        });
      } catch { /* Actions and the next scheduled check report the current restrictions. */ }
      finally { checking = false; }
    }
    const timer = window.setInterval(checkRestrictions, 8000);
    window.addEventListener('focus', checkRestrictions);
    document.addEventListener('visibilitychange', checkRestrictions);
    return () => {
      controller.abort(); window.clearInterval(timer);
      window.removeEventListener('focus', checkRestrictions);
      document.removeEventListener('visibilitychange', checkRestrictions);
    };
  }, [playerId]);

  async function session(action: 'login' | 'logout', body?: object) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setNotice(undefined); setSale(undefined);
    try {
      await request(`/api/${action}${scope}`, { method: 'POST', headers: mutationHeaders, body: JSON.stringify(body ?? {}) });
      setState(await load());
      retry.current = null;
    } catch (error) { setNotice({ text: error instanceof Error ? error.message : 'Ошибка входа.', error: true }); }
    finally { inFlight.current = false; setBusy(false); }
  }

  const run: Run = async <T extends object>(input: Record<string, unknown>, message?: string) => {
    if (inFlight.current) return null;
    inFlight.current = true; setBusy(true); setNotice(undefined);
    const data = JSON.stringify(input);
    const key = retry.current?.data === data ? retry.current.key : window.crypto.randomUUID();
    retry.current = { data, key };
    try {
      const result = await request<T>(`/api/action${scope}`, { method: 'POST', headers: mutationHeaders,
        body: JSON.stringify({ ...input, key }) });
      retry.current = null;
      setRefresh(value => value + 1);
      if (message) setNotice({ text: message });
      try {
        if (!admin) {
          const updated = await load();
          if (input.type === 'sell' && updated.player && state?.player) {
            const index = state.player.inventory.findIndex(item => item.inventoryId === input.inventoryId);
            if (index >= 0) setSale({ item: state.player.inventory[index], index });
          }
          setState(updated);
        }
      }
      catch { setNotice({ text: 'Операция сохранена. Обнови страницу, чтобы увидеть новые данные.', error: true }); }
      return result;
    } catch (error) {
      if (error instanceof RequestError && error.status && error.status < 500) {
        retry.current = null;
        if (!admin && [403, 409].includes(error.status)) void load().then(setState).catch(() => {});
      }
      setNotice({ text: error instanceof Error ? error.message : 'Операция не выполнена.', error: true });
      return null;
    } finally { inFlight.current = false; setBusy(false); }
  };

  function adminLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get('code');
    void session('login', { role: 'admin', code });
  }

  const login = () => void session('login', { role: 'player', attribution: attribution() });
  const shared = state && { state, run, busy, login, sale };
  const me = state?.me?.role === (admin ? 'admin' : 'player') ? state.me : null;
  const logout = () => void session('logout');
  const content = <main className={`content${path === '' ? ' arena-content' : ''}`}>
        {notice && <div role={notice.error ? 'alert' : 'status'} className={`notice${notice.error ? ' error' : ''}`}>{notice.text}<button onClick={() => setNotice(undefined)} aria-label="Закрыть уведомление">×</button></div>}
        {(me?.banned_at || me?.withdrawal_blocked_at) && <div className="restriction-alerts">
          {me.banned_at && <p role="alert" className="notice error">{accountBlockedMessage}</p>}
          {me.withdrawal_blocked_at && <p role="alert" className="notice warning">{withdrawalBlockedMessage}</p>}
        </div>}
        {loadError ? <p role="alert" className="notice error">{loadError} <button onClick={() => window.location.reload()}>Обновить</button></p>
          : !state ? <div className="panel loading" role="status">Загружаем платформу…</div>
          : admin ? me ? roundId ? <RoundDetails key={roundId} id={roundId} admin /> : <Admin key={path} path={path} refresh={refresh} run={run} busy={busy} /> : <>
            <PageTitle title="Вход в админку" detail="Управление тестовым каталогом, игроками и платежами." />
            <form className="panel form-panel" onSubmit={adminLogin}><h2>Демо-доступ</h2><label>Код администратора
              <input type="password" name="code" required maxLength={256} autoComplete="current-password" /></label>
              <button className="button primary" disabled={busy || !state.demo}>Войти <ArrowRight size={16} /></button></form>
          </> : shared && (path === 'inventory' ? <Inventory {...shared} /> : path === 'deposit' ? <DepositPage key={gameHref(draft, '/deposit')} {...shared} draft={draft} />
            : path === 'withdraw' ? <Withdrawal key={state.me?.id ?? 'guest'} state={state} login={login} />
            : roundId && state.player ? <RoundDetails key={roundId} id={roundId} admin={false} />
              : path === 'history' || roundId ? <History {...shared} /> : path === 'profile' ? <Profile {...shared} logout={logout} />
                : <Upgrade key={gameHref(draft)} {...shared} draft={draft} holdRoundFeed={holdRoundFeed} />)}
      </main>;

  if (!admin) return <SiteShell path={path} state={state} roundFeed={heldRoundFeed ?? state?.recentRounds ?? []}
    busy={busy} login={login} sale={sale}>{content}</SiteShell>;

  return <div className="shell">
    <aside className="sidebar">
      <Link href="/admin" className="admin-brand" aria-label="Управление SkinBump"><BrandLogo brand={state?.brand} /><small>Управление</small></Link>
      <nav aria-label="Администрирование">{adminNav.map(([entry, name, Icon]) =>
        <Link key={entry} href={`/${entry}`} aria-current={path === entry || (entry !== 'admin' && path.startsWith(`${entry}/`)) ? 'page' : undefined}><Icon size={18} />{name}</Link>)}</nav>
      <Link href="/" className="switcher"><ArrowLeft size={17} />На сайт</Link>
    </aside>
    <div className="surface">
      <div className="topbar"><div className="top-context"><FlaskConical size={16} /><span>Тестовая админка</span></div>
        {me && <div className="actions"><span className="account"><UserRound size={16} /> {me.name}</span>
          <button className="button icon-button" title="Выйти" aria-label="Выйти" disabled={busy} onClick={logout}><LogOut size={17} /></button></div>}
      </div>
      {content}
    </div>
  </div>;
}
