import { notFound } from 'next/navigation';
import { Studio } from '@/components/studio';
import { readGameDraft, roundIdPattern } from '@/lib/game-draft';

const pages = new Set(['', 'inventory', 'deposit', 'withdraw', 'history', 'profile', 'admin', 'admin/users', 'admin/transactions',
  'admin/payments', 'admin/games', 'admin/catalog', 'admin/analytics', 'admin/audit']);

export default async function Page({ params, searchParams }: {
  params: Promise<{ slug?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const parts = (await params).slug ?? [];
  const path = parts.join('/');
  const prefix = parts.slice(0, 2).join('/');
  const roundId = parts.length === 3 && ['admin/games', 'history/round'].includes(prefix)
    && roundIdPattern.test(parts[2]) ? parts[2] : undefined;
  if (!pages.has(path) && !roundId) notFound();
  return <Studio path={path} roundId={roundId} draft={readGameDraft(await searchParams)} />;
}
