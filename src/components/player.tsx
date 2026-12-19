'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { flushSync } from 'react-dom';
import { ArrowRight, ArrowUpRight, FlaskConical, Minus, Plus, QrCode, Wallet } from 'lucide-react';
import stakeThumb from '../../image/6.png';
import wheelPointer from '../../image/7.png';
import { coinStakeLimits, markets, previewCoinUpgrade, previewUpgrade, type Country, type InventoryItem, type Item, type PaymentMethodOption, type PublicRound, type Round, type Snapshot, type StakeKind } from '@/lib/model';
import { gameHref, roundHref, type GameDraft } from '@/lib/game-draft';
import { BrandLogo } from './site-shell';
import { initialCatalogView, InventoryCards, TargetCatalog, type CatalogView } from './item-browser';
import { BrandIcon, Coin, CoinMark, DepositHistory, ItemArt, LedgerTable, metric, odds, PageTitle, RoundTable, Slot, type Run, type SaleFeedback } from './ui';

type Props = { state: Snapshot; run: Run; busy: boolean; login: (next?: string) => void };
type Quote = NonNullable<ReturnType<typeof previewUpgrade>>;
type CoinLimits = NonNullable<ReturnType<typeof coinStakeLimits>>;
type StakeSelection = {
  mode?: StakeKind;
  sourceId?: string;
  targetId?: string;
  amount?: string;
};
type AttemptView = { mode: StakeKind; source?: InventoryItem; target: Item; quote: Quote; inventory: InventoryItem[] };
type Attempt = AttemptView & ({ stage: 'pending' } | { stage: 'spinning' | 'result'; round: Round; awardId: string | null });
type ArenaShelf = 'inventory' | 'target';
type ArenaMemory = { selection: StakeSelection; catalog: CatalogView; shelf?: ArenaShelf; scroll: number };
const spinMs = 2250;
const smallChanceBp = 100;
const reducedMotionQuery = '(prefers-reduced-motion: reduce)';

function readArenaMemory(key: string, draft: GameDraft): ArenaMemory | undefined {
  if (typeof window === 'undefined' || !window.matchMedia('(max-width: 740px)').matches || Object.values(draft).some(Boolean)) return;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null') as (ArenaMemory & { selection: {
      item?: Pick<StakeSelection, 'sourceId' | 'targetId'>; coins?: Pick<StakeSelection, 'targetId' | 'amount'>;
    } }) | null;
    if (!saved?.selection || !saved.catalog?.filters || !Number.isFinite(saved.scroll)) return;
    const { mode, sourceId, targetId, amount, item, coins } = saved.selection;
    const activeTarget = mode === 'coins' ? coins?.targetId : item?.targetId;
    return { ...saved, selection: { mode, sourceId: sourceId ?? item?.sourceId,
      targetId: targetId ?? activeTarget ?? item?.targetId ?? coins?.targetId, amount: amount ?? coins?.amount } };
  } catch { /* Storage may be unavailable in this browser. */ }
}

function MobileStakeBar({ target, quote, wheel }: { target: Item; quote?: Quote | null; wheel: RefObject<HTMLDivElement | null> }) {
  const [wheelVisible, setWheelVisible] = useState(true);

  useEffect(() => {
    const node = wheel.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) => setWheelVisible(entry.isIntersecting), { rootMargin: '-56px 0px -59px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [wheel]);

  return <aside className="mobile-stake" data-visible={wheelVisible ? undefined : true} aria-label="Текущая ставка">
    <ItemArt item={target} />
    <div className="mobile-stake-copy"><strong title={target.label}>{target.label}</strong>
      <small>{quote ? <>{metric(quote.stake)} Coins <span>· {odds(quote.chance)}</span></> : 'Укажи ставку'}</small></div>
    <a href="#game-board" className="button secondary small">К раунду</a>
  </aside>;
}

function UpgradeWheel({ chance, round, spinning, onStop }: { chance?: number; round: Round | null; spinning: boolean; onStop: () => void }) {
  return <div className={`upgrade-wheel${chance === undefined ? ' wheel-idle' : ''}${spinning ? ' wheel-spinning' : ''}${round && !spinning && round.won ? ' wheel-won' : ''}`}
    style={{ '--slice': `${(chance ?? 0) * .036}deg`, '--stop': `${-(round?.roll_bp ?? 0) * .036}deg`, '--spin-time': `${spinMs}ms` } as CSSProperties}>
    <div className="wheel-rotor" aria-hidden="true" onAnimationEnd={event => {
      if (event.target === event.currentTarget && event.animationName === 'spin-rotor') onStop();
    }}>
      <span className="wheel-track" />
      {chance !== undefined && chance > 0 && chance <= smallChanceBp && <span className="wheel-chance-end" />}
    </div>
    <Image className="wheel-pointer" src={wheelPointer} alt="" sizes="44px" draggable={false} />
    <div className="wheel-value">
      <Image src="/brand/favicon.png" width={96} height={96} alt="" />
      {chance !== undefined && <div className="wheel-odds"><span>Шанс успеха</span><strong>{odds(chance)}</strong></div>}
    </div>
  </div>;
}

function CoinStakeControls({ limits, amount, balance, valid, locked, concealed, setAmount }: {
  limits: CoinLimits; amount: string; balance?: number; valid: boolean; locked: boolean; concealed: boolean; setAmount: (value: string) => void;
}) {
  const { min, max, initial } = limits;
  const parsed = Number(amount);
  const stake = Number.isFinite(parsed) ? parsed : min;
  const withinLimits = (value: number) => Math.min(max, Math.max(min, value));
  const sliderValue = withinLimits(Math.round(stake));
  const sliderPercent = max === min ? 0 : (sliderValue - min) * 100 / (max - min);
  const byBalance = Math.min(balance ?? 0, max);
  const canUseBalance = byBalance >= min;
  return <div className="stake-inputs" data-concealed={concealed || undefined} aria-hidden={concealed || undefined}>
    <div className="stake-stepper">
      <button type="button" aria-label="Уменьшить ставку на один" disabled={locked || stake <= min}
        onClick={() => setAmount(String(withinLimits(Math.ceil(stake) - 1)))}><Minus size={15} /></button>
      <input id="coin-amount" aria-label="Сумма ставки, Coins" type="number" inputMode="numeric" min={min} max={max} step="1" value={amount}
        aria-invalid={!valid} aria-describedby={!valid ? 'coin-amount-range' : undefined} disabled={locked} onChange={event => setAmount(event.target.value)} />
      <button type="button" aria-label="Увеличить ставку на один" disabled={locked || stake >= max}
        onClick={() => setAmount(String(withinLimits(Math.floor(stake) + 1)))}><Plus size={15} /></button>
    </div>
    {!valid && <small id="coin-amount-range" className="stake-validation" role="status">Допустимо {min === max ? metric(min) : `${metric(min)}–${metric(max)}`} Coins</small>}
    <div className="stake-slider" style={{ '--stake-progress': `${sliderPercent}%` } as CSSProperties}>
      <span className="stake-slider-track" aria-hidden="true">
        <Image className="stake-slider-thumb" src={stakeThumb} alt="" sizes="38px" draggable={false} />
      </span>
      <input aria-label="Изменить ставку" type="range" min={min} max={max} step="1"
        value={sliderValue} aria-valuetext={`${metric(sliderValue)} Coins`} disabled={locked || min === max} onChange={event => setAmount(event.target.value)} />
    </div>
    <div className="stake-presets" role="group" aria-label="Быстрые ставки">
      <button type="button" disabled={locked} aria-pressed={stake === min} onClick={() => setAmount(String(min))}>Мин</button>
      <button type="button" disabled={locked} aria-pressed={stake === initial} title={`Половина цены · ${metric(initial)} Coins`}
        onClick={() => setAmount(String(initial))}>Половина цены</button>
      <button type="button" disabled={locked || !canUseBalance} aria-pressed={canUseBalance && stake === byBalance}
        title={canUseBalance ? `${metric(byBalance)} Coins по балансу` : 'На балансе меньше минимальной ставки'}
        onClick={() => setAmount(String(byBalance))}>По балансу</button>
    </div>
  </div>;
}

export function Upgrade({ state, run, busy, login, draft, holdRoundFeed, sale }: Props & {
  draft: GameDraft; holdRoundFeed: (rounds: PublicRound[] | null) => void; sale?: SaleFeedback;
}) {
  const memoryKey = `skinbump:mobile-arena:${state.brand.id}:${state.me?.id ?? 'guest'}`;
  const [resumed] = useState(() => readArenaMemory(memoryKey, draft));
  const [selection, setSelection] = useState<StakeSelection>(() => resumed?.selection ?? ({
    mode: draft.mode,
    sourceId: draft.source,
    targetId: draft.target ?? draft.itemTarget,
    amount: draft.stake ? String(draft.stake) : undefined,
  }));
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [saleId, setSaleId] = useState('');
  const [mobileShelf, setMobileShelf] = useState(resumed?.shelf);
  const [catalogView, setCatalogView] = useState(resumed?.catalog ?? initialCatalogView);
  const memory = useRef({ selection, catalog: catalogView, shelf: mobileShelf });
  const submittingRound = useRef(false);
  const focusRoundResult = useRef(false);
  const gameBoard = useRef<HTMLElement>(null);
  const roundActions = useRef<HTMLDivElement>(null);
  const wheel = useRef<HTMLDivElement>(null);
  const shelves = useRef<HTMLDivElement>(null);
  const inventoryShelf = useRef<HTMLElement>(null);
  const targetShelf = useRef<HTMLElement>(null);
  const targetSearchInput = useRef<HTMLInputElement>(null);
  const owned = state.player?.inventory ?? [];
  const mode = selection.mode ?? (state.player && !owned.length ? 'coins' : 'item');
  const activeShelf = mobileShelf ?? (mode === 'coins' ? 'target' : 'inventory');
  const shelfTabs: ArenaShelf[] = mode === 'coins' ? ['target', 'inventory'] : ['inventory', 'target'];
  const source = selection.sourceId ? owned.find(item => item.inventoryId === selection.sourceId) : owned[0];
  const eligible = state.catalog.filter(item => mode === 'coins' ? coinStakeLimits(item) : !source || previewUpgrade(source, item));
  const selectedTarget = state.catalog.find(item => item.id === selection.targetId);
  const target = selectedTarget ?? (state.player ? eligible[0] : undefined);
  const limits = target && mode === 'coins' ? coinStakeLimits(target) : null;
  const amountText = selection.amount ?? (limits ? String(limits.initial) : '');
  const stake = Number(amountText);
  const quote = target ? mode === 'coins' ? previewCoinUpgrade(target, stake) : source ? previewUpgrade(source, target) : null : null;
  const balance = state.player?.balance ?? 0;
  const banned = Boolean(state.me?.banned_at);
  const animating = attempt?.stage === 'pending' || attempt?.stage === 'spinning';
  const locked = busy || animating;
  const result = attempt?.stage === 'result' ? attempt.round : null;
  const round = attempt && 'round' in attempt ? attempt.round : null;
  const displayMode = attempt?.mode ?? mode;
  const displaySource = attempt ? attempt.source : source;
  const displayTarget = attempt?.target ?? target;
  const displayQuote = attempt?.quote ?? quote;
  const displayLimits = displayMode === 'coins' && displayTarget ? coinStakeLimits(displayTarget) : null;
  let targetNote: string | undefined;
  if (!attempt && mode === 'item' && source && target && !quote) {
    targetNote = target.price <= source.price ? 'Цель должна стоить дороже ставки'
      : target.tier < source.tier ? 'Уровень цели ниже уровня ставки' : 'Этот предмет не подходит для цели';
  }
  const missingCoins = state.player && mode === 'coins' && quote ? Math.max(0, quote.stake - balance) : 0;
  const awardId = attempt?.stage === 'result' && owned.some(item => item.inventoryId === attempt.awardId) ? attempt.awardId : null;
  const visibleInventory = animating ? attempt.inventory : owned;
  const resultName = result?.won ? result.target_label : result?.stake_kind === 'coins'
    ? `Списано ${metric(result.source_price)} Coins` : result ? `Списан предмет ${result.source_label}` : '';
  const announcement = attempt?.stage === 'pending' ? 'Запускаем апгрейд.' : attempt?.stage === 'spinning' ? 'Колесо вращается.'
    : result ? (result.won ? `Выигрыш. ${resultName} добавлен в инвентарь.` : `Апгрейд не удался. ${resultName}.`) : '';

  useLayoutEffect(() => {
    memory.current = { selection, catalog: catalogView, shelf: mobileShelf };
  }, [selection, catalogView, mobileShelf]);

  useEffect(() => {
    if (!resumed) return;
    let scrollFrame = 0;
    // The new route and catalogue must both have finished laying out before restoring the viewport.
    const frame = requestAnimationFrame(() => {
      scrollFrame = requestAnimationFrame(() => window.scrollTo({ top: resumed.scroll, behavior: 'instant' }));
    });
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(scrollFrame); };
  }, [resumed]);

  useEffect(() => {
    const mobile = window.matchMedia('(max-width: 740px)');
    let scroll = window.scrollY;
    let savedOnExit = false;
    function trackScroll() { if (!savedOnExit) scroll = window.scrollY; }
    function save() {
      if (!mobile.matches || savedOnExit) return;
      try { sessionStorage.setItem(memoryKey, JSON.stringify({ ...memory.current, scroll })); }
      catch { /* The current arena remains usable when storage is disabled. */ }
    }
    function saveBeforeNavigation(event: MouseEvent) {
      if (!mobile.matches || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || (link.target && link.target !== '_self')) return;
      const destination = new URL(link.href);
      if (destination.origin !== location.origin || destination.pathname === location.pathname) return;
      scroll = window.scrollY;
      save();
      savedOnExit = true;
    }
    function resumePage() { savedOnExit = false; trackScroll(); }
    window.addEventListener('scroll', trackScroll, { passive: true });
    window.addEventListener('pagehide', save);
    window.addEventListener('pageshow', resumePage);
    document.addEventListener('click', saveBeforeNavigation, true);
    return () => {
      save();
      window.removeEventListener('scroll', trackScroll);
      window.removeEventListener('pagehide', save);
      window.removeEventListener('pageshow', resumePage);
      document.removeEventListener('click', saveBeforeNavigation, true);
    };
  }, [memoryKey]);

  const finishSpin = useCallback(() => {
    if (attempt?.stage !== 'spinning') return;
    setAttempt({ ...attempt, stage: 'result' });
    holdRoundFeed(null);
  }, [attempt, holdRoundFeed]);

  useEffect(() => {
    if (attempt?.stage !== 'spinning') return;
    const motion = window.matchMedia(reducedMotionQuery);
    if (motion.matches) { finishSpin(); return; }
    const timer = window.setTimeout(finishSpin, spinMs + 200);
    function onMotionChange(event: MediaQueryListEvent) { if (event.matches) finishSpin(); }
    motion.addEventListener('change', onMotionChange);
    return () => {
      window.clearTimeout(timer);
      motion.removeEventListener('change', onMotionChange);
    };
  }, [attempt?.stage, finishSpin]);

  useEffect(() => () => holdRoundFeed(null), [holdRoundFeed]);

  useEffect(() => {
    if (!result || !focusRoundResult.current) return;
    focusRoundResult.current = false;
    if (document.activeElement === document.body || roundActions.current?.contains(document.activeElement)) {
      roundActions.current?.querySelector<HTMLElement>('[data-round-primary]')?.focus({ preventScroll: true });
    }
  }, [result]);

  async function play(event: ReactMouseEvent<HTMLButtonElement>) {
    if (!target || !quote || locked || banned || missingCoins || submittingRound.current) return;
    const input = mode === 'coins' ? { type: 'upgrade_coins', target: target.id, stake: quote.stake, quote: quote.token }
      : source && { type: 'upgrade', inventoryId: source.inventoryId, target: target.id, quote: quote.token };
    if (!input) return;
    submittingRound.current = true;
    focusRoundResult.current = event.detail === 0 || event.currentTarget.matches(':focus-visible');
    const view = { mode, source, target, quote, inventory: owned };
    holdRoundFeed(state.recentRounds);
    setAttempt({ ...view, stage: 'pending' });
    const response = await run<{ round: Round; awardId: string | null }>(input);
    submittingRound.current = false;
    if (!response) {
      focusRoundResult.current = false;
      setAttempt(null);
      holdRoundFeed(null);
      return;
    }
    const reduced = window.matchMedia(reducedMotionQuery).matches;
    setAttempt({ ...view, stage: reduced ? 'result' : 'spinning', round: response.round, awardId: response.awardId });
    if (reduced) holdRoundFeed(null);
  }

  function chooseMode(next: StakeKind) {
    if (next === mode) return;
    setSelection(current => ({
      ...current,
      mode: next,
      sourceId: current.sourceId ?? source?.inventoryId,
      targetId: target?.id,
    }));
    setAttempt(null);
    setMobileShelf(undefined);
  }

  function chooseItem(sourceId: string, targetId?: string) {
    setSelection(current => ({ ...current, mode: 'item', sourceId, targetId }));
    setAttempt(null);
    if (mode !== 'item') setMobileShelf(undefined);
  }

  function chooseTarget(item: Item, nextMode = mode) {
    setSelection(current => {
      const { amount } = current;
      const keepAmount = current.targetId === item.id || previewCoinUpgrade(item, Number(amount));
      return {
        ...current,
        mode: nextMode,
        targetId: item.id,
        amount: keepAmount ? amount : undefined,
      };
    });
    setAttempt(null);
    if (nextMode !== mode) setMobileShelf(undefined);
  }

  function setCoinAmount(amount: string) {
    setSelection(current => ({ ...current, targetId: target?.id, amount }));
  }

  function awardAsStake() {
    if (!awardId) return;
    flushSync(() => chooseItem(awardId));
    gameBoard.current?.querySelector<HTMLElement>('.slot-stake')?.focus({ preventScroll: true });
  }

  function focusShelf(shelf: ArenaShelf) {
    const section = (shelf === 'target' ? targetShelf : inventoryShelf).current;
    if (!section) return;
    const mobile = window.matchMedia('(max-width: 740px)').matches;
    if (mobile) flushSync(() => setMobileShelf(shelf));
    const control = shelf === 'target' ? targetSearchInput.current : section.querySelector<HTMLButtonElement>('.item-actions .primary:not(:disabled)');
    (control && !control.disabled ? control : section).focus({ preventScroll: true });
    (mobile ? shelves.current ?? section : section).scrollIntoView({ block: 'start' });
  }
  function openShelf(event: ReactMouseEvent<HTMLAnchorElement>, shelf: ArenaShelf) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (state.player) focusShelf(shelf);
    else login();
  }
  const openTargetShelf = (event: ReactMouseEvent<HTMLAnchorElement>) => openShelf(event, 'target');
  const openInventoryShelf = (event: ReactMouseEvent<HTMLAnchorElement>) => openShelf(event, 'inventory');

  function editStake() {
    if (!result) return;
    if (result.stake_kind === 'item' && owned.length) {
      flushSync(() => setAttempt(null));
      focusShelf('inventory');
      return;
    }
    flushSync(() => {
      if (result.stake_kind === 'item' && displayTarget) chooseTarget(displayTarget, 'coins');
      else setAttempt(null);
    });
    const input = gameBoard.current?.querySelector<HTMLInputElement>('#coin-amount');
    if (!input) { focusShelf('target'); return; }
    input.focus({ preventScroll: true });
    input.select();
    input.scrollIntoView({ block: 'center' });
  }

  function startNewRound() {
    flushSync(() => {
      if (result?.won) {
        const nextTarget = state.catalog.find(item => item.id === displayTarget?.id && coinStakeLimits(item)) ?? state.catalog.find(coinStakeLimits);
        if (nextTarget) chooseTarget(nextTarget, 'coins');
        else chooseMode('coins');
      }
      setAttempt(null);
    });
    roundActions.current?.querySelector<HTMLElement>('.primary:not(:disabled)')?.focus({ preventScroll: true });
  }

  let primaryAction = <button type="button" className="button primary" aria-disabled={locked || undefined} onClick={play}>
    {animating && <span className="round-spinner" aria-hidden="true" />}
    {attempt?.stage === 'pending' ? 'Запускаем…' : animating ? 'Вращение…' : 'Апгрейд'}
  </button>;
  if (!animating && banned) {
    primaryAction = <button className="button primary" disabled>Игра недоступна</button>;
  } else if (!animating && (!target || (mode === 'coins' && !limits))) {
    primaryAction = <a href="#target-shelf" className="button primary" onClick={openTargetShelf}>Выбрать цель</a>;
  } else if (!animating && !state.player) {
    primaryAction = <button className="button primary" disabled={busy} onClick={() => login()}>Войти для апгрейда</button>;
  } else if (!animating && !quote && mode === 'item' && target && coinStakeLimits(target)) {
    primaryAction = <button className="button primary" disabled={busy} onClick={() => chooseTarget(target, 'coins')}>Выбрать ставку Coins</button>;
  } else if (!animating && !quote) {
    primaryAction = <a className="button primary" href={mode === 'coins' ? '#coin-amount' : '#inventory-shelf'}
      onClick={mode === 'item' ? openInventoryShelf : undefined}>Выбрать ставку</a>;
  } else if (!animating && missingCoins && target && quote) {
    primaryAction = <Link href={gameHref({ mode: 'coins', target: target.id, stake: quote.stake,
      source: selection.sourceId ?? source?.inventoryId }, '/deposit')} className="button primary">Пополнить Coins</Link>;
  }

  return <>
    <header className="arena-heading"><h1><BrandLogo brand={state.brand} title /><span className="sr-only"> — Апгрейдер</span></h1></header>
    <section ref={gameBoard} id="game-board" className="upgrade-panel" aria-label="Игровое поле">
      <div className="arena-controls"><div className="stake-switch" role="group" aria-label="Вид ставки">
        <button aria-pressed={displayMode === 'item'} disabled={locked} onClick={() => state.player ? chooseMode('item') : login(gameHref({ mode: 'item', target: target?.id }))}><BrandIcon name="inventory" size={17} /> Предмет</button>
        <button aria-pressed={displayMode === 'coins'} disabled={locked} onClick={() => state.player ? chooseMode('coins') : login(gameHref({ mode: 'coins', target: target?.id }))}><CoinMark size={18} /> Coins</button>
      </div></div>
      <div className="upgrade-board">
        {displayMode === 'coins' ? <div className="slot coin-slot"><span className="slot-label coin-slot-label"><CoinMark size={16} /> Ставка Coins</span>
          {displayLimits ? <div className="coin-stake-content"><CoinStakeControls limits={displayLimits} amount={attempt ? String(attempt.quote.stake) : amountText}
            balance={state.player?.balance} valid={!!displayQuote} locked={locked || !!attempt} concealed={!!attempt} setAmount={setCoinAmount} />
            {attempt && <strong>{metric(attempt.quote.stake)}</strong>}</div>
            : <a href="#target-shelf" className="slot-prompt" onClick={openTargetShelf}>Выбери цель</a>}
        </div> : <Slot item={displaySource} kind="stake" href="#inventory-shelf" onClick={openInventoryShelf} />}
        <div className="chance-block" ref={wheel}><UpgradeWheel chance={displayQuote?.chance} round={round} spinning={attempt?.stage === 'spinning'} onStop={finishSpin} /></div>
        <Slot item={displayTarget} kind="target" href="#target-shelf" onClick={openTargetShelf} note={targetNote} />
      </div>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
      <div className="round-action-region" ref={roundActions}>
        {result ? <div className={`round-result ${result.won ? 'won' : 'lost'}`}>
          {result.won && displayTarget && <div className={`round-prize item-tier-${displayTarget.tier}`}><ItemArt item={displayTarget} /></div>}
          <div className="round-copy">
            <div className="round-kicker"><small><BrandIcon name={result.won ? 'success' : 'failure'} size={15} />
              {result.won ? 'Выигрыш' : 'Апгрейд не удался'}</small></div>
            <h2 title={resultName}>{resultName}</h2>
            {!result.won && <Link href={roundHref(result.id)}>Детали раунда <ArrowUpRight size={13} /></Link>}
          </div>
          <div className="round-result-actions">{result.won ? <>
            <Link href="/inventory" className="button primary" data-round-primary>В инвентарь</Link>
            {awardId && <button type="button" className="button secondary" disabled={locked || banned} onClick={awardAsStake}>Поставить выигрыш</button>}
            <button type="button" className="button round-next" disabled={locked || banned} onClick={startNewRound}>Новый раунд</button>
          </> : <>
            <button type="button" className="button primary" data-round-primary disabled={banned} onClick={editStake}>Изменить ставку</button>
            <button type="button" className="button secondary" onClick={startNewRound}>Новый раунд</button>
          </>}</div>
        </div> : <div className="upgrade-footer">
          {primaryAction}
          {missingCoins > 0 && !banned && !animating && <small>Не хватает {metric(missingCoins)} Coins</small>}
        </div>}
      </div>
    </section>
    {displayTarget && <MobileStakeBar target={displayTarget} quote={displayQuote} wheel={wheel} />}
    <div ref={shelves} className="arena-shelves" data-active-shelf={activeShelf}>
      <div className="arena-shelf-tabs" role="group" aria-label="Выбор предметов">{shelfTabs.map(shelf =>
        <button type="button" key={shelf} aria-controls={`${shelf}-shelf`} aria-pressed={activeShelf === shelf} onClick={() => setMobileShelf(shelf)}>
          {shelf === 'inventory' ? <><BrandIcon name="inventory" size={17} /> Инвентарь</> : <><BrandIcon name="catalog" set="game" size={17} /> Цели апгрейда</>}
        </button>)}</div>
      <section ref={inventoryShelf} id="inventory-shelf" tabIndex={-1} className="panel arena-shelf"><div className="arena-shelf-head"><h2>Мой инвентарь</h2>
        {state.player && <Link href="/inventory">Открыть <ArrowUpRight size={15} /></Link>}</div>
        {state.player ? <div className="arena-shelf-body inventory-shelf-body"><InventoryCards items={visibleInventory} sale={sale}
          selected={displayMode === 'item' ? displaySource?.inventoryId : undefined} staking={!locked && !banned} compact
          onStake={item => chooseItem(item.inventoryId, target?.id)} onSell={item => setSaleId(item.inventoryId)} /></div>
          : <div className="guest-inventory"><h3>Войди, чтобы открыть инвентарь</h3>
            <button className="button primary" type="button" disabled={busy} onClick={() => login()}>Войти</button>
          </div>}
      </section>
      <section ref={targetShelf} id="target-shelf" tabIndex={-1} className="panel arena-shelf"><div className="arena-shelf-head"><h2>Предметы для апгрейда</h2></div>
        <TargetCatalog items={eligible} selected={displayTarget?.id} locked={locked} balance={mode === 'coins' ? state.player?.balance : undefined} view={catalogView} setView={setCatalogView}
          searchRef={targetSearchInput} chooseTarget={item => {
            if (state.player) chooseTarget(item);
            else login(gameHref({ mode: 'coins', target: item.id }));
          }} />
      </section>
    </div>
    {saleId && <SaleDialog item={owned.find(item => item.inventoryId === saleId)} busy={busy} banned={banned} run={run} onClose={() => setSaleId('')} />}
  </>;
}

export function PlayerGate({ login }: Pick<Props, 'state' | 'login'>) {
  return <section className="panel access"><BrandIcon name="profile" size={25} /><h2>Войди в аккаунт</h2>
    <button className="button primary" onClick={() => login()}>Войти</button></section>;
}

function SaleDialog({ item, busy, banned, run, onClose }: { item?: InventoryItem; busy: boolean; banned: boolean; run: Run; onClose: () => void }) {
  const [saleError, setSaleError] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  async function sell() {
    if (!item || busy || banned) return;
    setSaleError(false);
    if (await run({ type: 'sell', inventoryId: item.inventoryId, price: item.price })) {
      dialog.current?.close();
    } else {
      setSaleError(true);
    }
  }

  return <dialog ref={dialog} className="panel sale-dialog" aria-labelledby="sale-title" onClose={onClose}>
    <h2 id="sale-title">Продажа предмета</h2>
    {item ? <><p>{item.label} будет списан из инвентаря.</p><div className="form-total"><span>К зачислению</span><Coin amount={item.price} /></div>
      {saleError && <div role="alert" className="notice error">Продажа не прошла. Проверь цену и повтори.</div>}
      <div className="actions"><button className="button secondary" onClick={() => dialog.current?.close()}>Отмена</button>
        <button className="button primary" disabled={busy || banned} onClick={() => void sell()}>Подтвердить продажу</button></div></>
      : <div className="actions"><p>Предмет больше недоступен.</p><button className="button secondary" onClick={() => dialog.current?.close()}>Закрыть</button></div>}
  </dialog>;
}

export function Inventory({ state, login, busy, run, sale }: Props & { sale?: SaleFeedback }) {
  const [saleId, setSaleId] = useState('');
  const saleItem = state.player?.inventory.find(item => item.inventoryId === saleId);
  const banned = Boolean(state.me?.banned_at);

  return <><PageTitle title="Инвентарь" detail="Предметы можно использовать в апгрейде или продать за Coins." />
    {!state.player ? <PlayerGate state={state} login={login} /> : <section className="panel shelf">
      <InventoryCards items={state.player.inventory} sale={sale} staking={!busy && !banned} onSell={item => setSaleId(item.inventoryId)} />
    </section>}
    {saleId && <SaleDialog item={saleItem} busy={busy} banned={banned} run={run} onClose={() => setSaleId('')} />}
  </>;
}

export function DepositPage({ state, login, run, busy, draft }: Props & { draft: GameDraft }) {
  const [options, setOptions] = useState<{ managed: boolean; methods: PaymentMethodOption[] }>();
  const [optionsError, setOptionsError] = useState(false);
  const [selected, setSelected] = useState('');
  const [country, setCountry] = useState<Country>('AM');
  const [amount, setAmount] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<{ method: PaymentMethodOption; managed: boolean; country: Country; amount: number } | null>(null);
  const [checkoutError, setCheckoutError] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const market = markets[country];
  const returnStake = draft.mode === 'coins' && draft.target ? draft.stake : undefined;
  const returnTarget = returnStake ? state.catalog.find(item => item.id === draft.target) : undefined;
  const shortfall = Math.max(0, (returnStake ?? 0) - (state.player?.balance ?? 0));
  const amountText = amount ?? String(shortfall ? Math.min(10_000, Math.ceil(shortfall / market.coinsPerUnit)) : 500);
  const units = Number(amountText);
  const valid = Number.isInteger(units) && units >= 1 && units <= 10_000;
  const banned = Boolean(state.me?.banned_at);
  const method = options?.methods.find(option => option.id === selected) ?? options?.methods[0];
  const signedIn = Boolean(state.player);

  useEffect(() => {
    if (!signedIn || !state.demo) return;
    const controller = new AbortController();
    let loading = false;
    async function refreshMethods() {
      if (loading || document.visibilityState === 'hidden') return;
      loading = true;
      try {
        const response = await fetch('/api/payment-methods', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Payment methods unavailable');
        setOptions(await response.json());
        setOptionsError(false);
      } catch {
        if (!controller.signal.aborted) setOptionsError(true);
      } finally { loading = false; }
    }
    void refreshMethods();
    window.addEventListener('focus', refreshMethods);
    const timer = window.setInterval(refreshMethods, 7000);
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', refreshMethods); };
  }, [signedIn, state.demo]);

  useEffect(() => {
    if (checkout && !dialog.current?.open) dialog.current?.showModal();
  }, [checkout]);

  function openCheckout(event: FormEvent) {
    event.preventDefault();
    if (!valid || !state.demo || banned || busy || !method || !options || optionsError) return;
    setCheckoutError(false);
    setCheckout({ country, method, managed: options.managed, amount: units });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!checkout || busy || banned) return;
    setCheckoutError(false);
    const payment = await run({ type: 'deposit', country: checkout.country, amount: checkout.amount,
      method: checkout.method.kind, ...(checkout.managed && { methodId: checkout.method.id }) });
    if (!payment) { setCheckoutError(true); return; }
    setAmount(null);
    dialog.current?.close();
  }

  return <><PageTitle title="Пополнение" detail="Тестовая заявка на зачисление Coins." action={<span className="badge demo"><FlaskConical size={14} /> Тестовые платежи</span>} />
    {!state.player ? <PlayerGate state={state} login={login} /> : !state.demo ? <p className="notice warning">Тестовые пополнения отключены.</p> : <>
      <form className="panel form-panel" onSubmit={openCheckout}>
      <div className="section-head"><h2>Параметры платежа</h2><Wallet size={20} /></div>
      {returnStake && <div className="deposit-stake">
        {returnTarget && <strong>{returnTarget.label}</strong>}
        <span>Ставка <Coin amount={returnStake} /></span>
        {shortfall > 0 && <small>Не хватает {metric(shortfall)} Coins</small>}
      </div>}
      <fieldset className="deposit-methods" disabled={busy || !!state.me?.banned_at}>
        <legend>Способ пополнения</legend>
        <div>{options?.methods.map(option => <label key={option.id}>
          <input type="radio" name="payment-method" value={option.id} checked={method?.id === option.id} onChange={() => setSelected(option.id)} />
          <span>{option.kind === 'sbp' ? <QrCode size={20} aria-hidden="true" /> : <BrandIcon name={option.kind === 'mir' ? 'deposit' : 'coins'} size={22} />}
            {option.name}</span>
        </label>)}</div>
      </fieldset>
      {!method && <p role="status">{optionsError || options ? 'Сейчас нет доступных способов пополнения.' : 'Загружаем способы пополнения…'}</p>}
      <label>Страна<select value={country} onChange={event => setCountry(event.target.value as Country)}>
        {Object.entries(markets).map(([id, entry]) => <option key={id} value={id}>{entry.label} · {entry.currency}</option>)}</select></label>
      <label>Сумма, {market.currency}<input required type="number" min="1" max="10000" step="1" value={amountText} onChange={event => setAmount(event.target.value)} /></label>
      <div className="form-total"><span>К зачислению после подтверждения</span><Coin amount={valid ? units * market.coinsPerUnit : 0} /></div>
      <button className="button primary" disabled={!valid || busy || banned || !method || optionsError}>Перейти к оплате <ArrowRight size={16} /></button>
      {returnStake && <Link href={gameHref(draft)} className="button secondary">Вернуться к ставке</Link>}
      </form>
      {state.player.deposits.length > 0 && <section className="panel shelf"><h2>История пополнений</h2><DepositHistory list={state.player.deposits} /></section>}
      {checkout && <dialog ref={dialog} className="panel player-dialog" aria-labelledby="checkout-title" onClose={() => setCheckout(null)}
        onCancel={event => { if (busy) event.preventDefault(); }}>
        <form className="form-panel" autoComplete="off" noValidate onSubmit={submit}>
          <div className="section-head"><h2 id="checkout-title">Тестовая оплата</h2><span className="badge demo">Sandbox</span></div>
          <div className="form-total"><span>{checkout.method.name}</span><strong>{metric(checkout.amount)} {markets[checkout.country].currency}</strong></div>
          {checkout.method.kind === 'mir' && <>
            <p className="checkout-help">Используй вымышленные значения. Поля карты остаются в браузере.</p>
            <label>Тестовый номер карты<input type="text" autoComplete="off" placeholder="Любое тестовое значение" maxLength={64} /></label>
            <div className="checkout-fields">
              <label>Дата<input type="text" autoComplete="off" placeholder="ММ/ГГ" maxLength={32} /></label>
              <label>CVV<input type="text" autoComplete="off" placeholder="123" maxLength={16} /></label>
            </div>
          </>}
          {checkoutError && <p className="notice error" role="alert">Не удалось отправить заявку. Повтори отправку.</p>}
          <button className="button primary" disabled={busy || banned}>{busy ? 'Отправляем…' : 'Отправить на подтверждение'}</button>
          <button className="button secondary" type="button" disabled={busy} onClick={() => dialog.current?.close()}>Отмена</button>
        </form>
      </dialog>}
    </>}</>;
}

export function History({ state, login }: Props) {
  const player = state.player;
  return <><PageTitle title="История" detail="Апгрейды, пополнения и изменения баланса." />
    {!player ? <PlayerGate state={state} login={login} /> : <div className="stack">
      <section className="panel shelf"><h2>Апгрейды</h2><RoundTable list={player.rounds} /></section>
      <section className="panel shelf"><h2>Пополнения</h2><DepositHistory list={player.deposits} /></section>
      <section className="panel shelf"><h2>Журнал Coins</h2><LedgerTable list={player.ledger} /></section>
    </div>}</>;
}

export function Profile({ state, login, busy, logout }: Pick<Props, 'state' | 'login' | 'busy'> & { logout: () => void }) {
  const player = state.player;
  const progress = player?.wagerProgress;
  return <><PageTitle title="Профиль" detail="Данные тестового аккаунта." />
    {!player || !state.me ? <PlayerGate state={state} login={login} /> : <section className="panel form-panel">
      <h2>{state.me.name}</h2><dl className="details-list"><div><dt>ID игрока</dt><dd className="break">{state.me.id}</dd></div>
        <div><dt>Обычные Coins</dt><dd><Coin amount={player.balance - player.bonusBalance} /></dd></div>
        <div><dt>Бонусные Coins</dt><dd><Coin amount={player.bonusBalance} /></dd></div>
        <div><dt>Статус</dt><dd>{state.me.banned_at ? 'Заблокирован' : 'Активен'}</dd></div></dl>
      {!!progress?.required && <div className="wager-progress"><h2>Вейджер</h2>
        <progress aria-label="Оборот по вейджеру" value={progress.played} max={progress.required} />
        <small>{metric(progress.played)} из {metric(progress.required)} Coins оборота
          {progress.played < progress.required ? ` · осталось ${metric(progress.required - progress.played)}` : ' · выполнен'}</small></div>}
      <Link className="button secondary" href="/deposit"><BrandIcon name="deposit" size={20} /> Пополнить Coins</Link>
      <Link className="button secondary" href="/withdraw"><BrandIcon name="withdraw" size={20} /> Вывод Coins</Link>
      <Link className="button secondary" href="/history">История операций <ArrowRight size={16} /></Link>
      <button className="button profile-logout" type="button" onClick={logout} disabled={busy}><BrandIcon name="logout" size={20} /> Выйти из аккаунта</button>
    </section>}</>;
}
