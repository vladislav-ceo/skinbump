'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Activity, ArrowLeft, ArrowRight, Bell, BookOpen, Boxes, CircleDollarSign, ClipboardList, CreditCard, FlaskConical,
  LayoutDashboard, LogOut, UserRound, Users, Zap } from 'lucide-react';
import { accountBlockedMessage, adminPanelTitle, withdrawalBlockedMessage, type AccountRestrictions, type PublicRound, type Snapshot } from '@/lib/model';
import { gameHref, type GameDraft } from '@/lib/game-draft';
import { normalizeAttribution } from '@/lib/tracking';
import { captureLanding, clearLanding } from '@/lib/traffic-client';
import { Admin } from './admin';
import { NotificationBell, NotificationToasts, useNotifications } from './notifications';
import { DepositPage, History, Inventory, Profile, Upgrade } from './player';
import { RoundDetails } from './round-details';
import { BrandLogo, SiteShell } from './site-shell';
import { PageTitle, type Run, type SaleFeedback } from './ui';
import { Withdrawal } from './withdrawal';

const adminNav = [
  ['admin', 'Обзор', LayoutDashboard], ['admin/users', 'Пользователи', Users], ['admin/transactions', 'Транзакции', CircleDollarSign],
  ['admin/payments', 'Платежи', CreditCard], ['admin/games', 'Апгрейды', Zap], ['admin/catalog', 'Каталог', Boxes], ['admin/analytics', 'Аналитика', Activity],
  ['admin/notifications', 'Уведомления', Bell], ['admin/audit', 'Журнал действий', ClipboardList], ['admin/docs', 'Документация', BookOpen],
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

export function Studio({ path, roundId, draft, offerUrl, authProviders }: {
  path: string; roundId?: string; draft: GameDraft; offerUrl?: string; authProviders?: { steam: boolean; google: boolean };
}) {
  const admin = path === 'admin' || path.startsWith('admin/');
  const router = useRouter();
  const scope = admin ? '?scope=admin' : '';
  const [state, setState] = useState<Snapshot>();
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [heldRoundFeed, setHeldRoundFeed] = useState<PublicRound[] | null>(null);
  const [sale, setSale] = useState<SaleFeedback>();
  const [loginTarget, setLoginTarget] = useState<string | null>(null);
  const [loginError, setLoginError] = useState('');
  const inFlight = useRef(false);
  const roundInFlight = useRef(false);
  const version = useRef(0);
  const loginDialog = useRef<HTMLDialogElement>(null);
  const retry = useRef<{ data: string; key: string }>(null);
  const load = useCallback((signal?: AbortSignal) => request<Snapshot>(`/api/state${scope}`, { signal }), [scope]);
  const playerId = !admin && state?.me?.role === 'player' ? state.me.id : null;
  const hasPendingDeposit = Boolean(state?.player?.deposits.some(deposit => deposit.state === 'pending'));
  const inbox = useNotifications({ owner: `${state?.brand.id ?? 'skinup'}:${state?.me?.id ?? scope}`, persisted: Boolean(playerId),
    revision: refresh, paused: heldRoundFeed !== null, pauseRef: roundInFlight });
  const publish = inbox.publish;
  const holdRoundFeed = useCallback((rounds: PublicRound[] | null) => {
    roundInFlight.current = rounds !== null;
    setHeldRoundFeed(rounds);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    if (!admin) attribution();
    setState(undefined); setSale(undefined); setLoadError('');
    load(controller.signal).then(setState).catch(error => { if (error.name !== 'AbortError') setLoadError(error.message); });
    return () => controller.abort();
  }, [admin, load]);

  useEffect(() => {
    if (!admin) void captureLanding();
  }, [admin, path]);

  useEffect(() => {
    if (admin) return;
    const url = new URL(window.location.href);
    const status = url.searchParams.get('auth_notice');
    if (!status) return;
    url.searchParams.delete('auth_notice');
    const target = `${url.pathname}${url.search}`;
    window.history.replaceState(window.history.state, '', target);
    setLoginTarget(target);
    setLoginError(status === 'cancelled' ? 'Вход отменён. Можно попробовать снова.'
      : status === 'unavailable' ? 'Этот способ входа пока недоступен.' : 'Не удалось завершить вход. Попробуй ещё раз.');
  }, [admin]);

  useEffect(() => {
    if (loginTarget !== null && !loginDialog.current?.open) loginDialog.current?.showModal();
  }, [loginTarget]);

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

  useEffect(() => {
    if (!playerId || !hasPendingDeposit) return;
    const controller = new AbortController();
    let checking = false;
    async function refreshPayments() {
      if (checking || inFlight.current || document.visibilityState === 'hidden') return;
      checking = true;
      const started = version.current;
      try {
        const next = await load(controller.signal);
        if (!controller.signal.aborted && started === version.current && next.me?.id === playerId) {
          setState(current => current?.me?.id === playerId ? next : current);
        }
      } catch { /* Retry on the next poll or when the page regains focus. */ }
      finally { checking = false; }
    }
    const timer = window.setInterval(refreshPayments, 4000);
    window.addEventListener('focus', refreshPayments);
    document.addEventListener('visibilitychange', refreshPayments);
    return () => {
      controller.abort(); window.clearInterval(timer);
      window.removeEventListener('focus', refreshPayments);
      document.removeEventListener('visibilitychange', refreshPayments);
    };
  }, [hasPendingDeposit, load, playerId]);

  async function session(action: 'login' | 'logout', body?: object) {
    if (inFlight.current) return false;
    version.current++;
    inFlight.current = true; setBusy(true); setSale(undefined);
    try {
      await request(`/api/${action}${scope}`, { method: 'POST', headers: mutationHeaders, body: JSON.stringify(body ?? {}) });
      setState(await load());
      retry.current = null;
      return true;
    } catch (error) {
      const text = error instanceof Error ? error.message : 'Ошибка входа.';
      if (!admin && action === 'login') setLoginError(text);
      else publish({ category: 'account', tone: 'error', title: 'Не удалось выполнить вход или выход', detail: text });
      return false;
    }
    finally { inFlight.current = false; setBusy(false); }
  }

  const run: Run = async <T extends object>(input: Record<string, unknown>, message?: string) => {
    if (inFlight.current) return null;
    version.current++;
    inFlight.current = true; setBusy(true);
    const data = JSON.stringify(input);
    const key = retry.current?.data === data ? retry.current.key : window.crypto.randomUUID();
    retry.current = { data, key };
    try {
      const result = await request<T>(`/api/action${scope}`, { method: 'POST', headers: mutationHeaders,
        body: JSON.stringify({ ...input, key }) });
      retry.current = null;
      setRefresh(value => value + 1);
      if (message) publish({ category: 'system', tone: 'success', title: message });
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
      catch { publish({ category: 'system', tone: 'warning', title: 'Операция сохранена', detail: 'Обнови страницу, чтобы увидеть новые данные.' }); }
      return result;
    } catch (error) {
      if (error instanceof RequestError && error.status && error.status < 500) {
        retry.current = null;
        if (!admin && [403, 409].includes(error.status)) void load().then(setState).catch(() => {});
      }
      publish({ category: 'system', tone: 'error', title: 'Не удалось выполнить операцию', detail: error instanceof Error ? error.message : 'Попробуй позже.' });
      return null;
    } finally { inFlight.current = false; setBusy(false); }
  };

  function adminLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get('code');
    void session('login', { role: 'admin', code });
  }

  function login(next?: string) {
    setLoginError('');
    setLoginTarget(next ?? `${window.location.pathname}${window.location.search}`);
  }

  function closeLogin() {
    loginDialog.current?.close();
    setLoginTarget(null);
  }

  async function demoLogin() {
    setLoginError('');
    await captureLanding();
    if (await session('login', { role: 'player', attribution: attribution() })) {
      closeLogin();
      if (loginTarget && loginTarget !== `${window.location.pathname}${window.location.search}`) router.push(loginTarget);
    }
  }

  async function externalLogin(provider: 'steam' | 'google') {
    await captureLanding();
    const query = new URLSearchParams(attribution());
    query.set('returnTo', loginTarget ?? '/');
    window.location.assign(`/api/auth/${provider}/start?${query}`);
  }
  const shared = state && { state, run, busy, login, sale };
  const me = state?.me?.role === (admin ? 'admin' : 'player') ? state.me : null;
  const logout = () => void session('logout').then(ok => { if (ok && !admin) clearLanding(); });
  const content = <main className={`content${path === '' ? ' arena-content' : ''}`}>
        {(me?.banned_at || me?.withdrawal_blocked_at) && <div className="restriction-alerts">
          {me.banned_at && <p role="alert" className="notice error">{accountBlockedMessage}</p>}
          {me.withdrawal_blocked_at && <p role="alert" className="notice warning">{withdrawalBlockedMessage}</p>}
        </div>}
        {loadError ? <p role="alert" className="notice error">{loadError} <button onClick={() => window.location.reload()}>Обновить</button></p>
          : !state ? <div className="panel loading" role="status">Загружаем платформу…</div>
          : admin ? me ? roundId ? <RoundDetails key={roundId} id={roundId} admin /> : <Admin key={path} path={path} refresh={refresh} run={run} busy={busy} /> : <>
            <PageTitle title="Вход в панель" detail="Управление данными, игроками и платежами проекта." />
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
    busy={busy} login={login} notifications={playerId ? <NotificationBell key={playerId} inbox={inbox} /> : undefined}>{content}
    <NotificationToasts entries={inbox.toasts} dismiss={inbox.dismiss} />
    {loginTarget !== null && <dialog ref={loginDialog} className="panel player-dialog" aria-labelledby="player-login-title"
      onCancel={event => { event.preventDefault(); closeLogin(); }}>
      <div className="section-head"><h2 id="player-login-title">Вход в SkinBump</h2>
        <button className="button icon-button" type="button" aria-label="Закрыть вход" onClick={closeLogin}>×</button>
      </div>
      {loginError && <p role="alert" className="notice error">{loginError}</p>}
      <div className="stack login-methods">
        <button className="button primary" type="button" disabled={busy || !authProviders?.steam} onClick={() => externalLogin('steam')}>Войти через Steam</button>
        <button className="button secondary" type="button" disabled={busy || !authProviders?.google} onClick={() => externalLogin('google')}>Войти через Google</button>
        {!authProviders?.google && <small>Google будет доступен после настройки приложения.</small>}
        {state?.demo && <button className="button secondary" type="button" disabled={busy} onClick={() => void demoLogin()}>Войти в тестовый аккаунт</button>}
      </div>
    </dialog>}
  </SiteShell>;

  return <div className="shell">
    <aside className="sidebar">
      <Link href="/admin" className="admin-brand" aria-label="Обзор проекта"><BrandLogo brand={state?.brand} /></Link>
      <nav aria-label={adminPanelTitle}>{adminNav.map(([entry, name, Icon]) =>
        <Link key={entry} href={`/${entry}`} aria-current={path === entry || (entry !== 'admin' && path.startsWith(`${entry}/`)) ? 'page' : undefined}><Icon size={18} />{name}</Link>)}</nav>
      {offerUrl && <a href={offerUrl} className="switcher"><ArrowLeft size={17} />На сайт</a>}
    </aside>
    <div className="surface">
      <div className="topbar"><div className="top-context"><FlaskConical size={16} aria-hidden="true" /><span>{adminPanelTitle}</span></div>
        {me && <div className="actions"><span className="account"><UserRound size={16} /> {me.name}</span>
          <NotificationBell key={me.id} inbox={inbox} />
          <button className="button icon-button" title="Выйти" aria-label="Выйти" disabled={busy} onClick={logout}><LogOut size={17} /></button></div>}
      </div>
      {content}
      <NotificationToasts entries={inbox.toasts} dismiss={inbox.dismiss} />
    </div>
  </div>;
}
