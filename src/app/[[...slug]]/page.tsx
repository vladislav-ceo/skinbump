import { notFound, redirect } from 'next/navigation';
import { Studio } from '@/components/studio';
import { readGameDraft, roundIdPattern } from '@/lib/game-draft';
import { adminPanelTitle } from '@/lib/model';
import { appSurface, offerOrigin } from '@/lib/server/surface';
import { playerAuthOptions } from '@/lib/server/player-auth';

const pages = new Set(['', 'inventory', 'deposit', 'withdraw', 'history', 'profile', 'admin', 'admin/users', 'admin/transactions',
  'admin/payments', 'admin/games', 'admin/catalog', 'admin/analytics', 'admin/notifications', 'admin/audit', 'admin/docs', 'admin/docs/api']);

export function generateMetadata() {
  return appSurface() === 'admin' ? { title: adminPanelTitle, description: 'Управление данными проектов, игроками, платежами и аналитикой.' } : {};
}

export default async function Page({ params, searchParams }: {
  params: Promise<{ slug?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const parts = (await params).slug ?? [];
  const path = parts.join('/');
  const admin = appSurface() === 'admin';
  if (admin && !path) redirect('/admin');
  if (admin !== (parts[0] === 'admin')) notFound();
  const prefix = parts.slice(0, 2).join('/');
  const roundId = parts.length === 3 && ['admin/games', 'history/round'].includes(prefix)
    && roundIdPattern.test(parts[2]) ? parts[2] : undefined;
  if (!pages.has(path) && !roundId) notFound();
  return <Studio path={path} roundId={roundId} draft={readGameDraft(await searchParams)} offerUrl={admin ? offerOrigin() : undefined}
    authProviders={admin ? undefined : playerAuthOptions()} />;
}
