'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FlaskConical } from 'lucide-react';
import { accountBlockedMessage, withdrawalBlockedMessage, type Snapshot, type WithdrawalStatus } from '@/lib/model';
import { PlayerGate } from './player';
import { Coin, metric, PageTitle } from './ui';

async function readConditions(params: URLSearchParams, signal: AbortSignal): Promise<WithdrawalStatus> {
  const response = await fetch(`/api/withdrawal?${params}`, { cache: 'no-store', signal });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error ?? 'Не удалось проверить условия вывода.');
  return body;
}

export function Withdrawal({ state, login }: { state: Snapshot; login: () => void }) {
  const [amount, setAmount] = useState('');
  const [status, setStatus] = useState<WithdrawalStatus>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController>(null);
  const amountCoins = Number(amount);
  const validAmount = /^\d+$/.test(amount) && Number.isSafeInteger(amountCoins) && amountCoins >= 1 && amountCoins <= 1_000_000_000;
  const playerId = state.me?.id;
  const balance = state.player?.balance;
  const wagerRemaining = state.player && state.player.wagerProgress.required - state.player.wagerProgress.played;
  const bannedAt = state.me?.banned_at;
  const withdrawalBlockedAt = state.me?.withdrawal_blocked_at;

  useEffect(() => {
    if (!playerId) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(false); setError('');
    readConditions(new URLSearchParams(), controller.signal).then(setStatus).catch(failure => {
      if (failure.name !== 'AbortError') setError(failure.message);
    });
    return () => {
      controller.abort();
      request.current?.abort();
      request.current = null;
    };
  }, [playerId, balance, wagerRemaining, bannedAt, withdrawalBlockedAt]);

  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validAmount) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(''); setPending(true);
    try {
      setStatus(await readConditions(new URLSearchParams({ amount: String(amountCoins) }), controller.signal));
    } catch (failure) {
      if (failure instanceof Error && failure.name !== 'AbortError') setError(failure.message);
    } finally {
      if (!request.current || request.current === controller) setPending(false);
    }
  }

  const checked = status?.amount === amountCoins && validAmount && !pending ? status : null;
  const blocked = bannedAt || withdrawalBlockedAt || status?.banned_at || status?.withdrawal_blocked_at;
  const remaining = status?.wagerRemaining ?? wagerRemaining ?? 0;
  const available = blocked || remaining ? 0 : status?.available;
  const ordinary = status?.regularBalance ?? ((balance ?? 0) - (state.player?.bonusBalance ?? 0));
  const bonus = status?.bonusBalance ?? state.player?.bonusBalance ?? 0;
  const hasBonusInAmount = validAmount && bonus > 0 && amountCoins > ordinary;

  return <><PageTitle title="Вывод Coins" detail="Проверка суммы и условий тестового вывода."
    action={<span className="badge demo"><FlaskConical size={14} /> Демо</span>} />
    {!state.player ? <PlayerGate state={state} login={login} /> : <>
      {status?.banned_at && !bannedAt && <p role="alert" className="notice error">{accountBlockedMessage}</p>}
      {status?.withdrawal_blocked_at && !withdrawalBlockedAt && <p role="alert" className="notice warning">{withdrawalBlockedMessage}</p>}
      {remaining > 0 && <p role="alert" className="notice warning">Вейджер ещё не выполнен. Осталось {metric(remaining)} Coins оборота.</p>}
      <form className="panel form-panel" onSubmit={check}>
        <h2>Баланс для вывода</h2>
        <dl className="details-list">
          <div><dt>Обычные Coins</dt><dd><Coin amount={ordinary} /></dd></div>
          <div><dt>Бонусные Coins</dt><dd><Coin amount={bonus} /></dd></div>
          <div><dt>Доступно к выводу</dt><dd>{available === undefined ? '…' : <Coin amount={available} />}</dd></div>
        </dl>
        <p>Бонусные Coins вывести нельзя.</p>
        <div className="withdraw-amount"><label>Сумма, Coins<input name="amount" type="number" inputMode="numeric" min="1" max="1000000000" step="1" value={amount}
          onChange={event => { setAmount(event.target.value); setError(''); }} required /></label>
          <button className="button secondary" type="button" disabled={!available || pending}
            onClick={() => { setAmount(String(available ?? 0)); setError(''); }}>Макс</button></div>
        <button className="button primary" disabled={pending || !validAmount}>{pending ? 'Проверяем…' : 'Проверить вывод'}</button>
        {error && <p role="alert" className="notice error">{error}</p>}
        {(hasBonusInAmount || checked?.issues.includes('bonus_not_withdrawable')) && <p role="alert" className="notice warning">В сумме есть бонусные Coins. Укажи сумму в пределах обычного баланса.</p>}
        {((validAmount && amountCoins > ordinary + bonus) || checked?.issues.includes('insufficient_funds')) && <p role="alert" className="notice warning">На балансе недостаточно Coins для этой суммы.</p>}
        {checked?.eligible && !blocked && !remaining && <p role="status" className="notice">Условия выполнены. {metric(amountCoins)} Coins проходят тестовую проверку.</p>}
      </form>
    </>}</>;
}
