'use client';

import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { Activity, Zap } from 'lucide-react';
import type { Brand, PublicRound, Snapshot } from '@/lib/model';
import { BrandIcon, Coin, ItemArt, odds } from './ui';

export function BrandLogo({ brand, title = false }: { brand?: Brand; title?: boolean }) {
  const label = brand?.label ?? 'SkinBump';
  if (brand && brand.id !== 'skinup') return <span className="brand-fallback"><Zap size={23} /> {label}</span>;
  return <span className="brand-logo"><Image src="/brand/skinbump-logo.png" width={1672} height={941}
    sizes={title ? '(max-width: 620px) 240px, 350px' : '(max-width: 620px) 150px, 225px'}
    alt={label} loading={title ? 'eager' : undefined} /></span>;
}

const navigation = [
  ['/', 'Апгрейд', 'upgrade'], ['/inventory', 'Инвентарь', 'inventory'], ['/history', 'История', 'history'],
] as const;
const mobileNavigation = [...navigation, ['/profile', 'Профиль', 'profile']] as const;

function isCurrent(href: string, path: string) {
  if (href === '/') return path === '';
  return `/${path}` === href || `/${path}`.startsWith(`${href}/`);
}

function RoundFeed({ rounds }: { rounds: PublicRound[] }) {
  return <aside className={`site-feed${rounds.length ? '' : ' is-empty'}`} aria-label="Последние раунды">
    <div className="feed-title"><Activity size={16} aria-hidden="true" /><h2>Последние раунды</h2></div>
    {rounds.length ? <ul className="feed-list">{rounds.map((round, index) => <li key={`${round.item.id}-${index}`}
      className={`feed-item ${round.won ? 'feed-win' : 'feed-loss'} item-tier-${round.item.tier}`}>
      <ItemArt item={round.item} />
      <div className="feed-info"><strong>{round.item.label}</strong><small><span className="feed-outcome">{round.won ? 'Успех' : 'Неудача'} · </span>{odds(round.chance)}</small></div>
    </li>)}</ul> : <p className="feed-empty"><Activity size={14} aria-hidden="true" />Раундов пока нет</p>}
  </aside>;
}

function SiteFooter({ brand }: { brand?: Brand }) {
  return <footer className="site-footer">
    <div className="site-footer-main">
      <div className="footer-brand"><Link href="/" aria-label={`${brand?.label ?? 'SkinBump'} — главная`}><BrandLogo brand={brand} /></Link>
        <p>Апгрейд виртуальных предметов {brand?.game ?? 'Rust'}.</p></div>
      <nav aria-label="Игра"><h2>Игра</h2><Link href="/">Апгрейд</Link><Link href="/inventory">Инвентарь</Link><Link href="/history">История раундов</Link></nav>
      <nav aria-label="Аккаунт"><h2>Аккаунт</h2><Link href="/profile">Профиль</Link><Link href="/deposit">Пополнение</Link><Link href="/withdraw">Вывод</Link></nav>
    </div>
    <div className="site-footer-base"><span>© {new Date().getFullYear()} {brand?.label ?? 'SkinBump'}</span><span>Coins · тестовая валюта</span></div>
  </footer>;
}

export function SiteShell({ path, state, roundFeed, busy, login, notifications, children }: {
  path: string; state?: Snapshot; roundFeed: PublicRound[]; busy: boolean; login: (next?: string) => void; notifications?: ReactNode; children: ReactNode;
}) {
  const shell = useRef<HTMLDivElement>(null);
  const loggedIn = state?.me?.role === 'player' && state.player;
  const game = path === '';

  function guestNavigation(event: MouseEvent<HTMLAnchorElement>, href: string) {
    if (!game || loggedIn || href === '/' || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    login(href);
  }

  useEffect(() => {
    const element = shell.current;
    if (!element) return;
    const mobile = window.matchMedia('(max-width: 740px)');
    const viewport = window.visualViewport;
    let restingHeight = viewport?.height ?? window.innerHeight;
    let lastHeight = restingHeight;
    let lastField: HTMLElement | null = null;
    let frame = 0;

    function sync() {
      if (!element) return;
      const compact = element.hasAttribute('data-compact-header');
      element.toggleAttribute('data-compact-header', mobile.matches && window.scrollY > (compact ? 44 : 84));

      const focused = document.activeElement;
      const field = focused instanceof HTMLElement && element.contains(focused) && focused.matches(
        'input:not([type]), input:is([type="text"],[type="search"],[type="number"],[type="email"],[type="password"],[type="tel"],[type="url"]), textarea',
      ) ? focused : null;
      const height = viewport?.height ?? window.innerHeight;
      if (!field || !mobile.matches) restingHeight = height;
      const keyboardOpen = Boolean(mobile.matches && field && (viewport?.scale ?? 1) < 1.05
        && Math.max(restingHeight, window.innerHeight) - height > 120);
      const wasOpen = element.hasAttribute('data-keyboard-open');
      element.toggleAttribute('data-keyboard-open', keyboardOpen);
      if (keyboardOpen && field && (!wasOpen || field !== lastField || height < lastHeight - 2)) {
        const bounds = field.getBoundingClientRect();
        const top = viewport?.offsetTop ?? 0;
        const headerHeight = element.querySelector('.site-header-inner')?.getBoundingClientRect().height ?? 0;
        const visibleTop = top + headerHeight + 8;
        const visibleBottom = top + height - 12;
        if (bounds.top < visibleTop || bounds.bottom > visibleBottom) {
          const centered = visibleTop + Math.max(0, (visibleBottom - visibleTop - bounds.height) / 2);
          window.scrollBy({ top: bounds.top - centered, behavior: 'instant' });
        }
      }
      lastHeight = height;
      lastField = field;
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    }
    sync();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    mobile.addEventListener('change', schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      mobile.removeEventListener('change', schedule);
    };
  }, []);

  return <div className="public-shell" ref={shell}>
    <header className="site-header">
      <div className="site-header-inner">
        <Link className="site-home" href="/" aria-label={`${state?.brand.label ?? 'SkinBump'} — главная`}>
          <span className="site-wordmark"><BrandLogo brand={state?.brand} /></span>
          <span className="site-app-mark">{!state || state.brand.id === 'skinup' ?
            <Image src="/brand/favicon-64.png" alt="" width={29} height={29} /> : <Zap size={24} aria-hidden="true" />}</span>
        </Link>
        <nav className="site-nav" aria-label="Главное меню">{navigation.map(([href, label, icon]) =>
          <Link key={href} href={href} onClick={event => guestNavigation(event, href)} aria-current={isCurrent(href, path) ? 'page' : undefined}><BrandIcon name={icon} size={18} />{label}</Link>)}</nav>
        <div className="site-account">{loggedIn ? <>
          <div className="site-balance" aria-label="Баланс Coins"><Coin amount={loggedIn.balance} /></div>
          <Link className="site-icon site-topup" href="/deposit" aria-label="Пополнить" title="Пополнить" aria-current={path === 'deposit' ? 'page' : undefined}>
            <BrandIcon name="deposit" size={18} /><span>Пополнить</span></Link>
          <Link className="site-icon" href="/withdraw" aria-label="Вывод" title="Вывод" aria-current={path === 'withdraw' ? 'page' : undefined}>
            <BrandIcon name="withdraw" size={18} /><span>Вывод</span></Link>
          {notifications}
        </> : <button className="button primary site-login" onClick={() => login()} disabled={busy || !state}>
          <BrandIcon name="login" size={19} /> Войти
        </button>}</div>
      </div>
    </header>
    <div className={game ? 'site-body site-body--game' : 'site-body'}>
      {game && <RoundFeed rounds={roundFeed} />}
      {children}
    </div>
    <SiteFooter brand={state?.brand} />
    <nav className="site-tabbar" aria-label="Меню внизу экрана">{mobileNavigation.map(([href, label, icon]) =>
      <Link key={href} href={href} onClick={event => guestNavigation(event, href)} aria-current={isCurrent(href, path) ? 'page' : undefined}><BrandIcon name={icon} size={23} /><span>{label}</span></Link>)}</nav>
  </div>;
}

