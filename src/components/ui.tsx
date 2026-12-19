'use client';

import type { CSSProperties, MouseEventHandler, ReactNode } from 'react';
import { AdminLink as Link, useAdminRouting } from './admin-routing';
import Image from 'next/image';
import { depositMethodLabels, kindLabels, markets, type Deposit, type InventoryItem, type Item, type Ledger, type Round } from '@/lib/model';
import { roundHref } from '@/lib/game-draft';

const itemIcons = { component: 'supply-box', armor: 'vest', tool: 'hatchet', relic: 'elite-crate', weapon: 'rifle' };
export const numbers = new Intl.NumberFormat('ru-RU');
export const metric = (amount: number) => numbers.format(amount);
export const date = (value: string) => new Date(value).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
export const odds = (bp: number) => `${numbers.format(bp / 100)}%`;
export const coinKinds: Record<string, string> = { deposit: 'Пополнение', refund: 'Возврат', sell: 'Продажа предмета', bonus: 'Бонус', upgrade_stake: 'Ставка Coins' };
export const paymentState: Record<string, string> = { pending: 'На подтверждении', succeeded: 'Зачислен', failed: 'Отклонён', cancelled: 'Отменён', refunded: 'Возвращён' };
export type Run = <T extends object = Record<string, unknown>>(input: Record<string, unknown>, message?: string) => Promise<T | null>;
export type SaleFeedback = { item: InventoryItem; index: number };

export function BrandIcon({ name, size = 20, set = 'ui' }: { name: string; size?: number; set?: 'ui' | 'game' }) {
  const { assets } = useAdminRouting();
  return <Image src={`${assets}/brand/icons/${set}/${name}.png`} alt="" className="brand-icon" width={size} height={size} unoptimized />;
}

export function CoinMark({ size = 20 }: { size?: number }) {
  const { assets } = useAdminRouting();
  return <Image src={`${assets}/brand/skinbump-coin.png`} alt="" className="coin-mark" width={size} height={size} unoptimized={Boolean(assets)} />;
}

export function Coin({ amount }: { amount: number }) {
  return <span className="coin"><CoinMark size={18} />{metric(amount)}</span>;
}

export function PageTitle({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) {
  return <header className="page-title"><div><h1>{title}</h1><p>{detail}</p></div>{action}</header>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

const spriteColumns = [28, 267, 505, 742, 979, 1217];
const spriteRows = [[113, 87], [273, 79], [424, 79], [572, 90], [727, 89], [882, 112]];
// Horizontal bounds of the item artwork within each atlas tile.
const spriteWidths = [
  [5,199], [0,204], [0,204], [4,199], [3,201], [7,191],
  [20,176], [1,203], [1,203], [2,202], [2,202], [1,203],
  [9,192], [38,147], [39,137], [55,115], [9,188], [4,198],
  [20,165], [54,120], [50,113], [54,110], [64,81], [48,112],
  [39,131], [41,122], [40,124], [59,82], [41,123], [45,126],
  [47,111], [57,93], [28,144], [29,146], [28,151], [59,91],
];

export function ItemArt({ item }: { item: Item }) {
  const { assets } = useAdminRouting();
  const index = item.art_index;
  const row = index === null ? undefined : spriteRows[Math.floor(index / spriteColumns.length)];
  if (index !== null && row) {
    const [y, height] = row;
    const [offset, width] = spriteWidths[index];
    const x = spriteColumns[index % spriteColumns.length] + offset;
    const crop = {
      '--art-aspect': width / height,
      backgroundSize: `${1448 / width * 100}% ${1086 / height * 100}%`,
      backgroundPosition: `${x / (1448 - width) * 100}% ${y / (1086 - height) * 100}%`,
      ...(assets && { backgroundImage: `url('${assets}/art/rust-catalog.png')` }),
    } as CSSProperties;
    return <span className="item-art has-art" aria-hidden="true"><span className="atlas-crop" style={crop} /></span>;
  }
  return <span className={`item-art tier-${item.tier}`} aria-hidden="true"><BrandIcon name={itemIcons[item.kind]} set="game" size={44} /></span>;
}

export function ItemCard({ item, action, selected, onClick, disabled, compact, leaving }: {
  item: Item; action?: ReactNode; selected?: boolean; onClick?: () => void; disabled?: boolean; compact?: boolean; leaving?: boolean;
}) {
  const body = <>{!compact && <span className={`tier-label tier-${item.tier}`}>Уровень {item.tier}</span>}<ItemArt item={item} />
    <strong title={item.label}>{item.label}</strong><span className="item-meta">{!compact && kindLabels[item.kind]}<Coin amount={item.price} /></span>
    {selected && <span className="item-selection" aria-hidden="true"><BrandIcon name="success" size={17} /></span>}</>;
  const className = `item-card item-tier-${item.tier}${selected ? ' selected' : ''}${leaving ? ' item-leaving' : ''}`;
  if (onClick) return <button type="button" className={`${className} selectable`} aria-pressed={selected} onClick={onClick} disabled={disabled}>{body}</button>;
  return <article className={className} aria-hidden={leaving}>{body}{action}</article>;
}

export function RoundTable({ list, admin = false, adminLink = admin }: { list: (Round & { name?: string })[]; admin?: boolean; adminLink?: boolean }) {
  if (!list.length) return <Empty>История апгрейдов пуста.</Empty>;
  return <div className="table-wrap"><table><thead><tr>{admin && <th>Игрок</th>}
    <th>Ставка</th><th>Цель</th><th>Шанс / ролл</th><th>Результат</th><th>Время</th></tr></thead><tbody>
    {list.map(round => <tr key={round.id}>{admin && <td>{round.name}<small className="row-id">{round.id}</small></td>}
      <td>{round.stake_kind === 'coins' ? `${metric(round.source_price)} Coins` : round.source_label}</td>
      <td>{round.target_label}<small className="row-id">{metric(round.target_price)} Coins</small></td>
      <td>{odds(round.chance_bp)} / {odds(round.roll_bp)}{admin && <small className="row-id">{round.version}</small>}</td>
      <td className={round.won ? 'positive' : 'negative'}>{round.won ? 'Успех' : 'Неудача'}</td>
      <td>{date(round.created_at)}<Link className="row-id detail-link" href={roundHref(round.id, adminLink)}>Открыть раунд</Link></td></tr>)}
    </tbody></table></div>;
}

export function DepositHistory({ list }: { list: Deposit[] }) {
  if (!list.length) return <Empty>Тестовых пополнений пока нет.</Empty>;
  return <div className="table-wrap"><table><thead><tr><th>Страна</th><th>Способ</th><th>Тестовая сумма</th><th>Coins</th><th>Статус</th><th>Время</th></tr></thead><tbody>
    {list.map(entry => <tr key={entry.id}><td>{markets[entry.country]?.label ?? entry.country}</td><td>{entry.method_name ?? (entry.method ? depositMethodLabels[entry.method] : '—')}</td>
      <td>{metric(entry.amount_minor / 100)} {entry.currency}</td>
      <td>{metric(entry.coins)}</td><td>{paymentState[entry.state]} {entry.is_first && <span className="badge">FTD</span>}</td><td>{date(entry.created_at)}</td></tr>)}
    </tbody></table></div>;
}

export function Slot({ item, kind, href, onClick, note }: {
  item?: Item; kind: 'stake' | 'target'; href: string; onClick?: MouseEventHandler<HTMLAnchorElement>; note?: string;
}) {
  const stake = kind === 'stake';
  const label = item ? (stake ? 'Ставка' : 'Цель') : (stake ? 'Выбери ставку' : 'Выбери цель');
  return <a href={href} onClick={onClick} className={`slot slot-${kind}${item ? ` slot-filled item-tier-${item.tier}` : ''}${note ? ' slot-has-note' : ''}`}><span className="slot-label">{label}</span>{item ? <>
    <ItemArt item={item} />
    <div className="slot-item-details">{note && <small className="slot-note" role="status">{note}</small>}
      <div className="slot-item-name"><strong title={item.label}>{item.label}</strong></div>
      <Coin amount={item.price} /></div>
  </> : <span className="slot-empty" aria-hidden="true"><BrandIcon name={stake ? 'inventory-transfer' : 'target'} set="game" size={80} /></span>}</a>;
}

export function LedgerTable({ list, admin = false, adminLink = admin }: { list: (Ledger & { name?: string })[]; admin?: boolean; adminLink?: boolean }) {
  if (!list.length) return <Empty>Пока нет операций с Coins.</Empty>;
  return <div className="table-wrap"><table><thead><tr>{admin && <th>Игрок</th>}<th>Операция</th><th>Изменение</th><th>Баланс</th><th>Время</th></tr></thead>
    <tbody>{list.map(entry => <tr key={entry.id}>{admin && <td>{entry.name}</td>}<td>{coinKinds[entry.kind] ?? entry.kind}
      {entry.kind === 'upgrade_stake' && <Link className="row-id detail-link" href={roundHref(entry.reference_id, adminLink)}>Открыть раунд</Link>}</td>
      <td className={entry.amount > 0 ? 'positive' : 'negative'}>{entry.amount > 0 ? '+' : ''}{metric(entry.amount)}</td>
      <td>{metric(entry.balance_after)}</td><td>{date(entry.created_at)}</td></tr>)}</tbody></table></div>;
}
