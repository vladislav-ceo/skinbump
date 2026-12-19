'use client';

import { useEffect, useState, type Ref } from 'react';
import Link from 'next/link';
import { coinStakeLimits, itemKinds, kindLabels, type InventoryItem, type Item, type ItemKind } from '@/lib/model';
import { gameHref } from '@/lib/game-draft';
import { BrandIcon, Coin, Empty, ItemCard, metric, type SaleFeedback } from './ui';

function ItemSearch({ label, value, onChange, disabled, inputRef }: {
  label: string; value: string; onChange: (value: string) => void; disabled?: boolean; inputRef?: Ref<HTMLInputElement>;
}) {
  return <div className="item-search">
    <BrandIcon name="search" size={17} />
    <input ref={inputRef} aria-label={label} placeholder="Найти предмет" value={value} disabled={disabled} onChange={event => onChange(event.target.value)} />
    {value && <button type="button" aria-label="Очистить поиск" disabled={disabled} onClick={() => onChange('')}><BrandIcon name="close" size={15} /></button>}
  </div>;
}

const catalogPageSize = 16;
const initialFilters = { query: '', tier: '', kind: '' as ItemKind | '', min: '', max: '', affordable: false };
export const initialCatalogView = { filters: initialFilters, sort: 'high' as 'low' | 'high', limit: catalogPageSize, filtersOpen: false };
export type CatalogView = typeof initialCatalogView;

export function TargetCatalog({ items, selected, locked, balance, chooseTarget, searchRef, view, setView }: {
  items: Item[]; selected?: string; locked: boolean; balance?: number; chooseTarget: (item: Item) => void; searchRef: Ref<HTMLInputElement>;
  view: CatalogView; setView: (view: CatalogView) => void;
}) {
  const { filters, sort, limit, filtersOpen } = view;
  const { query, tier, kind, min, max, affordable } = filters;
  const invalidRange = min !== '' && max !== '' && Number(min) > Number(max);
  const visible = invalidRange ? [] : items.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase())
    && (!tier || item.tier === Number(tier)) && (!kind || item.kind === kind)
    && (!min || item.price >= Number(min)) && (!max || item.price <= Number(max))
    && (!affordable || balance === undefined || (coinStakeLimits(item)?.initial ?? Infinity) <= balance));
  visible.sort((a, b) => sort === 'high' ? b.price - a.price : a.price - b.price);

  function update(values: Partial<typeof initialFilters>) {
    setView({ ...view, filters: { ...filters, ...values }, limit: catalogPageSize });
  }

  const chips: { label: string; clear: Partial<typeof initialFilters> }[] = [];
  if (tier) chips.push({ label: `Уровень ${tier}`, clear: { tier: '' } });
  if (kind) chips.push({ label: kindLabels[kind], clear: { kind: '' } });
  if (min) chips.push({ label: `От ${metric(Number(min))}`, clear: { min: '' } });
  if (max) chips.push({ label: `До ${metric(Number(max))}`, clear: { max: '' } });
  if (affordable && balance !== undefined) chips.push({ label: 'По балансу', clear: { affordable: false } });

  return <>
    <div className="arena-shelf-body">
      <div className="arena-search">
        <ItemSearch inputRef={searchRef} label="Найти цель" value={query} onChange={query => update({ query })} disabled={locked} />
        <label className="catalog-sort"><BrandIcon name="sort" size={17} /><select aria-label="Сортировка целей" value={sort} disabled={locked}
          onChange={event => setView({ ...view, sort: event.target.value === 'high' ? 'high' : 'low', limit: catalogPageSize })}>
          <option value="high">Сначала дороже</option><option value="low">Сначала дешевле</option>
        </select></label>
      </div>
      <details className="arena-options" open={filtersOpen} onToggle={event => {
        if (event.currentTarget.open !== filtersOpen) setView({ ...view, filtersOpen: event.currentTarget.open });
      }}><summary><BrandIcon name="filters" size={16} /> Фильтры</summary><div className="target-filters">
        <input aria-label="Цена от" type="number" min="0" placeholder="Цена от" value={min} disabled={locked}
          aria-invalid={invalidRange} aria-describedby={invalidRange ? 'catalog-price-error' : undefined} onChange={event => update({ min: event.target.value })} />
        <input aria-label="Цена до" type="number" min="0" placeholder="Цена до" value={max} disabled={locked}
          aria-invalid={invalidRange} aria-describedby={invalidRange ? 'catalog-price-error' : undefined} onChange={event => update({ max: event.target.value })} />
        <select aria-label="Уровень цели" value={tier} disabled={locked} onChange={event => update({ tier: event.target.value })}>
          <option value="">Все уровни</option>{[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>Уровень {value}</option>)}
        </select>
        <select aria-label="Тип цели" value={kind} disabled={locked} onChange={event => update({ kind: event.target.value as ItemKind | '' })}>
          <option value="">Все типы</option>{itemKinds.map(value => <option key={value} value={value}>{kindLabels[value]}</option>)}
        </select>
        {balance !== undefined && <label className="checkbox"><input type="checkbox" checked={affordable} disabled={locked}
          onChange={event => update({ affordable: event.target.checked })} /> Хватает на стартовую ставку</label>}
      </div></details>
      {(chips.length > 0 || query) && <div className="filter-chips" aria-label="Активные фильтры">
        {chips.map(chip => <button key={chip.label} type="button" aria-label={`Убрать фильтр ${chip.label}`} disabled={locked} onClick={() => update(chip.clear)}>
          {chip.label}<BrandIcon name="close" size={12} /></button>)}
        <button className="filter-reset" type="button" disabled={locked} onClick={() => update(initialFilters)}>Сбросить фильтры</button>
      </div>}
      {invalidRange ? <p className="catalog-price-error" role="status" id="catalog-price-error">Цена «от» должна быть меньше или равна цене «до».</p> :
        visible.length ? <div className="arena-item-grid">{visible.slice(0, limit).map(item => <ItemCard key={item.id} item={item} compact
          selected={item.id === selected} disabled={locked} onClick={() => chooseTarget(item)} />)}</div> : <Empty>По выбранным условиям целей нет.</Empty>}
    </div>
    {visible.length > limit && <div className="arena-pages"><button type="button" className="button secondary" disabled={locked} onClick={() => setView({ ...view, limit: limit + catalogPageSize })}>
      Показать ещё <span>· {Math.min(catalogPageSize, visible.length - limit)}</span></button></div>}
  </>;
}

export function InventoryCards({ items, sale, selected, staking, onStake, onSell, compact }: {
  items: InventoryItem[]; sale?: SaleFeedback; selected?: string; staking: boolean; onStake?: (item: InventoryItem) => void;
  onSell: (item: InventoryItem) => void; compact?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('low');
  const [animatedSale, setAnimatedSale] = useState(sale);
  const leaving = sale && sale !== animatedSale && !items.some(item => item.inventoryId === sale.item.inventoryId) ? sale : undefined;

  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setAnimatedSale(leaving), window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180);
    return () => clearTimeout(timer);
  }, [leaving]);

  const available = [...items];
  if (leaving) available.splice(leaving.index, 0, leaving.item);
  const visible = available.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()));
  if (sort === 'high') visible.sort((a, b) => b.price - a.price);
  if (sort === 'name') visible.sort((a, b) => a.label.localeCompare(b.label));

  return <>
    <div className="arena-search inventory-search">
      <ItemSearch label="Найти в инвентаре" value={query} onChange={setQuery} />
      <label className="catalog-sort"><BrandIcon name="sort" size={17} /><select aria-label="Сортировка инвентаря" value={sort} onChange={event => setSort(event.target.value)}>
        <option value="low">Сначала дешевле</option><option value="high">Сначала дороже</option><option value="name">По названию</option>
      </select></label>
    </div>
    {visible.length ? <div className={compact ? 'arena-item-grid' : 'item-grid inventory-grid'}>{visible.map(item => {
      const sold = leaving?.item.inventoryId === item.inventoryId;
      return <ItemCard key={item.inventoryId} item={item} compact={compact} leaving={sold} selected={!sold && selected === item.inventoryId}
        action={<div className="item-actions">
          {onStake || sold || !staking ? <button type="button" className="button primary small" disabled={sold || !staking} onClick={() => onStake?.(item)}>Поставить</button>
            : <Link className="button primary small" href={gameHref({ mode: 'item', source: item.inventoryId })}>Поставить</Link>}
          <button type="button" className="button inventory-sell small" disabled={sold || !staking}
            aria-label={`Продать ${item.label} за ${metric(item.price)} Coins`} onClick={() => onSell(item)}>Продать{!compact && <Coin amount={item.price} />}</button>
        </div>} />;
    })}</div> : <Empty>{query ? 'Совпадений нет.' : 'Инвентарь пуст.'}</Empty>}
  </>;
}
