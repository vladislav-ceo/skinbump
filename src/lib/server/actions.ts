import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { accountBlockedMessage, depositMethods, itemKinds, markets, previewCoinUpgrade, previewUpgrade, type Actor, type Item, type Round } from '../model';
import { applyCoins, applyWagerProgress } from './balance';
import { brand, Rejected, transaction } from './db';
import { recordEvent } from './events';
import { demoEnabled } from './session';

const id = z.uuid();
const itemId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/);
const tier = z.number().int().min(1).max(5);
const price = z.number().int().min(1).max(10_000_000);
const multiplier = z.number().int().min(0).max(10_000);
const reason = z.string().trim().min(3).max(240);
const key = { key: id };
export const actionSchema = z.discriminatedUnion('type', [
  z.object({ ...key, type: z.literal('upgrade'), inventoryId: id, target: itemId, quote: z.string().max(240) }),
  z.object({ ...key, type: z.literal('upgrade_coins'), target: itemId, stake: price, quote: z.string().max(240) }),
  z.object({ ...key, type: z.literal('sell'), inventoryId: id, price }),
  z.object({ ...key, type: z.literal('deposit'), country: z.enum(['AM', 'PL', 'BR']), amount: z.number().int().min(1).max(10_000),
    outcome: z.enum(['succeeded', 'failed', 'cancelled']), method: z.enum(depositMethods).optional() }),
  z.object({ ...key, type: z.literal('refund'), depositId: id, reason }),
  z.object({ ...key, type: z.literal('bonus'), userId: id, coins: price, multiplier: multiplier.optional(), reason }),
  z.object({ ...key, type: z.literal('edit_wager'), userId: id, wagerId: id, multiplier, reason }),
  z.object({ ...key, type: z.literal('moderate'), userId: id, banned: z.boolean(), reason }),
  z.object({ ...key, type: z.literal('restrict_withdrawal'), userId: id, blocked: z.boolean(), reason }),
  z.object({ ...key, type: z.literal('item'), id: itemId, label: z.string().trim().min(2).max(80), kind: z.enum(itemKinds), tier, price, active: z.boolean(), reason }),
  z.object({ ...key, type: z.literal('prices'), rows: z.array(z.object({ id: itemId, price, tier })).min(1).max(250), reason }),
]);
type Action = z.infer<typeof actionSchema>;
const isAdminAction = (type: Action['type']) => ['refund', 'bonus', 'edit_wager', 'moderate', 'restrict_withdrawal', 'item', 'prices'].includes(type);

async function ownedItem(client: PoolClient, userId: string, inventoryId: string) {
  const { rows: [row] } = await client.query<{ item_id: string }>(`SELECT item_id FROM inventory
    WHERE brand_id = $1 AND user_id = $2 AND id = $3 AND state = 'owned' FOR UPDATE`, [brand(), userId, inventoryId]);
  if (!row) throw new Rejected('Предмет больше недоступен.', 409);
  return row.item_id;
}

async function upgrade(client: PoolClient, userId: string, action: Extract<Action, { type: 'upgrade' | 'upgrade_coins' }>) {
  const inventoryId = action.type === 'upgrade' ? action.inventoryId : null;
  const sourceId = inventoryId ? await ownedItem(client, userId, inventoryId) : null;
  const ids = sourceId ? [sourceId, action.target] : [action.target];
  const { rows: items } = await client.query<Item>(`SELECT id, label, kind, tier, price, active, art_index FROM items
    WHERE brand_id = $1 AND id = ANY($2::text[]) ORDER BY id FOR SHARE`, [brand(), ids]);
  const source = items.find(item => item.id === sourceId);
  const target = items.find(item => item.id === action.target);
  if (!target || (inventoryId && !source)) throw new Rejected('Предмет не найден в каталоге.', 404);
  const quote = action.type === 'upgrade_coins' ? previewCoinUpgrade(target, action.stake) : source && previewUpgrade(source, target);
  if (!quote || quote.token !== action.quote) throw new Rejected('Условия изменились. Выбери предметы заново.', 409);
  const { rows: [round] } = await client.query<Round>(`INSERT INTO rounds (brand_id, user_id, source_id, target_id,
    source_label, target_label, source_price, target_price, source_tier, target_tier, chance_bp, roll_bp, version, stake_kind)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
  [brand(), userId, inventoryId, target.id, source?.label ?? 'Coins', target.label, quote.stake, target.price,
    source?.tier ?? null, target.tier, quote.chance, randomInt(10_000), quote.version, inventoryId ? 'item' : 'coins']);
  if (inventoryId) {
    await client.query(`UPDATE inventory SET state = 'spent' WHERE brand_id = $1 AND id = $2`, [brand(), inventoryId]);
  } else {
    await applyCoins(client, userId, -quote.stake, 'upgrade_stake', round.id);
  }
  await applyWagerProgress(client, userId, quote.stake);
  let awardId: string | null = null;
  if (round.won) {
    const { rows: [award] } = await client.query<{ id: string }>(`INSERT INTO inventory (brand_id, user_id, item_id)
      VALUES ($1, $2, $3) RETURNING id`, [brand(), userId, target.id]);
    awardId = award.id;
  }
  await recordEvent(client, userId, 'upgrade_complete', { round_id: round.id, won: round.won, source_price: round.source_price, stake_kind: round.stake_kind });
  return { round, awardId };
}

async function sell(client: PoolClient, userId: string, action: Extract<Action, { type: 'sell' }>) {
  const itemId = await ownedItem(client, userId, action.inventoryId);
  const { rows: [item] } = await client.query<{ price: number }>('SELECT price FROM items WHERE brand_id = $1 AND id = $2 FOR SHARE', [brand(), itemId]);
  if (item.price !== action.price) throw new Rejected('Цена изменилась. Проверь новую сумму.', 409);
  await client.query(`UPDATE inventory SET state = 'sold' WHERE brand_id = $1 AND id = $2`, [brand(), action.inventoryId]);
  const balance = await applyCoins(client, userId, item.price, 'sell', action.inventoryId);
  await recordEvent(client, userId, 'inventory_sell', { inventory_id: action.inventoryId, coins: item.price });
  return { balance };
}

async function deposit(client: PoolClient, userId: string, action: Extract<Action, { type: 'deposit' }>) {
  if (!demoEnabled()) throw new Rejected('Тестовые пополнения отключены.', 403);
  const market = markets[action.country];
  const coins = market.coinsPerUnit * action.amount;
  const amountMinor = action.amount * 100;
  const { rows: [payment] } = await client.query<{ id: string; is_first: boolean }>(`INSERT INTO deposits
    (brand_id, user_id, provider, country, currency, amount_minor, coins, state, method, is_first)
    VALUES ($1, $2, 'sandbox', $3, $4, $5, $6, $7, $8,
      $7 = 'succeeded' AND NOT EXISTS (SELECT 1 FROM deposits WHERE brand_id = $1 AND user_id = $2 AND is_first))
    RETURNING id, is_first`, [brand(), userId, action.country, market.currency, amountMinor, coins, action.outcome, action.method ?? null]);
  const data = { deposit_id: payment.id, country: action.country, currency: market.currency, amount_minor: amountMinor, coins,
    ...(action.method ? { payment_method: action.method } : {}) };
  if (action.outcome === 'succeeded') await applyCoins(client, userId, coins, 'deposit', payment.id);
  await recordEvent(client, userId, `deposit_${action.outcome}`, data);
  if (payment.is_first) await recordEvent(client, userId, 'first_deposit', data);
  return { depositId: payment.id, first: payment.is_first };
}

async function audit(client: PoolClient, adminId: string, targetId: string | null, action: string, reason: string, details: object) {
  await client.query(`INSERT INTO audit_log (brand_id, actor_id, target_id, action, reason, details)
    VALUES ($1, $2, $3, $4, $5, $6)`, [brand(), adminId, targetId, action, reason, details]);
}

async function lockPlayer(client: PoolClient, userId: string) {
  const { rowCount } = await client.query(`SELECT id FROM users WHERE brand_id = $1 AND id = $2 AND role = 'player' FOR UPDATE`, [brand(), userId]);
  if (!rowCount) throw new Rejected('Игрок не найден.', 404);
}

async function applyAdminAction(client: PoolClient, actorId: string, action: Action) {
  switch (action.type) {
    case 'moderate': {
      await lockPlayer(client, action.userId);
      await client.query(`UPDATE users SET banned_at = CASE WHEN $3 THEN COALESCE(banned_at, now()) ELSE NULL END
        WHERE brand_id = $1 AND id = $2`, [brand(), action.userId, action.banned]);
      await audit(client, actorId, action.userId, action.banned ? 'ban' : 'unban', action.reason, {});
      return { ok: true };
    }
    case 'restrict_withdrawal': {
      await lockPlayer(client, action.userId);
      await client.query(`UPDATE users SET withdrawal_blocked_at = CASE WHEN $3 THEN COALESCE(withdrawal_blocked_at, now()) ELSE NULL END
        WHERE brand_id = $1 AND id = $2`, [brand(), action.userId, action.blocked]);
      await audit(client, actorId, action.userId, action.blocked ? 'withdrawal_block' : 'withdrawal_unblock', action.reason, {});
      return { ok: true };
    }
    case 'bonus': {
      await lockPlayer(client, action.userId);
      const wagerId = randomUUID();
      const multiplierHundredths = action.multiplier ?? 0;
      const balance = await applyCoins(client, action.userId, action.coins, 'bonus', wagerId);
      await client.query(`INSERT INTO bonus_wagers (brand_id, id, user_id, bonus_coins, multiplier_hundredths)
        VALUES ($1, $2, $3, $4, $5)`, [brand(), wagerId, action.userId, action.coins, multiplierHundredths]);
      await audit(client, actorId, action.userId, 'bonus', action.reason,
        { coins: action.coins, wager_id: wagerId, multiplier_hundredths: multiplierHundredths });
      return { balance, wagerId };
    }
    case 'edit_wager': {
      await lockPlayer(client, action.userId);
      const params = [brand(), action.userId, action.wagerId];
      const { rows: [wager] } = await client.query<{ multiplier_hundredths: number }>(`SELECT multiplier_hundredths FROM bonus_wagers
        WHERE brand_id = $1 AND user_id = $2 AND id = $3 FOR UPDATE`, params);
      if (!wager) throw new Rejected('Бонусный вейджер не найден.', 404);
      await client.query(`UPDATE bonus_wagers SET multiplier_hundredths = $4, updated_at = clock_timestamp()
        WHERE brand_id = $1 AND user_id = $2 AND id = $3`, [...params, action.multiplier]);
      await audit(client, actorId, action.userId, 'wager_edit', action.reason,
        { wager_id: action.wagerId, previous_multiplier_hundredths: wager.multiplier_hundredths, multiplier_hundredths: action.multiplier });
      return { ok: true };
    }
    case 'refund': {
      const { rows: [owner] } = await client.query<{ user_id: string }>(`SELECT user_id FROM deposits WHERE brand_id = $1 AND id = $2`, [brand(), action.depositId]);
      if (!owner) throw new Rejected('Пополнение не найдено.', 404);
      await lockPlayer(client, owner.user_id);
      const { rows: [payment] } = await client.query<{ coins: number }>(`UPDATE deposits SET state = 'refunded', refunded_at = now()
        WHERE brand_id = $1 AND id = $2 AND state = 'succeeded' RETURNING coins`, [brand(), action.depositId]);
      if (!payment) throw new Rejected('Возврат возможен для успешного пополнения один раз.', 409);
      await applyCoins(client, owner.user_id, -payment.coins, 'refund', action.depositId);
      await audit(client, actorId, owner.user_id, 'refund', action.reason, { deposit_id: action.depositId, coins: payment.coins });
      await recordEvent(client, owner.user_id, 'deposit_refunded', { deposit_id: action.depositId, coins: payment.coins });
      return { ok: true };
    }
    case 'item': {
      const { key: _key, type: _type, reason: note, ...item } = action;
      await client.query(`INSERT INTO items (brand_id, id, label, kind, tier, price, active)
        VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (brand_id, id)
        DO UPDATE SET label = EXCLUDED.label, kind = EXCLUDED.kind, tier = EXCLUDED.tier, price = EXCLUDED.price,
          active = EXCLUDED.active, updated_at = now()`, [brand(), item.id, item.label, item.kind, item.tier, item.price, item.active]);
      await audit(client, actorId, null, 'item_update', note, item);
      return { ok: true };
    }
    case 'prices': {
      const ids = action.rows.map(item => item.id);
      if (new Set(ids).size !== ids.length) throw new Rejected('В импорте есть повторяющиеся ID.');
      const { rowCount } = await client.query(`SELECT id FROM items WHERE brand_id = $1 AND id = ANY($2::text[]) ORDER BY id FOR UPDATE`, [brand(), ids]);
      if (rowCount !== ids.length) throw new Rejected('В импорте есть неизвестные ID предметов.', 404);
      await client.query(`UPDATE items i SET price = next.price, tier = next.tier, updated_at = now()
        FROM jsonb_to_recordset($2::jsonb) AS next(id text, price integer, tier smallint)
        WHERE i.brand_id = $1 AND i.id = next.id`, [brand(), JSON.stringify(action.rows)]);
      await audit(client, actorId, null, 'price_import', action.reason, { items: action.rows });
      return { updated: ids.length };
    }
    default: throw new Rejected('Неизвестная операция.');
  }
}

export async function perform(actor: Actor, action: Action) {
  if ((actor.role === 'admin') !== isAdminAction(action.type)) throw new Rejected('Недостаточно прав.', 403);
  const fingerprint = createHash('sha256').update(JSON.stringify(action)).digest('hex');
  return transaction(async client => {
    const { rows: [current] } = await client.query<{ banned_at: string | null }>(`SELECT banned_at FROM users WHERE brand_id = $1 AND id = $2 FOR UPDATE`, [brand(), actor.id]);
    if (!current || current.banned_at) throw new Rejected(accountBlockedMessage, 403);
    const { rows: [receipt] } = await client.query<{ fingerprint: string; response: object }>(`SELECT fingerprint, response
      FROM action_receipts WHERE brand_id = $1 AND user_id = $2 AND action_key = $3`, [brand(), actor.id, action.key]);
    if (receipt) {
      if (receipt.fingerprint !== fingerprint) throw new Rejected('Ключ операции уже использован.', 409);
      return receipt.response;
    }
    let result: object;
    switch (action.type) {
      case 'upgrade':
      case 'upgrade_coins': result = await upgrade(client, actor.id, action); break;
      case 'sell': result = await sell(client, actor.id, action); break;
      case 'deposit': result = await deposit(client, actor.id, action); break;
      default: result = await applyAdminAction(client, actor.id, action);
    }
    await client.query(`UPDATE users SET last_seen_at = now() WHERE brand_id = $1 AND id = $2`, [brand(), actor.id]);
    await client.query(`INSERT INTO action_receipts (brand_id, user_id, action_key, fingerprint, response)
      VALUES ($1, $2, $3, $4, $5)`, [brand(), actor.id, action.key, fingerprint, result]);
    return result;
  });
}
