'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { AdminLink as Link, useAdminRouting } from './admin-routing';
import { Activity, ArrowUpRight, CircleDollarSign, Package, Search, Target, Users, Wallet } from 'lucide-react';
import { depositMethodLabels, itemKinds, kindLabels, markets, type AdminPlayer, type AdminSnapshot, type BonusWager, type FtdDelivery, type Item } from '@/lib/model';
import { notificationBroadcastLimits, type NotificationBroadcasts } from '@/lib/notifications';
import { baseDimensions } from '@/lib/tracking';
import { AdminDocs } from './admin-docs';
import { Coin, date, DepositHistory, Empty, ItemCard, LedgerTable, metric, PageTitle, paymentState, RoundTable, type Run } from './ui';

const labels: Record<string, [string, string]> = {
  admin: ['Обзор', 'Показатели тестовой платформы и последние операции.'],
  'admin/users': ['Пользователи', 'Аккаунты, блокировки и ручные бонусы.'],
  'admin/transactions': ['Транзакции', 'Журнал изменений баланса пользователей.'],
  'admin/payments': ['Платежи', 'Тестовые зачисления, статусы и возвраты.'],
  'admin/games': ['Апгрейды', 'Результаты, зафиксированные цены и версия расчёта.'],
  'admin/catalog': ['Каталог', 'Цены, уровни риска и доступность предметов.'],
  'admin/analytics': ['Аналитика', 'Пополнения, первые депозиты и статус отправки событий.'],
  'admin/audit': ['Журнал действий', 'Операции сотрудников и причины изменений.'],
};
const auditLabels: Record<string, string> = { ban: 'Блокировка', unban: 'Разблокировка', bonus: 'Начисление бонуса',
  wager_edit: 'Изменение вейджера', withdrawal_block: 'Запрет вывода', withdrawal_unblock: 'Снятие запрета вывода',
  item_update: 'Карточка каталога', price_import: 'Импорт цен', refund: 'Возврат',
  deposit_approved: 'Пополнение одобрено', deposit_rejected: 'Пополнение отклонено', notification_broadcast: 'Общее уведомление' };
const deliveryLabels: Record<string, string> = { pending: 'Ожидает', retry: 'Повтор', sent: 'Отправлено', failed: 'Ошибка' };
const deliveryNames: Record<string, string> = { ads: 'Реклама', analytics: 'Аналитика', keitaro: 'Keitaro', control_center: 'Control Center' };

function useAdminDetail<T>(path: string, id: string, refresh: number) {
  const { api } = useAdminRouting();
  const [result, setResult] = useState<{ id: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    fetch(`${api}/${path}/${encodeURIComponent(id)}`, { signal: controller.signal, cache: 'no-store' }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setResult({ id, data: body });
    }).catch(error => { if (error.name !== 'AbortError') setResult({ id, error: error.message }); });
    return () => controller.abort();
  }, [api, path, id, refresh]);
  return result?.id === id ? result : undefined;
}

function Metrics({ state }: { state: AdminSnapshot }) {
  const cards = [
    { label: 'Игроки', value: state.counts.users, Icon: Users },
    { label: 'Активны сегодня', value: state.counts.today, Icon: Activity },
    { label: 'Пополнения', value: state.counts.deposits, Icon: Wallet },
    { label: 'Первые депозиты', value: state.counts.ftd, Icon: Target },
    { label: 'Пополнено Coins', value: state.counts.volume, Icon: CircleDollarSign },
  ];
  return <div className="metrics">{cards.map(({ label, value, Icon }) => <div className="panel metric" key={label}>
    <span><Icon size={17} /> {label}</span><strong>{metric(value)}</strong></div>)}</div>;
}

function Trend({ state }: { state: AdminSnapshot }) {
  const max = Math.max(1, ...state.trend.map(day => day.volume));
  return <section className="panel shelf"><div className="section-head"><h2>Зачислено Coins по дням</h2><small>UTC</small></div>
    {state.trend.some(day => day.volume > 0) ? <>
      <div className="chart" aria-label="Зачисления по дням">{state.trend.map(day => <span key={day.day} tabIndex={day.volume ? 0 : undefined}
        title={`${day.day}: ${metric(day.volume)} Coins`} aria-label={`${day.day}: ${metric(day.volume)} Coins`} style={{ height: `${Math.max(1, day.volume / max * 100)}%` }} />)}</div>
      <div className="chart-dates"><span>{state.trend[0]?.day}</span><span>{state.trend.at(-1)?.day}</span></div>
    </> : <Empty>За выбранный период зачислений пока нет.</Empty>}
  </section>;
}

function multiplierValue(fields: FormData) {
  return Math.round(Number(fields.get('multiplier')) * 100);
}

function WagerField({ value = 1 }: { value?: number }) {
  return <label>Множитель вейджера, ×<input name="multiplier" type="number" min="0" max="100" step="0.01" defaultValue={value} required />
    <small>×0 — бонус без требования по обороту.</small></label>;
}

function WagersPanel({ userId, wagers, busy, run }: { userId: string; wagers: BonusWager[]; busy: boolean; run: Run }) {
  const [selected, setSelected] = useState('');
  const wager = wagers.find(entry => entry.id === selected);

  async function edit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!wager) return;
    const fields = new FormData(event.currentTarget);
    if (await run({ type: 'edit_wager', userId, wagerId: wager.id, multiplier: multiplierValue(fields), reason: fields.get('reason') }, 'Вейджер обновлён.')) {
      setSelected('');
    }
  }

  return <details className="detail-section" open><summary>Бонусы и вейджеры · {metric(wagers.length)}</summary>
    <div className="stack">{wager && <form className="panel form-panel" key={wager.id} onSubmit={edit}>
      <h3>Вейджер бонуса {metric(wager.bonus_coins)} Coins</h3>
      <p>Уже засчитано {metric(wager.played_coins)} Coins оборота.</p>
      <WagerField value={wager.multiplier_hundredths / 100} />
      <label>Причина изменения<input name="reason" minLength={3} maxLength={240} required /></label>
      <div className="actions"><button type="button" className="button secondary" onClick={() => setSelected('')}>Отмена</button>
        <button className="button primary" disabled={busy}>Сохранить вейджер</button></div>
    </form>}
    {wagers.length ? <div className="table-wrap"><table><thead><tr><th>Бонус</th><th>Вейджер</th><th>Засчитано / нужно</th><th>Осталось</th><th>Начислен</th><th>Правка</th></tr></thead>
      <tbody>{wagers.map(entry => <tr key={entry.id}><td>{metric(entry.bonus_coins)} Coins</td><td>×{metric(entry.multiplier_hundredths / 100)}</td>
        <td>{metric(entry.played_coins)} / {metric(entry.required_coins)}</td>
        <td>{entry.played_coins < entry.required_coins ? `${metric(entry.required_coins - entry.played_coins)} Coins` : 'Выполнен'}</td>
        <td>{date(entry.created_at)}</td><td><button className="button secondary small" disabled={busy} onClick={() => setSelected(entry.id)}>Редактировать</button></td></tr>)}</tbody>
    </table></div> : <Empty>Бонусов пока нет.</Empty>}</div>
  </details>;
}

function UsersPanel({ data, run, busy, refresh }: { data: AdminSnapshot; run: Run; busy: boolean; refresh: number }) {
  const [userId, selectUser] = useState('');
  const [operation, setOperation] = useState('bonus');
  const detail = useAdminDetail<AdminPlayer>('players', userId, refresh);
  const player = detail?.data;
  const user = player?.account;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const reason = String(fields.get('reason'));
    const payload = operation === 'bonus' ? { type: 'bonus', userId, coins: Number(fields.get('coins')), multiplier: multiplierValue(fields), reason }
      : operation === 'withdrawal' ? { type: 'restrict_withdrawal', userId, blocked: !user.withdrawal_blocked_at, reason }
        : { type: 'moderate', userId, banned: !user.banned_at, reason };
    if (await run(payload, 'Действие сохранено.')) form.reset();
  }
  return <div className="stack">
    <section className="panel shelf"><h2>Список игроков</h2>{data.users.length ? <div className="table-wrap"><table><thead><tr>
      <th>Игрок</th><th>Статус</th><th>Coins</th><th>Источник</th><th>Регистрация</th><th>Управление</th>
    </tr></thead><tbody>{data.users.map(entry => <tr key={entry.id}><td>{entry.name}<small className="row-id">{entry.id}</small></td>
      <td className={entry.banned_at ? 'negative' : 'positive'}>{entry.banned_at ? 'Заблокирован' : 'Активен'}
        {entry.withdrawal_blocked_at && <small className="row-id negative">Вывод запрещён</small>}</td>
      <td>{metric(entry.balance)}</td><td>{entry.source ?? '—'}</td><td>{date(entry.created_at)}</td>
      <td><button className="button secondary small" onClick={() => selectUser(entry.id)}>Открыть</button></td></tr>)}</tbody></table></div>
      : <Empty>Игроки не найдены.</Empty>}</section>
    {userId && <section className="panel shelf" aria-label="Карточка игрока">
      <div className="section-head"><h2>{user?.name ?? 'Карточка игрока'}</h2><button className="button secondary small" onClick={() => selectUser('')}>Закрыть карточку</button></div>
      {detail?.error ? <p className="notice error" role="alert">{detail.error}</p> : !player || !user ? <Empty>Загружаем карточку…</Empty> : <div className="stack">
        <div className="split"><div>
          <dl className="details-list player-detail"><div><dt>ID игрока</dt><dd className="break">{user.id}</dd></div>
            <div><dt>Баланс</dt><dd><Coin amount={player.balance} /></dd></div>
            <div><dt>Бонусный баланс</dt><dd><Coin amount={player.bonusBalance} /></dd></div>
            <div><dt>Аккаунт</dt><dd>{user.banned_at ? 'Заблокирован' : 'Активен'}</dd></div>
            {user.banned_at && <div><dt>Блокировка аккаунта</dt><dd>{date(user.banned_at)}
              {player.restrictions.ban && <><small className="row-id">{player.restrictions.ban.actor}</small><span className="break">{player.restrictions.ban.reason}</span></>}</dd></div>}
            <div><dt>Запрет вывода</dt><dd>{user.withdrawal_blocked_at ? 'Активен' : 'Снят'}</dd></div>
            {user.withdrawal_blocked_at && <div><dt>Когда запрещён вывод</dt><dd>{date(user.withdrawal_blocked_at)}
              {player.restrictions.withdrawal && <><small className="row-id">{player.restrictions.withdrawal.actor}</small><span className="break">{player.restrictions.withdrawal.reason}</span></>}</dd></div>}
            <div><dt>Регистрация</dt><dd>{date(user.created_at)}</dd></div><div><dt>Последняя активность</dt><dd>{date(user.last_seen_at)}</dd></div></dl>
          <h3>Атрибуция</h3>{Object.keys(user.attribution).length ? <dl className="details-list player-detail">
            {Object.entries(user.attribution).map(([key, value]) => <div key={key}><dt>{key}</dt><dd className="break">{value}</dd></div>)}</dl>
            : <small>Прямой вход. Параметры источника отсутствуют.</small>}
        </div><form className="panel form-panel" onSubmit={submit} key={user.id}>
          <label>Действие<select value={operation} onChange={event => setOperation(event.target.value)}><option value="bonus">Начислить бонус</option>
            <option value="moderate">{user.banned_at ? 'Разблокировать аккаунт' : 'Заблокировать аккаунт'}</option>
            <option value="withdrawal">{user.withdrawal_blocked_at ? 'Снять запрет вывода' : 'Запретить вывод'}</option></select></label>
          {operation === 'bonus' && <><label>Бонусные Coins<input name="coins" type="number" min="1" max="10000000" required /></label><WagerField /></>}
          <label>Причина<input name="reason" minLength={3} maxLength={240} required /></label>
          <button className="button primary" disabled={busy}>Сохранить действие</button>
        </form></div>
        <WagersPanel key={user.id} userId={user.id} wagers={player.wagers} busy={busy} run={run} />
        <details className="detail-section" open><summary>Инвентарь · {metric(player.inventory.length)}</summary>
          {player.inventory.length ? <div className="item-grid inventory-grid">{player.inventory.map(item => <ItemCard key={item.inventoryId} item={item} />)}</div> : <Empty>В инвентаре нет предметов.</Empty>}</details>
        <details className="detail-section"><summary>Апгрейды · {metric(player.rounds.length)}</summary><RoundTable list={player.rounds} adminLink /></details>
        <details className="detail-section"><summary>Пополнения · {metric(player.deposits.length)}</summary><DepositHistory list={player.deposits} />
          <Link className="button secondary small" href={`/admin/payments?q=${user.id}`}>Платежи и постбэки игрока <ArrowUpRight size={15} /></Link></details>
        <details className="detail-section"><summary>Журнал Coins · {metric(player.ledger.length)}</summary><LedgerTable list={player.ledger} adminLink /></details>
      </div>}
    </section>}
  </div>;
}

function Payments({ data, run, busy, refresh, reload }: { data: AdminSnapshot; run: Run; busy: boolean; refresh: number; reload: () => void }) {
  const [selection, setSelection] = useState('');
  const [activeFtd, showFtd] = useState('');
  const [refreshFtd, setRefreshFtd] = useState(0);
  const ftd = useAdminDetail<FtdDelivery>('ftd', activeFtd, refresh + refreshFtd);
  const entry = data.deposits.find(item => item.id === selection && item.state === 'succeeded');
  async function refund(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!entry) return;
    const reason = String(new FormData(event.currentTarget).get('reason'));
    if (await run({ type: 'refund', depositId: entry.id, reason }, 'Возврат проведён.')) setSelection('');
  }
  return <div className="stack">
    {entry && <form className="panel form-panel" onSubmit={refund}><h2>Возврат · {entry.name}</h2>
      <p>С баланса будет списано {metric(entry.coins)} Coins.</p><label>Причина<input required minLength={3} maxLength={240} name="reason" /></label>
      <div className="actions"><button className="button primary" disabled={busy}>Провести возврат</button><button type="button" className="button secondary" onClick={() => setSelection('')}>Закрыть</button></div></form>}
    <section className="panel shelf"><div className="section-head"><h2>Пополнения Sandbox</h2>
      <button type="button" className="button secondary small" onClick={reload} disabled={busy}>Обновить заявки</button></div>{data.deposits.length ? <div className="table-wrap"><table>
      <thead><tr><th>Игрок</th><th>Страна</th><th>Способ</th><th>Сумма</th><th>Coins</th><th>Статус</th><th>Время</th><th>Действие</th></tr></thead>
      <tbody>{data.deposits.map(item => <tr key={item.id}><td>{item.name}<small className="row-id">{item.id}</small></td>
        <td>{markets[item.country]?.label ?? item.country}</td><td>{item.method_name ?? (item.method ? depositMethodLabels[item.method] : '—')}</td>
        <td>{metric(item.amount_minor / 100)} {item.currency}</td><td>{metric(item.coins)}</td>
        <td>{paymentState[item.state]} {item.is_first && <span className="badge">FTD</span>}</td><td>{date(item.created_at)}</td>
        <td><div className="actions">{item.is_first && <button className="button secondary small" onClick={() => showFtd(item.id)}>Доставка FTD</button>}
          {item.state === 'pending' && item.provider === 'sandbox' && <>
            <button type="button" className="button primary small" disabled={busy} onClick={() => void run({ type: 'review_deposit', depositId: item.id, decision: 'approve' }, 'Заявка одобрена. Coins зачислены.')}>Одобрить</button>
            <button type="button" className="button secondary small" disabled={busy} onClick={() => void run({ type: 'review_deposit', depositId: item.id, decision: 'reject' }, 'Заявка отклонена.')}>Отклонить</button>
          </>}
          {item.state === 'succeeded' && <button className="button secondary small" onClick={() => setSelection(item.id)}>Возврат</button>}</div></td>
      </tr>)}</tbody></table></div> : <Empty>За выбранный период пополнений нет.</Empty>}</section>
    {activeFtd && <section className="panel shelf" aria-label="Доставка FTD по платежу">
      <div className="section-head"><h2>Доставка FTD</h2><div className="actions">
        <button className="button secondary small" onClick={() => setRefreshFtd(value => value + 1)}>Обновить статусы</button>
        <button className="button secondary small" onClick={() => showFtd('')}>Закрыть</button></div></div>
      <p className="row-id">Платёж · {activeFtd}{ftd?.data?.eventId && <> · Событие {ftd.data.eventId}</>}</p>
      {ftd?.error ? <p className="notice error" role="alert">{ftd.error}</p> : !ftd?.data ? <Empty>Загружаем статусы…</Empty>
        : !ftd.data.eventId ? <Empty>Для этого платежа событие FTD отсутствует.</Empty> : <div className="table-wrap"><table>
          <thead><tr><th>Направление</th><th>Статус</th><th>Попытки</th><th>Последняя попытка</th><th>Доставлено</th><th>Причина сбоя</th></tr></thead>
          <tbody>{ftd.data.deliveries.map(row => <tr key={row.destination}><td>{deliveryNames[row.destination] ?? row.destination}</td>
            <td>{deliveryLabels[row.status] ?? row.status}</td><td>{row.attempts}</td><td>{row.last_attempt_at ? date(row.last_attempt_at) : '—'}</td>
            <td>{row.sent_at ? date(row.sent_at) : '—'}</td><td>{row.last_error ?? '—'}</td></tr>)}</tbody>
        </table></div>}
    </section>}
  </div>;
}

function CatalogForm({ item, run, busy }: { item?: Item; run: Run; busy: boolean }) {
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    if (await run({ type: 'item', id: fields.get('id'), label: fields.get('label'), kind: fields.get('kind'), tier: Number(fields.get('tier')),
      price: Number(fields.get('price')), active: fields.has('active'), reason: fields.get('reason') }, 'Предмет сохранён.')) {
      if (!item) form.reset(); else (form.elements.namedItem('reason') as HTMLInputElement).value = '';
    }
  }
  return <form className="panel form-panel" onSubmit={save}><h2>{item ? 'Редактировать предмет' : 'Новый предмет'}</h2>
    <label>ID<input name="id" required pattern="[a-z0-9][a-z0-9\-]{1,47}" title="Латиница, цифры и дефис, 2–48 символов" maxLength={48} defaultValue={item?.id} readOnly={Boolean(item)} /></label>
    <label>Название<input name="label" required minLength={2} maxLength={80} defaultValue={item?.label} /></label>
    <label>Вид<select name="kind" defaultValue={item?.kind}>{itemKinds.map(kind => <option value={kind} key={kind}>{kindLabels[kind]}</option>)}</select></label>
    <div className="field-pair"><label>Цена, Coins<input name="price" type="number" min="1" max="10000000" required defaultValue={item?.price} /></label>
      <label>Уровень<input name="tier" type="number" min="1" max="5" required defaultValue={item?.tier} /></label></div>
    <label className="checkbox"><input name="active" type="checkbox" defaultChecked={item?.active ?? true} /> В каталоге целей</label>
    <label>Причина<input name="reason" minLength={3} maxLength={240} required /></label>
    <button className="button primary" disabled={busy}>Сохранить предмет</button>
  </form>;
}

function Catalog({ data, run, busy }: { data: AdminSnapshot; run: Run; busy: boolean }) {
  const [item, setItem] = useState<string | true>('');
  const [error, setError] = useState('');
  async function importPrices(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const form = event.currentTarget;
    const contents = new FormData(form);
    const lines = String(contents.get('prices')).trim().split(/\r?\n/).filter(line => line.trim());
    if (lines[0]?.trim().toLowerCase() === 'id,price,tier') lines.shift();
    const rows = lines.map(line => line.split(/\s*,\s*/));
    if (!rows.length || rows.length > 250 || rows.some(row => row.length !== 3 || !/^\d+$/.test(row[1]) || !/^\d+$/.test(row[2]))) {
      setError('Нужно от 1 до 250 строк в формате id,price,tier.'); return;
    }
    const result = await run({ type: 'prices', rows: rows.map(([id, price, tier]) => ({ id: id.trim(), price: Number(price), tier: Number(tier) })),
      reason: contents.get('reason') }, 'Цены и уровни обновлены.');
    if (result) form.reset();
  }
  return <div className="stack">
    <section className="panel shelf"><div className="section-head"><h2>Предметы</h2><button className="button secondary small" onClick={() => setItem(true)}>Новый предмет</button></div>
      {data.catalog.length ? <div className="table-wrap"><table><thead><tr><th>Предмет</th><th>Цена</th><th>Уровень</th><th>Статус</th><th>Правка</th></tr></thead>
        <tbody>{data.catalog.map(entry => <tr key={entry.id}><td>{entry.label}<small className="row-id">{entry.id}</small></td><td>{metric(entry.price)}</td>
          <td>{entry.tier}</td><td>{entry.active ? 'Доступен' : 'Скрыт'}</td><td><button className="button secondary small" onClick={() => setItem(entry.id)}>Изменить</button></td></tr>)}</tbody>
      </table></div> : <Empty>Каталог пуст.</Empty>}</section>
    <div className="split">{item && <CatalogForm key={item === true ? '+' : item} item={data.catalog.find(entry => entry.id === item)} run={run} busy={busy} />}
      <form className="panel form-panel" onSubmit={importPrices}><h2>Импорт цен и уровней</h2>
        <label>CSV <textarea name="prices" required rows={5} maxLength={20_000} placeholder={'id,price,tier\nfield-kit,130,1'} /></label>
        <label>Причина<input name="reason" minLength={3} maxLength={240} required /></label>
        {error && <p className="negative" role="alert">{error}</p>}<button className="button primary" disabled={busy}>Импортировать</button>
      </form></div>
  </div>;
}

type AdminActions = { refresh: number; run: Run; busy: boolean };

function BroadcastNotifications({ refresh, run, busy }: AdminActions) {
  const { api } = useAdminRouting();
  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [data, setData] = useState<NotificationBroadcasts>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${api}/notifications`, { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('Не удалось загрузить историю рассылок.');
      setData(await response.json());
      setError('');
    }).catch(() => {
      if (!controller.signal.aborted) setError('Не удалось загрузить историю рассылок.');
    });
    return () => controller.abort();
  }, [api, refresh, retry]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !title.trim() || !detail.trim()) return;
    if (await run({ type: 'notification_broadcast', title: title.trim(), detail: detail.trim() }, 'Уведомление отправлено.')) {
      setTitle('');
      setDetail('');
    }
  }

  return <>
    <PageTitle title="Уведомления" detail="Рассылка в колокольчик всех существующих аккаунтов игроков." />
    <form className="panel form-panel" onSubmit={send}>
      <h2>Общее уведомление</h2>
      <label>Заголовок<input required maxLength={notificationBroadcastLimits.title} value={title}
        onChange={event => setTitle(event.target.value)} disabled={busy} /></label>
      <label>Сообщение<textarea required rows={4} maxLength={notificationBroadcastLimits.detail} value={detail}
        onChange={event => setDetail(event.target.value)} disabled={busy} /></label>
      {data && <div className="form-total"><span>Аккаунты игроков</span><strong>{metric(data.players)}</strong></div>}
      <button className="button primary" disabled={busy || !title.trim() || !detail.trim()}>
        {busy ? 'Отправляем…' : 'Отправить всем игрокам'}
      </button>
    </form>
    <section className="panel shelf" aria-labelledby="broadcast-history">
      <div className="section-head"><h2 id="broadcast-history">История рассылок</h2></div>
      {error && <p role="alert" className="notice error">{error} <button type="button" onClick={() => setRetry(value => value + 1)}>Обновить</button></p>}
      {data?.entries.length ? <div className="table-wrap"><table>
        <thead><tr><th>Сообщение</th><th>Получатели</th><th>Администратор</th><th>Время</th></tr></thead>
        <tbody>{data.entries.map(entry => <tr key={entry.id}>
          <td className="broadcast-copy"><strong>{entry.title}</strong><p>{entry.detail}</p></td>
          <td>{metric(entry.recipients)}</td><td>{entry.actor}</td><td>{date(entry.created_at)}</td>
        </tr>)}</tbody>
      </table></div> : !error && <Empty>{data ? 'Рассылок пока нет.' : 'Загружаем историю рассылок…'}</Empty>}
    </section>
  </>;
}

export function Admin({ path, ...props }: AdminActions & { path: string }) {
  if (path === 'admin/docs' || path === 'admin/docs/api') return <AdminDocs api={path === 'admin/docs/api'} />;
  return path === 'admin/notifications' ? <BroadcastNotifications {...props} /> : <AdminReports path={path} {...props} />;
}

function AdminReports({ path, refresh, run, busy }: AdminActions & { path: string }) {
  const { api } = useAdminRouting();
  const [days, setDays] = useState(30);
  const [dimension, setDimension] = useState('utm_source');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [data, setData] = useState<AdminSnapshot>();
  const [error, setError] = useState('');
  const [manualRefresh, setManualRefresh] = useState(0);

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get('q') ?? '';
    setDraft(value); setQuery(value);
  }, [path]);
  useEffect(() => {
    if (path !== 'admin/payments') return;
    const refreshOnFocus = () => setManualRefresh(value => value + 1);
    window.addEventListener('focus', refreshOnFocus);
    return () => window.removeEventListener('focus', refreshOnFocus);
  }, [path]);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ q: query, days: String(days), dimension });
    fetch(`${api}?${params}`, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setData(body); setError('');
    }).catch(error => { if (error.name !== 'AbortError') setError(error.message || 'Не удалось открыть админку.'); });
    return () => controller.abort();
  }, [api, query, days, refresh, dimension, manualRefresh]);

  const [title, detail] = labels[path];
  const searchable = ['admin/users', 'admin/transactions', 'admin/payments', 'admin/games'].includes(path);
  const period = ['admin', 'admin/transactions', 'admin/payments', 'admin/games', 'admin/analytics', 'admin/audit'].includes(path);
  return <><PageTitle title={title} detail={detail} action={period ? <select aria-label="Период" value={days} onChange={event => setDays(Number(event.target.value))}>
    {[7, 14, 30].map(value => <option key={value} value={value}>За {value} дней</option>)}</select> : undefined} />
    {searchable && <form className="search-bar" onSubmit={event => { event.preventDefault(); setQuery(draft); }}>
      <label><Search size={17} /><input aria-label="Поиск по пользователю или ID" placeholder="Поиск по пользователю или ID" value={draft} onChange={event => setDraft(event.target.value)} /></label>
      <button className="button secondary small">Найти</button></form>}
    {error ? <p role="alert" className="notice error">{error}</p> : !data ? <Empty>Загружаем данные админки…</Empty> : <div className="stack">
      {(path === 'admin' || path === 'admin/analytics') && <><Metrics state={data} /><Trend state={data} /></>}
      {path === 'admin' && <><div className="actions"><Link href="/admin/users" className="button secondary">Пользователи <ArrowUpRight size={16} /></Link>
        <Link href="/admin/catalog" className="button secondary">Управлять каталогом <Package size={16} /></Link></div>
        <section className="panel shelf"><div className="section-head"><h2>Последние транзакции</h2><Link href="/admin/transactions">Все транзакции <ArrowUpRight size={15} /></Link></div>
          <LedgerTable list={data.ledger.slice(0, 6)} admin /></section></>}
      {path === 'admin/users' && <UsersPanel data={data} run={run} busy={busy} refresh={refresh} />}
      {path === 'admin/catalog' && <Catalog data={data} run={run} busy={busy} />}
      {path === 'admin/payments' && <Payments data={data} run={run} busy={busy} refresh={refresh} reload={() => setManualRefresh(value => value + 1)} />}
      {path === 'admin/games' && <section className="panel shelf"><RoundTable list={data.rounds} admin /></section>}
      {path === 'admin/transactions' && <section className="panel shelf"><LedgerTable list={data.ledger} admin /></section>}
      {path === 'admin/analytics' && <section className="panel shelf"><div className="section-head"><h2>Источники трафика</h2>
        <select className="dimension-select" aria-label="Разрез аналитики" value={dimension} onChange={event => setDimension(event.target.value)}>
          {Object.entries(baseDimensions).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          {Array.from(new Set([...data.subFields, ...(!Object.hasOwn(baseDimensions, dimension) ? [dimension] : [])]))
            .map(field => <option key={field} value={field}>{field}</option>)}
        </select></div>{data.sources.length ? <div className="table-wrap"><table>
        <thead><tr><th>{baseDimensions[dimension as keyof typeof baseDimensions] ?? dimension}</th>{dimension !== 'country' && <th>Регистрации</th>}<th>FTD</th></tr></thead><tbody>
          {data.sources.map(entry => <tr key={entry.source}><td>{dimension === 'country' ? markets[entry.source as keyof typeof markets]?.label ?? entry.source : entry.source}</td>
            {dimension !== 'country' && <td>{metric(entry.registrations)}</td>}<td>{metric(entry.ftd)}</td></tr>)}
        </tbody></table></div> : <Empty>За выбранный период событий пока нет.</Empty>}</section>}
      {path === 'admin/analytics' && <section className="panel shelf"><div className="section-head"><h2>Доставка событий Sandbox</h2><small>Апгрейды за период · {metric(data.counts.games)}</small></div>
        {data.deliveries.length ? <div className="table-wrap"><table><thead><tr><th>Назначение</th><th>Статус</th><th>События</th></tr></thead><tbody>
          {data.deliveries.map(entry => <tr key={`${entry.destination}-${entry.status}`}><td>{deliveryNames[entry.destination] ?? entry.destination}</td><td>{deliveryLabels[entry.status]}</td><td>{metric(entry.total)}</td></tr>)}
        </tbody></table></div> : <Empty>Очередь событий пока пуста.</Empty>}</section>}
      {path === 'admin/audit' && <section className="panel shelf">{data.audit.length ? <div className="table-wrap"><table>
        <thead><tr><th>Действие</th><th>Администратор</th><th>Игрок</th><th>Причина</th><th>Время</th></tr></thead><tbody>
          {data.audit.map(entry => <tr key={entry.id}><td>{auditLabels[entry.action] ?? entry.action}</td><td>{entry.actor}</td>
            <td>{entry.target ?? '—'}</td><td>{entry.reason}</td><td>{date(entry.created_at)}</td></tr>)}</tbody></table></div>
        : <Empty>За выбранный период действий нет.</Empty>}</section>}
    </div>}</>;
}
