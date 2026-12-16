import type { PoolClient } from 'pg';
import { type AccountRestrictions, type LedgerKind, type WithdrawalIssue, type WithdrawalStatus } from '../model';
import { brand, db, Rejected } from './db';

type Wallet = { balance: number; bonus_balance: number };

export async function applyCoins(client: PoolClient, userId: string, amount: number, kind: LedgerKind, referenceId: string) {
  const scope = [brand(), userId];
  const { rows: [wallet] } = await client.query<Wallet>(`SELECT balance, bonus_balance FROM wallets
    WHERE brand_id = $1 AND user_id = $2 FOR UPDATE`, scope);
  if (!wallet) throw new Rejected('Кошелёк не найден.', 404);
  const balance = wallet.balance + amount;
  if (balance < 0 || balance > 1_000_000_000) {
    throw new Rejected(kind === 'upgrade_stake' ? 'На балансе недостаточно Coins для ставки.' : 'Операция выходит за пределы доступного баланса.', 409);
  }
  if (kind === 'refund' && wallet.balance - wallet.bonus_balance < -amount) {
    throw new Rejected('Для возврата недостаточно обычных Coins.', 409);
  }
  const bonusBalance = kind === 'bonus' ? wallet.bonus_balance + amount
    : kind === 'upgrade_stake' ? Math.max(0, wallet.bonus_balance + amount) : wallet.bonus_balance;

  await client.query('UPDATE wallets SET balance = $3, bonus_balance = $4 WHERE brand_id = $1 AND user_id = $2', [...scope, balance, bonusBalance]);
  await client.query(`INSERT INTO coins_ledger (brand_id, user_id, kind, amount, balance_after, bonus_delta, reference_id, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp())`, [...scope, kind, amount, balance, bonusBalance - wallet.bonus_balance, referenceId]);
  return balance;
}

// The caller holds the player's row lock. A stake contributes just once, oldest open wager first.
export async function applyWagerProgress(client: PoolClient, userId: string, stake: number) {
  await client.query(`WITH ordered AS (
    SELECT id, required_coins - played_coins AS remaining,
      COALESCE(SUM(required_coins - played_coins) OVER (
        ORDER BY created_at, id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ), 0) AS ahead
    FROM bonus_wagers WHERE brand_id = $1 AND user_id = $2 AND played_coins < required_coins
  )
  UPDATE bonus_wagers w SET played_coins = w.played_coins + LEAST(ordered.remaining, $3::bigint - ordered.ahead)::bigint,
    updated_at = clock_timestamp() FROM ordered WHERE w.brand_id = $1 AND w.user_id = $2 AND w.id = ordered.id
      AND ordered.ahead < $3::bigint`, [brand(), userId, stake]);
}

export async function readWithdrawal(userId: string, amount: number | null): Promise<WithdrawalStatus> {
  const { rows: [data] } = await db.query<Wallet & AccountRestrictions & { remaining: number }>(`SELECT
    u.banned_at, u.withdrawal_blocked_at, w.balance, w.bonus_balance,
    (SELECT COALESCE(sum(required_coins - played_coins), 0)::float8 FROM bonus_wagers b
      WHERE b.brand_id = u.brand_id AND b.user_id = u.id AND b.required_coins > b.played_coins) AS remaining
    FROM users u JOIN wallets w ON (u.brand_id, u.id) = (w.brand_id, w.user_id)
    WHERE u.brand_id = $1 AND u.id = $2 AND u.role = 'player'`, [brand(), userId]);
  if (!data) throw new Rejected('Кошелёк не найден.', 404);

  const regularBalance = data.balance - data.bonus_balance;
  const issues: WithdrawalIssue[] = [];
  if (data.banned_at) issues.push('account_blocked');
  if (data.withdrawal_blocked_at) issues.push('withdrawal_blocked');
  if (data.remaining > 0) issues.push('wager_incomplete');
  const available = issues.length ? 0 : regularBalance;
  if (amount !== null && amount > regularBalance) {
    if (data.bonus_balance > 0) issues.push('bonus_not_withdrawable');
    if (amount > data.balance) issues.push('insufficient_funds');
  }
  return { banned_at: data.banned_at, withdrawal_blocked_at: data.withdrawal_blocked_at, balance: data.balance,
    bonusBalance: data.bonus_balance, regularBalance, wagerRemaining: data.remaining, available, amount,
    eligible: amount !== null && issues.length === 0, issues };
}
