'use client';

import { useEffect, useState } from 'react';
import { AdminLink as Link, useAdminRouting } from './admin-routing';
import { ArrowLeft } from 'lucide-react';
import type { Round } from '@/lib/model';
import { date, Empty, metric, odds, PageTitle } from './ui';

export function RoundDetails({ id, admin }: { id: string; admin: boolean }) {
  const { api } = useAdminRouting();
  const [round, setRound] = useState<Round & { name: string }>();
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const route = admin ? `${api}/rounds/` : '/api/rounds/';
    fetch(`${route}${encodeURIComponent(id)}`, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setRound(data);
    }).catch(error => { if (error.name !== 'AbortError') setError(error.message); });
    return () => controller.abort();
  }, [admin, api, id]);

  return <><PageTitle title="Детали раунда" detail="Условия и результат, зафиксированные сервером."
    action={<Link className="button secondary small" href={admin ? '/admin/games' : '/history'}><ArrowLeft size={15} /> Назад</Link>} />
    {error ? <p role="alert" className="notice error">{error}</p> : !round ? <Empty>Загружаем раунд…</Empty> : <section className="panel form-panel">
      <h2 className={round.won ? 'positive' : 'negative'}>{round.won ? 'Апгрейд успешен' : 'Апгрейд не удался'}</h2>
      <small className="break">{round.id} · {date(round.created_at)}</small>
      <dl className="details-list">
        {admin && <div><dt>Игрок</dt><dd>{round.name}</dd></div>}
        <div><dt>Ставка</dt><dd>{round.stake_kind === 'coins' ? `${metric(round.source_price)} Coins`
          : `${round.source_label} · ${metric(round.source_price)} Coins`}</dd></div>
        <div><dt>Цель</dt><dd>{round.target_label} · {metric(round.target_price)} Coins</dd></div>
        <div><dt>Шанс успеха</dt><dd>{odds(round.chance_bp)}</dd></div>
        <div><dt>Ролл</dt><dd>{odds(round.roll_bp)}</dd></div>
        <div><dt>Получено</dt><dd>{round.won ? round.target_label : '—'}</dd></div>
        <div><dt>Версия расчёта</dt><dd>{round.version}</dd></div>
      </dl>
      <small>Раунд выигрывает, если ролл меньше шанса успеха.</small>
    </section>}</>;
}
